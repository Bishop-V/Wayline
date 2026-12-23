use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::{Provider, Source};

/// Which transit planner answered a trip request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum TransitSource {
    /// This server's local MOTIS instance.
    Local,
    /// The configured Transitous server.
    Transitous,
}

/// The kind of transit service, in the order station pages list them.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, ToSchema,
)]
#[serde(rename_all = "kebab-case")]
pub enum TransitMode {
    /// Commuter, regional, long-distance and high-speed trains.
    Rail,
    /// Metro, subway and monorail.
    Metro,
    /// Light rail and trams.
    LightRail,
    /// Buses, coaches and trolleybuses.
    Bus,
    /// Ferries and water taxis.
    Ferry,
    /// Cable cars, gondolas and funiculars.
    Cable,
    /// Scheduled flights.
    Air,
    /// Any other or unknown service kind.
    Other,
}

/// When a transit trip should start or arrive.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum TransitTiming {
    /// Leave as soon as possible.
    #[default]
    Now,
    /// Depart at or after `time` (RFC 3339).
    Depart {
        /// Departure time in RFC 3339 format.
        time: String,
    },
    /// Arrive by `time` (RFC 3339).
    Arrive {
        /// Arrival time in RFC 3339 format.
        time: String,
    },
}

/// How transit itineraries are ordered or constrained.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum TripPreference {
    /// The planner's default ranking.
    #[default]
    Recommended,
    /// Fewest transfers first.
    Transfers,
    /// Least walking first.
    Walking,
    /// Step-free / wheelchair-accessible routing.
    Accessible,
}

/// The body of `POST /api/wayline/v1/trips`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TripRequest {
    /// Starting position as `[longitude, latitude]`.
    pub from: [f64; 2],
    /// Destination position as `[longitude, latitude]`.
    pub to: [f64; 2],
    /// Leave now, depart at, or arrive by. Defaults to `now`.
    #[serde(default)]
    pub timing: TransitTiming,
    /// Transit modes to allow (for example `BUS`, `TRAM`, `RAIL`, `SUBWAY`, `FERRY`, `TRANSIT`).
    /// Empty defaults to `TRANSIT`.
    #[serde(default)]
    pub modes: Vec<String>,
    /// Ordering or accessibility preference.
    #[serde(default)]
    pub preference: TripPreference,
    /// Maximum number of transfers allowed, when set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_transfers: Option<u32>,
    /// Maximum number of trips to return (1 to 12, default 6).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

/// The answer to `POST /api/wayline/v1/trips`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct TripsResponse {
    /// The Wayline server that answered.
    pub source: Source,
    /// Whether the trip came from the local MOTIS server or Transitous.
    pub answered_by: TransitSource,
    /// Data sources and engines to credit.
    pub providers: Vec<Provider>,
    /// Planned trips, ordered according to the request's timing and preference.
    pub trips: Vec<Trip>,
}

/// One complete transit trip from origin to destination.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Trip {
    /// Total duration in seconds.
    pub duration_s: f64,
    /// Start time in RFC 3339 format with offset.
    pub start_time: String,
    /// End time in RFC 3339 format with offset.
    pub end_time: String,
    /// IANA time zone of the departure point, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_time_zone: Option<String>,
    /// IANA time zone of the arrival point, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_time_zone: Option<String>,
    /// Number of transfers between transit legs.
    pub transfers: u32,
    /// Ordered legs making up the trip.
    pub legs: Vec<TripLeg>,
}

/// One leg of a transit trip (walking, cycling or riding a single transit service).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct TripLeg {
    /// Mode reported by the transit planner (for example `WALK`, `BUS`, `TRAM`, `RAIL`).
    pub mode: String,
    /// Normalised kind of transit service for transit legs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<TransitMode>,
    /// Duration of the leg in seconds.
    pub duration_s: f64,
    /// Distance of the leg in metres, when reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub distance_m: Option<f64>,
    /// Start time in RFC 3339 format with offset.
    pub start_time: String,
    /// End time in RFC 3339 format with offset.
    pub end_time: String,
    /// Where the leg starts.
    pub from: TripStop,
    /// Where the leg ends.
    pub to: TripStop,
    /// Route ID from the feed, when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_id: Option<String>,
    /// Short line name, such as `201` or `RE1`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_short_name: Option<String>,
    /// Full line name, when provided by the feed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_long_name: Option<String>,
    /// Line background and text colours with readable contrast.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colors: Option<TransitLineColors>,
    /// Destination sign displayed on the vehicle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headsign: Option<String>,
    /// Transit agency name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agency_name: Option<String>,
    /// Transit agency website URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agency_url: Option<String>,
    /// Transit agency fares URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agency_fare_url: Option<String>,
    /// Trip ID from the feed, when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trip_id: Option<String>,
    /// Whether live timing data was used for this leg.
    #[serde(default)]
    pub real_time: bool,
    /// Whether this leg is cancelled.
    #[serde(default)]
    pub cancelled: bool,
    /// Intermediate stops between `from` and `to`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub intermediate_stops: Vec<TripStop>,
    /// Leg path as an encoded polyline with precision 6.
    pub shape: String,
}

/// A stop or endpoint within a trip leg.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct TripStop {
    /// Feed stop ID, when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// Stop name.
    pub name: String,
    /// Position as `[longitude, latitude]`.
    pub location: [f64; 2],
    /// Rider-facing stop code, when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_code: Option<String>,
    /// Live or assigned platform/track.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track: Option<String>,
    /// Timetabled platform/track.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheduled_track: Option<String>,
    /// Arrival time in RFC 3339 format with offset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arrival: Option<String>,
    /// Timetabled arrival time in RFC 3339 format with offset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheduled_arrival: Option<String>,
    /// Departure time in RFC 3339 format with offset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub departure: Option<String>,
    /// Timetabled departure time in RFC 3339 format with offset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheduled_departure: Option<String>,
    /// IANA time zone for this stop, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
    /// Whether the stop call is cancelled.
    #[serde(default)]
    pub cancelled: bool,
}

/// Contrast-checked badge colours for a transit line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TransitLineColors {
    /// Background colour as `#rrggbb`.
    pub background: String,
    /// Foreground text colour as `#rrggbb`, meeting WCAG AA (4.5:1) contrast.
    pub text: String,
}

/// One transit line serving a stop.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TransitLine {
    /// Stable deduplication key combining agency and route id/name.
    pub key: String,
    /// Short line name for display.
    pub name: String,
    /// Full line name, when provided by the feed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub long_name: Option<String>,
    /// Agency name, when provided by the feed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agency_name: Option<String>,
    /// Feed route ID, when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_id: Option<String>,
    /// Contrast-checked badge colours, when the feed sets a route colour.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colors: Option<TransitLineColors>,
}

/// A group of lines sharing the same kind of service at a stop.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TransitLineGroup {
    /// Kind of service.
    pub kind: TransitMode,
    /// Heading label for the group (for example `Trains`, `Buses`).
    pub label: String,
    /// Short label for tabs (for example `Train`, `Bus`).
    pub tab_label: String,
    /// Lucide icon name.
    pub icon: String,
    /// Lines in this group, sorted naturally by name.
    pub lines: Vec<TransitLine>,
}

/// Formatted platform information for a departure.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct DeparturePlatform {
    /// Display label such as `Platform 3` or `Bay A`.
    pub label: String,
    /// Previous timetabled platform when live data changed it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changed_from: Option<String>,
}

/// One upcoming departure from a stop.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Departure {
    /// Normalised kind of service.
    pub kind: TransitMode,
    /// Mode reported by the planner.
    pub mode: String,
    /// Route ID from the feed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_id: Option<String>,
    /// GTFS `route_type`, basic or extended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_type: Option<i32>,
    /// Direction ID from the feed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction_id: Option<String>,
    /// Short line name from the feed.
    pub route_short_name: String,
    /// Full line name from the feed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_long_name: Option<String>,
    /// Display name from the feed when there is no short name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    /// Resolved line name for display.
    pub line_name: String,
    /// Contrast-checked badge colours, when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colors: Option<TransitLineColors>,
    /// Agency name, when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agency_name: Option<String>,
    /// Destination sign displayed on the vehicle.
    pub headsign: String,
    /// Whether this departure includes live estimates.
    pub real_time: bool,
    /// Whether this stop call is cancelled.
    #[serde(default)]
    pub cancelled: bool,
    /// Whether the entire trip is cancelled.
    #[serde(default)]
    pub trip_cancelled: bool,
    /// Feed trip ID, when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trip_id: Option<String>,
    /// Stop ID for this departure.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_id: Option<String>,
    /// Stop name.
    pub stop_name: String,
    /// Rider-facing stop code.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_code: Option<String>,
    /// Departure time in RFC 3339 format with offset.
    pub departure: String,
    /// Timetabled departure time in RFC 3339 format with offset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scheduled_departure: Option<String>,
    /// IANA time zone for this departure stop, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
    /// Platform or track information, when available.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<DeparturePlatform>,
}

/// The answer to `GET /api/wayline/v1/transit/stops/{id}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct TransitStopResponse {
    /// The Wayline server that answered.
    pub source: Source,
    /// Data sources and engines to credit.
    pub providers: Vec<Provider>,
    /// The requested stop ID.
    pub id: String,
    /// Stop name, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Rider-facing stop code, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_code: Option<String>,
    /// Stop position as `[longitude, latitude]`, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<[f64; 2]>,
    /// IANA time zone for the stop, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
    /// Lines serving this stop, grouped by kind of service.
    pub line_groups: Vec<TransitLineGroup>,
}

/// The answer to `GET /api/wayline/v1/transit/stops/{id}/departures`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct DeparturesResponse {
    /// The Wayline server that answered.
    pub source: Source,
    /// Data sources and engines to credit.
    pub providers: Vec<Provider>,
    /// The requested stop ID.
    pub stop_id: String,
    /// IANA time zone for the stop, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
    /// True if at least one departure carries live estimates.
    pub has_real_time: bool,
    /// Lines serving this stop, grouped by kind of service.
    pub line_groups: Vec<TransitLineGroup>,
    /// Upcoming departures, sorted by departure time.
    pub departures: Vec<Departure>,
}

/// The answer to `GET /api/wayline/v1/transit/trips/{id}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct TransitTripResponse {
    /// The Wayline server that answered.
    pub source: Source,
    /// Data sources and engines to credit.
    pub providers: Vec<Provider>,
    /// The requested trip ID.
    pub trip_id: String,
    /// Total duration in seconds.
    pub duration_s: f64,
    /// Start time in RFC 3339 format with offset.
    pub start_time: String,
    /// End time in RFC 3339 format with offset.
    pub end_time: String,
    /// IANA time zone of the first stop, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_time_zone: Option<String>,
    /// IANA time zone of the last stop, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_time_zone: Option<String>,
    /// Legs making up the trip.
    pub legs: Vec<TripLeg>,
}

/// An active time window for a service alert (Unix seconds).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AlertPeriod {
    /// Window start in Unix seconds, when bounded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<i64>,
    /// Window end in Unix seconds, when bounded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<i64>,
}

/// A stop, route, trip or service kind affected by an alert.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AlertEntity {
    /// Affected stop ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_id: Option<String>,
    /// Affected route ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_id: Option<String>,
    /// Affected direction ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction_id: Option<i32>,
    /// Affected trip ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trip_id: Option<String>,
    /// Affected GTFS `route_type`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_type: Option<i32>,
}

/// A rider-facing service alert.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TransitAlert {
    /// Short summary title.
    pub title: String,
    /// Optional longer description.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Active periods for the alert.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub periods: Vec<AlertPeriod>,
    /// Stops, routes or trips affected by the alert.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub entities: Vec<AlertEntity>,
}

/// The answer to `GET /api/wayline/v1/transit/alerts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TransitAlertsResponse {
    /// The Wayline server that answered.
    pub source: Source,
    /// Data sources and engines to credit.
    pub providers: Vec<Provider>,
    /// When the underlying alerts feed was last fetched, in RFC 3339 format.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetched_at: Option<String>,
    /// Matching active service alerts.
    pub alerts: Vec<TransitAlert>,
}
