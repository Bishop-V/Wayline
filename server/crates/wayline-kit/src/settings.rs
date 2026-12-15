use std::{collections::BTreeMap, fmt, net::SocketAddr, path::Path};

use serde::{Deserialize, de::DeserializeOwned};

/// A settings section that can check itself once it is read.
pub trait Validate {
    /// Fails with a message naming the setting when a value is out of range.
    fn validate(&self) -> Result<(), String>;
}

/// The whole `wayline.toml`. Every setting has a default; the example file lists them all.
///
/// Reading refuses unknown keys and invalid values, naming the setting, so a typo never
/// silently falls back to a default.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    /// Settings for the server itself.
    #[serde(default)]
    pub server: ServerSettings,
    /// One section per module, by module name. Each module reads and removes its own; any left
    /// over is an unknown module and refused.
    #[serde(default)]
    pub modules: BTreeMap<String, toml::Table>,
}

/// The `[server]` section.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ServerSettings {
    /// Where the API listens. Keep it on a local or private address behind Caddy.
    pub listen: SocketAddr,
    /// Where Prometheus metrics are served. Never expose this publicly.
    pub metrics_listen: SocketAddr,
    /// How long one request may take before the server gives up, in milliseconds.
    pub request_timeout_ms: u64,
    /// The largest request body accepted, in bytes.
    pub body_limit_bytes: u64,
    /// When true and a request comes from a loopback address (Caddy on the same host), the
    /// visitor's address is the last entry of `X-Forwarded-For`.
    pub behind_proxy: bool,
    /// Per-visitor limits.
    pub rate_limit: RateLimitSettings,
    /// Which other web origins may call the API from a browser.
    pub cors: CorsSettings,
}

impl Default for ServerSettings {
    fn default() -> Self {
        Self {
            listen: SocketAddr::from(([127, 0, 0, 1], 8100)),
            metrics_listen: SocketAddr::from(([127, 0, 0, 1], 8101)),
            request_timeout_ms: 10_000,
            body_limit_bytes: 256 * 1024,
            behind_proxy: true,
            rate_limit: RateLimitSettings::default(),
            cors: CorsSettings::default(),
        }
    }
}

/// The `[server.rate_limit]` section.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct RateLimitSettings {
    /// Requests one visitor may make in a minute, across the whole API.
    pub requests_per_minute: u32,
}

impl Default for RateLimitSettings {
    fn default() -> Self {
        Self {
            requests_per_minute: 600,
        }
    }
}

/// The `[server.cors]` section.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct CorsSettings {
    /// Origins such as `https://maps.example.org`. Empty means only the site serving the API.
    pub allowed_origins: Vec<String>,
}

impl Validate for ServerSettings {
    fn validate(&self) -> Result<(), String> {
        if self.request_timeout_ms == 0 {
            return Err("server.request_timeout_ms must be more than 0".into());
        }
        if self.body_limit_bytes < 1024 {
            return Err("server.body_limit_bytes must be at least 1024".into());
        }
        if self.rate_limit.requests_per_minute == 0 {
            return Err("server.rate_limit.requests_per_minute must be more than 0".into());
        }
        if self.listen == self.metrics_listen {
            return Err("server.metrics_listen must differ from server.listen".into());
        }
        for origin in &self.cors.allowed_origins {
            let host = origin
                .strip_prefix("https://")
                .or_else(|| origin.strip_prefix("http://"));
            let plain = host
                .is_some_and(|host| !host.is_empty() && !host.contains(['/', '?', '#', ' ', '*']));
            if !plain {
                return Err(format!(
                    "server.cors.allowed_origins: {origin} must be an origin like https://maps.example.org"
                ));
            }
        }
        Ok(())
    }
}

/// Why the settings couldn't be used.
#[derive(Debug)]
pub enum SettingsError {
    /// The file couldn't be read.
    Read(String),
    /// The file isn't valid, or has an unknown key or invalid value.
    Invalid(String),
}

impl fmt::Display for SettingsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Read(message) | Self::Invalid(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for SettingsError {}

impl Settings {
    /// Reads and checks settings from TOML text.
    pub fn from_toml(text: &str) -> Result<Self, SettingsError> {
        let settings: Self =
            toml::from_str(text).map_err(|error| SettingsError::Invalid(error.to_string()))?;
        settings.server.validate().map_err(SettingsError::Invalid)?;
        Ok(settings)
    }

    /// Reads and checks a settings file.
    pub fn from_path(path: &Path) -> Result<Self, SettingsError> {
        let text = std::fs::read_to_string(path)
            .map_err(|error| SettingsError::Read(format!("{}: {error}", path.display())))?;
        Self::from_toml(&text)
            .map_err(|error| SettingsError::Invalid(format!("{}: {error}", path.display())))
    }

    /// Takes one module's section out of the settings, so that what's left at the end is
    /// unknown. Gives `None` when the section is missing or says `enabled = false`.
    pub fn take_module<C: DeserializeOwned + Validate>(
        &mut self,
        name: &str,
    ) -> Result<Option<ModuleSection<C>>, SettingsError> {
        let Some(mut table) = self.modules.remove(name) else {
            return Ok(None);
        };
        let enabled = match table.remove("enabled") {
            None => true,
            Some(toml::Value::Boolean(enabled)) => enabled,
            Some(_) => {
                return Err(SettingsError::Invalid(format!(
                    "modules.{name}.enabled must be true or false"
                )));
            }
        };
        if !enabled {
            return Ok(None);
        }
        let config: C = toml::Value::Table(table)
            .try_into()
            .map_err(|error| SettingsError::Invalid(format!("modules.{name}: {error}")))?;
        config
            .validate()
            .map_err(|message| SettingsError::Invalid(format!("modules.{name}: {message}")))?;
        Ok(Some(ModuleSection { config }))
    }

    /// Fails if any module section is left that no module took.
    pub fn refuse_unknown_modules(&self) -> Result<(), SettingsError> {
        match self.modules.keys().next() {
            None => Ok(()),
            Some(name) => Err(SettingsError::Invalid(format!(
                "modules.{name}: there is no module by that name"
            ))),
        }
    }
}

/// A module's checked settings.
#[derive(Debug, Clone)]
pub struct ModuleSection<C> {
    /// The module's own settings.
    pub config: C,
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::{Settings, Validate};

    #[derive(Debug, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Example {
        limit: u32,
    }

    impl Validate for Example {
        fn validate(&self) -> Result<(), String> {
            if self.limit == 0 {
                Err("limit must be more than 0".into())
            } else {
                Ok(())
            }
        }
    }

    #[test]
    fn empty_settings_use_defaults() {
        let settings = Settings::from_toml("").expect("empty settings are valid");
        assert_eq!(settings.server.listen.port(), 8100);
        assert!(settings.server.listen.ip().is_loopback());
    }

    #[test]
    fn refuses_unknown_keys_naming_them() {
        let error = Settings::from_toml("[server]\nlisten_on = \"127.0.0.1:1\"\n")
            .expect_err("unknown key is refused");
        assert!(error.to_string().contains("listen_on"), "{error}");
    }

    #[test]
    fn refuses_invalid_values() {
        assert!(Settings::from_toml("[server]\nrequest_timeout_ms = 0\n").is_err());
        assert!(
            Settings::from_toml("[server.cors]\nallowed_origins = [\"maps.example.org\"]\n")
                .is_err()
        );
        assert!(
            Settings::from_toml("[server.cors]\nallowed_origins = [\"https://a.org/x\"]\n")
                .is_err()
        );
        assert!(
            Settings::from_toml("[server.cors]\nallowed_origins = [\"https://a.org\"]\n").is_ok()
        );
    }

    #[test]
    fn modules_are_taken_by_name_and_leftovers_refused() {
        let mut settings = Settings::from_toml(
            "[modules.example]\nlimit = 3\n[modules.off]\nenabled = false\n[modules.typo]\n",
        )
        .expect("valid settings");
        let example = settings
            .take_module::<Example>("example")
            .expect("valid section")
            .expect("enabled by default");
        assert_eq!(example.config.limit, 3);
        assert!(
            settings
                .take_module::<Example>("off")
                .expect("valid")
                .is_none()
        );
        let error = settings
            .refuse_unknown_modules()
            .expect_err("typo is unknown");
        assert!(error.to_string().contains("typo"));
    }

    #[test]
    fn module_sections_are_checked() {
        let mut settings =
            Settings::from_toml("[modules.example]\nlimit = 0\n").expect("valid file");
        assert!(settings.take_module::<Example>("example").is_err());
        let mut settings =
            Settings::from_toml("[modules.example]\nlimit = 1\nextra = 2\n").expect("valid file");
        assert!(settings.take_module::<Example>("example").is_err());
    }
}
