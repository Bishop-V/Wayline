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
    /// Sends the session cookie only over HTTPS. Browsers keep such cookies on
    /// `http://localhost` too, so turn this off only for a plain-HTTP address.
    pub secure_cookies: bool,
    /// Limits for calls to OpenStreetMap.
    pub http: UpstreamSettings,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            database: PathBuf::from(".data/accounts.db"),
            osm_website: String::from("https://www.openstreetmap.org"),
            osm_api: String::from("https://api.openstreetmap.org"),
            osm_client_id: String::new(),
            secure_cookies: true,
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
        if self.osm_client_id.chars().any(char::is_whitespace) {
            return Err(String::from("osm_client_id can't contain spaces"));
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
    }
}
