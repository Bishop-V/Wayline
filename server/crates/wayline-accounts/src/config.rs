use std::path::PathBuf;

use serde::Deserialize;
use wayline_kit::{UpstreamSettings, Validate};

/// The `[modules.accounts]` section of `wayline.toml`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// The SQLite file that holds accounts and sessions. The Node accounts service's file works
    /// as it is.
    pub database: PathBuf,
    /// The OpenStreetMap website that signs people in.
    pub osm_website: String,
    /// The OpenStreetMap API that says who signed in. Sign-ins started against any other
    /// OpenStreetMap server are left to the browser.
    pub osm_api: String,
    /// This site's registered OpenStreetMap app. Empty leaves OpenStreetMap sign-in to the
    /// browser, without a Wayline account.
    pub osm_client_id: String,
    /// The public path the site is served under, and the path limited to the sign-in cookie.
    pub cookie_path: String,
    /// Sends the session cookie only over HTTPS. Browsers keep such cookies on
    /// `http://localhost` too, so turn this off only for a plain-HTTP address.
    pub secure_cookies: bool,
    /// The Mangrove API, asked which reviewers are linked to an account's review key. Empty
    /// asks nothing, so only reviews signed with the account's own key count as its own.
    pub mangrove_url: String,
    /// Limits for calls to OpenStreetMap and to Mangrove, each on its own.
    pub http: UpstreamSettings,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            database: PathBuf::from(".data/accounts.db"),
            osm_website: String::from("https://www.openstreetmap.org"),
            osm_api: String::from("https://api.openstreetmap.org"),
            osm_client_id: String::new(),
            cookie_path: String::from("/"),
            secure_cookies: true,
            mangrove_url: String::from("https://api.mangrove.reviews"),
            http: UpstreamSettings::default(),
        }
    }
}

impl Config {
    /// The OpenStreetMap API address without a trailing slash, as sign-in requests compare it.
    pub(crate) fn osm_api(&self) -> &str {
        self.osm_api.trim_end_matches('/')
    }
}

impl Validate for Config {
    fn validate(&self) -> Result<(), String> {
        if self.database.as_os_str().is_empty() {
            return Err(String::from("database must name a file"));
        }
        for (name, value) in [
            ("osm_website", &self.osm_website),
            ("osm_api", &self.osm_api),
        ] {
            if !(value.starts_with("https://") || value.starts_with("http://")) {
                return Err(format!("{name} must start with https:// or http://"));
            }
        }
        if !(self.mangrove_url.is_empty()
            || self.mangrove_url.starts_with("https://")
            || self.mangrove_url.starts_with("http://"))
        {
            return Err(String::from(
                "mangrove_url must be empty or start with https:// or http://",
            ));
        }
        if self.osm_client_id.chars().any(char::is_whitespace) {
            return Err(String::from("osm_client_id can't contain spaces"));
        }
        if !self.cookie_path.starts_with('/')
            || !self.cookie_path.ends_with('/')
            || self.cookie_path.chars().any(|character| {
                character.is_whitespace() || matches!(character, ';' | '?' | '#' | '\\')
            })
            || self.cookie_path.contains("..")
            || self.cookie_path.contains("//")
        {
            return Err(String::from(
                "cookie_path must start and end with / and can't contain ;, spaces, ?, #, \\, .. or //",
            ));
        }
        self.http.validate()
    }
}

#[cfg(test)]
mod tests {
    use wayline_kit::Validate as _;

    use super::Config;

    #[test]
    fn defaults_are_valid_and_unknown_keys_are_refused() {
        assert_eq!(Config::default().validate(), Ok(()));
        let read: Config = toml::from_str("secure_cookies = false").unwrap_or_default();
        assert!(!read.secure_cookies);
        assert!(toml::from_str::<Config>("datbase = 'x.db'").is_err());
        let bad = Config {
            osm_api: String::from("api.openstreetmap.org"),
            ..Config::default()
        };
        assert!(bad.validate().is_err());
        for cookie_path in ["wayline", "/wayline", "/a;b/", "/../"] {
            let bad = Config {
                cookie_path: cookie_path.to_owned(),
                ..Config::default()
            };
            assert!(bad.validate().is_err(), "accepted {cookie_path}");
        }
    }
}
