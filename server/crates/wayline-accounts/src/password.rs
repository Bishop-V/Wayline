//! Password hashes in the Node service's format, so existing hashes keep working:
//! `scrypt$<log2 N>$<r>$<p>$<salt>$<key>`, with the salt and key in unpadded base64url.

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use subtle::ConstantTimeEq as _;

const LOG_N: u8 = 15;
const R: u32 = 8;
const P: u32 = 1;
const SALT_BYTES: usize = 16;
const KEY_BYTES: usize = 64;
/// The most memory one check may use, as in the Node service. Stored settings that would need
/// more are refused rather than run.
const MAX_MEMORY: u64 = 64 * 1024 * 1024;

/// Passwords need at least this many characters, counted as the browser counts them.
pub(crate) const MINIMUM_PASSWORD: usize = 10;
/// Passwords can be at most this many characters.
pub(crate) const MAXIMUM_PASSWORD: usize = 200;

/// The length of a password as JavaScript's `length` counts it, so the limits match the web
/// app's.
pub(crate) fn browser_length(password: &str) -> usize {
    password.encode_utf16().count()
}

fn derive(password: &str, salt: &[u8], log_n: u8, r: u32, p: u32, out: &mut [u8]) -> bool {
    let Ok(params) = scrypt::Params::new(log_n, r, p, out.len()) else {
        return false;
    };
    scrypt::scrypt(password.as_bytes(), salt, &params, out).is_ok()
}

/// Hashes a password with a fresh salt. Slow on purpose: call it off the async threads.
pub(crate) fn hash(password: &str) -> anyhow::Result<String> {
    let mut salt = [0_u8; SALT_BYTES];
    getrandom::fill(&mut salt).map_err(|error| anyhow::anyhow!("no random bytes: {error}"))?;
    let mut key = [0_u8; KEY_BYTES];
    if !derive(password, &salt, LOG_N, R, P, &mut key) {
        anyhow::bail!("scrypt refused its own settings");
    }
    Ok(format!(
        "scrypt${LOG_N}${R}${P}${}${}",
        URL_SAFE_NO_PAD.encode(salt),
        URL_SAFE_NO_PAD.encode(key)
    ))
}

/// Whether `password` matches a stored hash. Anything that isn't a hash this module made, or
/// the Node service made, never matches. Slow on purpose: call it off the async threads.
pub(crate) fn verify(password: &str, stored: &str) -> bool {
    let parts: Vec<&str> = stored.split('$').collect();
    let [scheme, log_n, r, p, salt, expected] = parts.as_slice() else {
        return false;
    };
    if *scheme != "scrypt" {
        return false;
    }
    let (Ok(log_n), Ok(r), Ok(p)) = (log_n.parse::<u8>(), r.parse::<u32>(), p.parse::<u32>())
    else {
        return false;
    };
    let memory = 128_u64
        .saturating_mul(u64::from(r))
        .saturating_mul(1_u64.checked_shl(u32::from(log_n)).unwrap_or(u64::MAX));
    if log_n == 0 || log_n >= 32 || r == 0 || p == 0 || p > 16 || memory > MAX_MEMORY {
        return false;
    }
    let (Ok(salt), Ok(expected)) = (
        URL_SAFE_NO_PAD.decode(salt),
        URL_SAFE_NO_PAD.decode(expected),
    ) else {
        return false;
    };
    if expected.is_empty() || expected.len() > 1024 {
        return false;
    }
    let mut key = vec![0_u8; expected.len()];
    derive(password, &salt, log_n, r, p, &mut key) && bool::from(key.ct_eq(&expected))
}

#[cfg(test)]
mod tests {
    use super::{browser_length, hash, verify};

    #[test]
    fn hashes_are_salted_and_checked() {
        let first = hash("correct horse battery").unwrap_or_default();
        assert!(first.starts_with("scrypt$15$8$1$"));
        assert_ne!(first, hash("correct horse battery").unwrap_or_default());
        assert!(verify("correct horse battery", &first));
        assert!(!verify("wrong horse battery", &first));
        assert!(!verify("anything", "not a hash"));
        assert!(!verify("anything", "scrypt$30$8$1$AAAA$AAAA"));
    }

    #[test]
    fn a_hash_made_by_the_node_service_still_matches() {
        // Made by scripts/accounts.mjs, hashPassword('long enough password').
        let node = "scrypt$15$8$1$Q4iOsHgdT_vDbrtcaS1Q8g$ZlVdY3gQL7BqiiUJug1dkc0KpyveWstc2cFuuDEnNLsKQtV0Wh27vod3SQy-0Cm9Na0RNU-G8iqPC3zfcS5pmQ";
        assert!(verify("long enough password", node));
        assert!(!verify("long enough passworD", node));
    }

    #[test]
    fn lengths_count_like_the_browser() {
        assert_eq!(browser_length("abc"), 3);
        assert_eq!(browser_length("é"), 1);
        assert_eq!(browser_length("😀"), 2);
    }
}
