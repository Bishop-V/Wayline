//! Mangrove review keys: the signing key behind an account's reviews.
//!
//! A Mangrove reviewer is an ECDSA P-256 key pair, and Mangrove groups reviews by its public
//! key. The account keeps one so that every device it signs in on writes as the same
//! reviewer. Devices sign reviews themselves; the server only keeps the key and hands it to the
//! account's own signed-in devices. It never signs with it.

use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use ring::{
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair},
};
use serde_json::{Value, json};

/// What Mangrove's own library marks a private key with, and what it looks for when it reads
/// one back.
const KEY_METADATA: &str = "Mangrove private key";

/// The DER prefix of a P-256 public key in SubjectPublicKeyInfo form, before its uncompressed
/// point.
const SPKI_PREFIX: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

/// The multicodec prefix of a P-256 public key.
const P256_CODEC: [u8; 2] = [0x80, 0x24];
const BASE58: &[u8; 58] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/// A P-256 point, given as its two coordinates, as a Multikey: `z`, then base58 of the codec
/// and the compressed point. DID documents list keys this way.
pub(crate) fn multikey_of_point(x: &[u8], y: &[u8]) -> Option<String> {
    if x.len() != 32 || y.len() != 32 {
        return None;
    }
    let mut bytes = P256_CODEC.to_vec();
    bytes.push(2 + (y[31] & 1));
    bytes.extend_from_slice(x);
    // Base-58 digits, smallest first. The codec's first byte isn't zero, so none lead.
    let mut digits: Vec<u8> = Vec::new();
    for byte in bytes {
        let mut carry = u32::from(byte);
        for digit in &mut digits {
            carry += u32::from(*digit) << 8;
            *digit = (carry % 58) as u8;
            carry /= 58;
        }
        while carry > 0 {
            digits.push((carry % 58) as u8);
            carry /= 58;
        }
    }
    let mut text = String::from("z");
    text.extend(
        digits
            .iter()
            .rev()
            .map(|&digit| char::from(BASE58[usize::from(digit)])),
    );
    Some(text)
}

/// The Multikey of a public key as Mangrove names a reviewer, or `None` for anything else.
pub(crate) fn multikey(public_key: &str) -> Option<String> {
    let body = public_key
        .strip_prefix("-----BEGIN PUBLIC KEY-----")?
        .strip_suffix("-----END PUBLIC KEY-----")?;
    let body: String = body.split_ascii_whitespace().collect();
    let der = STANDARD.decode(body).ok()?;
    let point = der.strip_prefix(&SPKI_PREFIX)?.strip_prefix(&[0x04])?;
    let (x, y) = point.split_at_checked(32)?;
    multikey_of_point(x, y)
}

/// A checked review key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ReviewKey {
    /// The key as a JSON Web Key, with only the fields a P-256 private key needs and
    /// Mangrove's marker, as JSON text.
    pub(crate) private_jwk: String,
    /// The public key as Mangrove names a reviewer: PEM on one line, the `kid` of every review
    /// it signs.
    pub(crate) public_key: String,
}

/// Why a key was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum KeyError {
    /// Not a P-256 private key in JWK form.
    NotAKey,
    /// The private and public halves don't belong together.
    Mismatched,
}

fn coordinate(key: &Value, name: &str) -> Result<Vec<u8>, KeyError> {
    let text = key[name].as_str().ok_or(KeyError::NotAKey)?;
    let bytes = URL_SAFE_NO_PAD
        .decode(text.trim_end_matches('='))
        .map_err(|_| KeyError::NotAKey)?;
    if bytes.len() == 32 {
        Ok(bytes)
    } else {
        Err(KeyError::NotAKey)
    }
}

/// Checks a private key sent as a JSON Web Key and returns it in the form the server keeps.
/// Holding the private half is the proof that the account may claim this reviewer, so the two
/// halves have to match.
pub(crate) fn check(key: &Value) -> Result<ReviewKey, KeyError> {
    if key["kty"].as_str() != Some("EC") || key["crv"].as_str() != Some("P-256") {
        return Err(KeyError::NotAKey);
    }
    let (x, y, d) = (
        coordinate(key, "x")?,
        coordinate(key, "y")?,
        coordinate(key, "d")?,
    );
    let mut point = Vec::with_capacity(65);
    point.push(0x04);
    point.extend_from_slice(&x);
    point.extend_from_slice(&y);
    EcdsaKeyPair::from_private_key_and_public_key(
        &ECDSA_P256_SHA256_FIXED_SIGNING,
        &d,
        &point,
        &SystemRandom::new(),
    )
    .map_err(|_| KeyError::Mismatched)?;
    let mut spki = SPKI_PREFIX.to_vec();
    spki.extend_from_slice(&point);
    let private_jwk = json!({
        "kty": "EC",
        "crv": "P-256",
        "x": URL_SAFE_NO_PAD.encode(&x),
        "y": URL_SAFE_NO_PAD.encode(&y),
        "d": URL_SAFE_NO_PAD.encode(&d),
        "metadata": KEY_METADATA,
    });
    Ok(ReviewKey {
        private_jwk: private_jwk.to_string(),
        public_key: format!(
            "-----BEGIN PUBLIC KEY-----{}-----END PUBLIC KEY-----",
            STANDARD.encode(&spki)
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::KeyPair as _;

    #[test]
    fn a_public_key_reads_as_the_multikey_mangrove_lists() {
        // The P-256 example of the did:key specification, as Mangrove's library tests it.
        let part = |text: &str| URL_SAFE_NO_PAD.decode(text).expect("base64");
        let x = part("igrFmi0whuihKnj9R3Om1SoMph72wUGeFaBbzG2vzns");
        let y = part("efsX5b10x8yjyrj4ny3pGfLcY7Xby1KzgqOdqnsrJIM");
        let listed = "zDnaerx9CtbPJ1q36T5Ln5wYt3MQYeGRG5ehnPAmxcf5mDZpv";
        assert_eq!(multikey_of_point(&x, &y).as_deref(), Some(listed));
        let mut der = SPKI_PREFIX.to_vec();
        der.push(0x04);
        der.extend(x);
        der.extend(y);
        let pem = format!(
            "-----BEGIN PUBLIC KEY-----{}-----END PUBLIC KEY-----",
            STANDARD.encode(der)
        );
        assert_eq!(multikey(&pem).as_deref(), Some(listed));
        assert_eq!(multikey("someone else"), None);
    }

    /// A key pair made the way a browser makes one, as a JWK.
    fn new_key() -> Value {
        let rng = SystemRandom::new();
        let pkcs8 =
            EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).expect("a key");
        let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng)
            .expect("a key pair");
        let point = pair.public_key().as_ref();
        // PKCS#8 for P-256 from ring keeps the 32-byte private key at a fixed place.
        let d = &pkcs8.as_ref()[36..68];
        json!({
            "kty": "EC",
            "crv": "P-256",
            "x": URL_SAFE_NO_PAD.encode(&point[1..33]),
            "y": URL_SAFE_NO_PAD.encode(&point[33..65]),
            "d": URL_SAFE_NO_PAD.encode(d),
            "ext": true,
            "key_ops": ["sign"],
        })
    }

    #[test]
    fn a_whole_key_pair_is_kept_with_its_public_key() {
        let key = new_key();
        let checked = check(&key).expect("a good key");
        let kept: Value = serde_json::from_str(&checked.private_jwk).expect("JSON");
        assert_eq!(kept["metadata"], KEY_METADATA);
        assert_eq!(kept["x"], key["x"]);
        assert!(kept.get("key_ops").is_none());
        assert!(
            checked
                .public_key
                .starts_with("-----BEGIN PUBLIC KEY-----MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE")
        );
        assert!(checked.public_key.ends_with("-----END PUBLIC KEY-----"));
        assert!(!checked.public_key.contains('\n'));
    }

    #[test]
    fn someone_elses_public_key_cant_be_claimed() {
        let mine = new_key();
        let theirs = new_key();
        let mut claim = mine.clone();
        claim["x"] = theirs["x"].clone();
        claim["y"] = theirs["y"].clone();
        assert_eq!(check(&claim), Err(KeyError::Mismatched));
    }

    #[test]
    fn other_keys_are_refused() {
        let mut key = new_key();
        key["crv"] = json!("P-384");
        assert_eq!(check(&key), Err(KeyError::NotAKey));
        let mut key = new_key();
        key.as_object_mut().expect("object").remove("d");
        assert_eq!(check(&key), Err(KeyError::NotAKey));
        assert_eq!(check(&json!("text")), Err(KeyError::NotAKey));
    }
}
