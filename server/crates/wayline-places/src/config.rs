use serde::Deserialize;
use wayline_kit::Validate;

/// The `[modules.places]` section of `wayline.toml`, without `enabled` and `coverage`, which
/// the server reads itself. Unknown keys are refused.
#[derive(Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// The place store the data build writes (`work/places.sqlite` in its work folder).
    pub store: String,
}

impl Validate for Config {
    fn validate(&self) -> Result<(), String> {
        if self.store.trim().is_empty() {
            return Err(
                "`store` must name the place store, such as \"/var/lib/wayline/build/work/places.sqlite\""
                    .to_owned(),
            );
        }
        if self.store.trim() != self.store {
            return Err("`store` must not start or end with spaces".to_owned());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::Config;
    use wayline_kit::Validate;

    #[test]
    fn the_store_is_needed_and_unknown_keys_are_refused() {
        let config: Config = toml::from_str("").expect("an empty section");
        assert!(config.validate().is_err());
        let config: Config = toml::from_str(r#"store = "work/places.sqlite""#).expect("a store");
        assert_eq!(config.validate(), Ok(()));
        assert!(toml::from_str::<Config>("no_such_setting = 1").is_err());
    }
}
