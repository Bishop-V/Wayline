//! Configuration for the `transit` module.

use serde::Deserialize;
use wayline_kit::{UpstreamSettings, Validate};

/// Default contact URL included in the Transitous `User-Agent`.
pub const DEFAULT_CONTACT: &str = "https://github.com/Bishop-V/Wayline";

/// Default daily Transitous trip plan limit (Transitous asks to be contacted above 720/day).
pub const DEFAULT_TRANSITOUS_DAILY_LIMIT: u32 = 700;

/// Default per-visitor hourly Transitous trip plan limit.
pub const DEFAULT_TRANSITOUS_CLIENT_LIMIT: u32 = 30;

/// Default maximum concurrent Transitous requests.
pub const DEFAULT_TRANSITOUS_MAX_CONCURRENT: usize = 4;

/// Default number of cached Transitous trip plan responses.
pub const DEFAULT_CACHE_ENTRIES: usize = 500;

/// Which planner answers transit trip requests.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TransitRoutingMode {
    /// Only the local MOTIS server is queried.
    #[default]
    Local,
    /// Query local MOTIS first; fall back to Transitous when local finds no itineraries.
    Hybrid,
    /// Send all transit trip plans to Transitous.
    Transitous,
}

/// The `[modules.transit]` settings.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// Where transit trip plans are sent: `local`, `hybrid`, or `transitous`.
    pub mode: TransitRoutingMode,
    /// Local MOTIS server origin.
    pub motis_url: String,
    /// Transitous (or compatible MOTIS) server origin.
    pub transitous_url: String,
    /// Optional URL returning service alerts JSON (`{ fetchedAt, alerts }`).
    pub alerts_url: Option<String>,
    /// Contact URL or `mailto:` address sent in the Transitous `User-Agent`.
    pub contact: String,
    /// Version string sent in the Transitous `User-Agent`.
    pub version: String,
    /// Maximum Transitous trip plans per UTC day across the whole server.
    pub transitous_daily_limit: u32,
    /// Maximum Transitous trip plans per visitor per hour.
    pub transitous_client_limit: u32,
    /// Maximum concurrent requests to Transitous.
    pub transitous_max_concurrent: usize,
    /// Maximum cached Transitous responses.
    pub cache_entries: usize,
    /// Optional limits for calls to MOTIS and Transitous.
    pub http: UpstreamSettings,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            mode: TransitRoutingMode::Local,
            motis_url: "http://127.0.0.1:8097".to_owned(),
            transitous_url: "https://api.transitous.org".to_owned(),
            alerts_url: None,
            contact: DEFAULT_CONTACT.to_owned(),
            version: env!("CARGO_PKG_VERSION").to_owned(),
            transitous_daily_limit: DEFAULT_TRANSITOUS_DAILY_LIMIT,
            transitous_client_limit: DEFAULT_TRANSITOUS_CLIENT_LIMIT,
            transitous_max_concurrent: DEFAULT_TRANSITOUS_MAX_CONCURRENT,
            cache_entries: DEFAULT_CACHE_ENTRIES,
            http: UpstreamSettings {
                timeout_ms: 20_000,
                max_concurrent: 16,
                ..UpstreamSettings::default()
            },
        }
    }
}

impl Config {
    /// Builds the `User-Agent` header sent to Transitous: `Wayline/<version> (+<contact>)`.
    pub fn transitous_user_agent(&self) -> String {
        let version = if self.version.trim().is_empty() {
            "dev"
        } else {
            self.version.trim()
        };
        let contact = if self.contact.trim().is_empty() {
            DEFAULT_CONTACT
        } else {
            self.contact.trim()
        };
        format!("Wayline/{version} (+{contact})")
    }
}

impl Validate for Config {
    fn validate(&self) -> Result<(), String> {
        if !is_http_url(&self.motis_url) {
            return Err("`motis_url` must be an http:// or https:// address".to_owned());
        }
        if !is_http_url(&self.transitous_url) {
            return Err("`transitous_url` must be an http:// or https:// address".to_owned());
        }
        if let Some(url) = &self.alerts_url
            && !url.is_empty()
            && !is_http_url(url)
        {
            return Err("`alerts_url` must be an http:// or https:// address".to_owned());
        }
        if self.transitous_max_concurrent == 0 {
            return Err("`transitous_max_concurrent` must be at least 1".to_owned());
        }
        if self.cache_entries == 0 {
            return Err("`cache_entries` must be at least 1".to_owned());
        }
        self.http.validate()
    }
}

fn is_http_url(value: &str) -> bool {
    value.starts_with("http://") || value.starts_with("https://")
}
