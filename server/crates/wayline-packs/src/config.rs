use serde::Deserialize;
use wayline_kit::Validate;

/// The `[modules.packs]` section of `wayline.toml`, without `enabled` and `coverage`, which
/// the server reads itself. Unknown keys are refused.
#[derive(Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// The folder of packs the data build writes (`packs` in a data release).
    pub folder: String,
}

impl Validate for Config {
    fn validate(&self) -> Result<(), String> {
        if self.folder.trim().is_empty() {
            return Err(
                "`folder` must name the folder of packs, such as \"/var/lib/wayline/data/current/packs\""
                    .to_owned(),
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::Config;
    use wayline_kit::Validate;

    #[test]
    fn the_folder_is_needed_and_unknown_keys_are_refused() {
        let config: Config = toml::from_str("").expect("an empty section");
        assert!(config.validate().is_err());
        let config: Config = toml::from_str(r#"folder = "current/packs""#).expect("a folder");
        assert_eq!(config.validate(), Ok(()));
        assert!(toml::from_str::<Config>("no_such_setting = 1").is_err());
    }
}
