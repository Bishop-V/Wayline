use serde::Deserialize;
use wayline_kit::{UpstreamSettings, Validate};

/// The `[modules.places]` section of `wayline.toml`, without `enabled` and `coverage`, which
/// the server reads itself. Unknown keys are refused.
#[derive(Debug, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// The place store the data build writes (`work/places.sqlite` in its work folder).
    pub store: String,
    /// A basemap archive to list places from where the place store has none. Empty takes the
    /// one the data build put beside the store; `off` reads none.
    pub basemap: String,
    /// Wikidata's Action API address, or a mirror of it, for a place's main image.
    pub wikidata_url: String,
    /// Wikimedia Commons' Action API address, or a mirror of it, for its photos.
    pub commons_url: String,
    /// Mangrove's reviews address, or a mirror of it.
    pub mangrove_url: String,
    /// OpenStreetMap's API address, for reading a place again after an edit.
    pub osm_api: String,
    /// The most places whose photo lists, and separately review lists, are kept at once.
    pub cache_entries: usize,
    /// Limits for each outside service.
    pub http: UpstreamSettings,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            store: String::new(),
            basemap: String::new(),
            wikidata_url: "https://www.wikidata.org/w/api.php".to_owned(),
            commons_url: "https://commons.wikimedia.org/w/api.php".to_owned(),
            mangrove_url: "https://api.mangrove.reviews/reviews".to_owned(),
            osm_api: "https://api.openstreetmap.org".to_owned(),
            cache_entries: 10_000,
            http: UpstreamSettings::default(),
        }
    }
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
        for (key, url) in [
            ("wikidata_url", &self.wikidata_url),
            ("commons_url", &self.commons_url),
            ("mangrove_url", &self.mangrove_url),
            ("osm_api", &self.osm_api),
        ] {
            if !(url.starts_with("https://") || url.starts_with("http://")) {
                return Err(format!("`{key}` must be an http:// or https:// address"));
            }
        }
        if !(16..=1_000_000).contains(&self.cache_entries) {
            return Err("`cache_entries` must be between 16 and 1000000".to_owned());
        }
        self.http.validate()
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
        let config: Config = toml::from_str("store = \"places.sqlite\"\ncommons_url = \"ftp://x\"")
            .expect("a section");
        assert!(config.validate().is_err(), "only web addresses");
    }
}
