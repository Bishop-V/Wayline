//! The `[modules.live]` settings.

use std::collections::BTreeMap;

use serde::Deserialize;
use wayline_kit::{UpstreamSettings, Validate};

/// The `[modules.live]` settings.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// GTFS-Realtime feeds by id. Use the timetable's name in `data.transit.feeds` (or MOTIS's
    /// own settings), since MOTIS starts every stop, route and trip ID with it.
    pub feeds: BTreeMap<String, FeedConfig>,
    /// Seconds between looks at a vehicle feed when a new report is due. Vehicle feeds are read
    /// only while someone is watching.
    pub vehicle_poll_secs: u64,
    /// Seconds between looks at an alert feed.
    pub alert_poll_secs: u64,
    /// Seconds after which a vehicle's position, or a whole feed, is too old to show as live.
    pub stale_after_secs: u64,
    /// The most vehicles in one answer or message.
    pub max_vehicles: usize,
    /// The most live connections at once.
    pub max_connections: usize,
    /// The most live connections from one address.
    pub max_connections_per_visitor: usize,
    /// Limits for calls to the feeds, each feed on its own.
    pub http: UpstreamSettings,
}

/// One agency's feeds.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct FeedConfig {
    /// Who to credit. Empty uses the feed's id.
    pub name: String,
    /// The publisher's website or licence page, for the credit.
    pub website: String,
    /// The licence of the data, as an SPDX id where there is one, for the credit.
    pub licence: String,
    /// Address of the vehicle positions feed. Empty when the agency has none.
    pub vehicles: String,
    /// Address of the service alerts feed. Empty when the agency has none.
    pub alerts: String,
    /// The area the vehicles are in, as `[west, south, east, north]`. The feed is then read only
    /// for map views that touch it.
    pub area: Option<[f64; 4]>,
    /// The agency adds a version to its route IDs after a dash, such as `201-20724`, which
    /// differs between its timetable and its live feeds. Only the part before the dash counts.
    pub versioned_route_ids: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            feeds: BTreeMap::new(),
            vehicle_poll_secs: 4,
            alert_poll_secs: 60,
            stale_after_secs: 90,
            max_vehicles: 2_000,
            max_connections: 1_000,
            max_connections_per_visitor: 20,
            http: UpstreamSettings {
                timeout_ms: 15_000,
                max_concurrent: 2,
                max_body_bytes: 16 * 1024 * 1024,
                ..UpstreamSettings::default()
            },
        }
    }
}

/// Whether four numbers are a box on Earth. `west` may be greater than `east`, for a box across
/// the 180th meridian.
pub(crate) fn valid_box([west, south, east, north]: [f64; 4]) -> bool {
    [west, east]
        .iter()
        .all(|value| (-180.0..=180.0).contains(value))
        && [south, north]
            .iter()
            .all(|value| (-90.0..=90.0).contains(value))
        && south <= north
}

impl Validate for Config {
    fn validate(&self) -> Result<(), String> {
        for (id, feed) in &self.feeds {
            if id.is_empty()
                || !id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
            {
                return Err(format!(
                    "`feeds` names may hold letters, digits, `-` and `_`, not {id:?}"
                ));
            }
            if feed.vehicles.is_empty() && feed.alerts.is_empty() {
                return Err(format!("`feeds.{id}` needs `vehicles`, `alerts` or both"));
            }
            for (key, value) in [
                ("vehicles", &feed.vehicles),
                ("alerts", &feed.alerts),
                ("website", &feed.website),
            ] {
                if !value.is_empty()
                    && !value.starts_with("https://")
                    && !value.starts_with("http://")
                {
                    return Err(format!(
                        "`feeds.{id}.{key}` must be an http:// or https:// address"
                    ));
                }
            }
            if feed.area.is_some_and(|area| !valid_box(area)) {
                return Err(format!(
                    "`feeds.{id}.area` must be [west, south, east, north] in degrees"
                ));
            }
        }
        for (key, value, range) in [
            ("vehicle_poll_secs", self.vehicle_poll_secs, 1..=300),
            ("alert_poll_secs", self.alert_poll_secs, 10..=3600),
            ("stale_after_secs", self.stale_after_secs, 10..=3600),
        ] {
            if !range.contains(&value) {
                return Err(format!(
                    "`{key}` must be between {} and {}",
                    range.start(),
                    range.end()
                ));
            }
        }
        if !(1..=20_000).contains(&self.max_vehicles) {
            return Err("`max_vehicles` must be between 1 and 20000".to_owned());
        }
        if self.max_connections == 0 || self.max_connections_per_visitor == 0 {
            return Err(
                "`max_connections` and `max_connections_per_visitor` must be at least 1".to_owned(),
            );
        }
        self.http.validate()
    }
}
