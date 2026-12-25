//! Live vehicles, service alerts and the messages of the `/live` WebSocket.

use crate::TransitMode;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::{DeparturesResponse, Problem, Provider, Source};

/// One live feed and how fresh it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct LiveFeed {
    /// The feed's id on this server, which also starts the stop, route and trip IDs from it.
    pub id: String,
    /// Who publishes the feed, to credit beside its vehicles.
    pub name: String,
    /// The publisher's page about the data, for the credit's link.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub website: Option<String>,
    /// When the feed says it was made, in RFC 3339 format. Missing until the first report.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    /// True when the feed's last report is too old to show as live, or none has arrived. Its
    /// vehicles are then left out.
    pub stale: bool,
}

/// One vehicle and where it last was.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct LiveVehicle {
    /// Stable while the feed keeps the vehicle's ID.
    pub id: String,
    /// The [`LiveFeed`] it comes from.
    pub feed: String,
    /// Position as `[longitude, latitude]`.
    pub location: [f64; 2],
    /// Direction of travel in degrees clockwise from north. The feed's own when it sends one,
    /// else worked out from the way the trip takes or the last move; left out when neither
    /// can tell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bearing: Option<f32>,
    /// When the position was measured, in RFC 3339 format.
    pub observed_at: String,
    /// Feed route ID, when the vehicle is on a trip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_id: Option<String>,
    /// The line's name, when the feed's route IDs hold one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line_name: Option<String>,
    /// Feed trip ID, when the vehicle is on a trip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trip_id: Option<String>,
    /// The trip as `GET /transit/trips/{id}` takes it, when the timetable knows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timetable_trip_id: Option<String>,
    /// Where the trip is headed, when the timetable says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headsign: Option<String>,
    /// The kind of service, such as `bus` or `light-rail`, when the timetable knows the line.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<TransitMode>,
}

/// The vehicles inside a map view.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct VehiclesInView {
    /// The feeds that cover the view, stale ones included.
    pub feeds: Vec<LiveFeed>,
    /// Vehicles inside the view with a recent position.
    pub vehicles: Vec<LiveVehicle>,
    /// True when the view held more vehicles than one answer carries.
    pub more: bool,
}

/// The answer to `GET /api/wayline/v1/live/vehicles`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct VehiclesResponse {
    /// The Wayline server that answered.
    pub source: Source,
    /// Who to credit for the feeds in this answer.
    pub providers: Vec<Provider>,
    /// The vehicles and the feeds they come from.
    #[serde(flatten)]
    pub view: VehiclesInView,
}

/// When an alert is in force. Either end may be open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ActivePeriod {
    /// Start in RFC 3339 format.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    /// End in RFC 3339 format.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<String>,
}

/// One thing an alert is about. Every field that is set must match.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AlertScope {
    /// Feed stop ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_id: Option<String>,
    /// Feed route ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_id: Option<String>,
    /// Direction ID on the route.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction_id: Option<String>,
    /// Feed trip ID.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trip_id: Option<String>,
    /// GTFS `route_type`, for alerts about a whole kind of service.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_type: Option<i32>,
}

/// One notice from a transit agency.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ServiceAlert {
    /// The feed it comes from.
    pub feed: String,
    /// One line of plain text.
    pub title: String,
    /// Plain text, with a blank line between paragraphs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// When it is in force. Empty means until it is withdrawn.
    pub active_periods: Vec<ActivePeriod>,
    /// What it is about.
    pub affects: Vec<AlertScope>,
}

/// The answer to `GET /api/wayline/v1/transit/alerts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AlertsResponse {
    /// The Wayline server that answered.
    pub source: Source,
    /// Who to credit for the alerts.
    pub providers: Vec<Provider>,
    /// Alerts in force now, in the order the feeds list them.
    pub alerts: Vec<ServiceAlert>,
}

/// What a client sends over the `/live` WebSocket, as JSON text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum LiveRequest {
    /// Follow a map view or some stops. Give either `view` or `stops`. Subscribing again with the
    /// same `id` replaces what it followed, which is how a moving map keeps up.
    Subscribe {
        /// A name the client picks, repeated in every message about this subscription.
        id: String,
        /// Send the vehicles inside `[west, south, east, north]`, in degrees.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        view: Option<[f64; 4]>,
        /// Send the departure board of these feed stop IDs.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        stops: Vec<String>,
    },
    /// Stop following.
    Unsubscribe {
        /// The subscription's name.
        id: String,
    },
}

/// What the server sends over the `/live` WebSocket, as JSON text. Each message is complete: it
/// replaces what the one before it with the same `id` said.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum LiveMessage {
    /// The vehicles in a view, sent at once and then whenever a feed reports or goes stale.
    Vehicles {
        /// The subscription's name.
        id: String,
        /// The vehicles and the feeds they come from.
        #[serde(flatten)]
        view: VehiclesInView,
    },
    /// A departure board, sent at once and then whenever it changes.
    Departures {
        /// The subscription's name.
        id: String,
        /// The board, as `GET /transit/departures` answers it.
        board: Box<DeparturesResponse>,
    },
    /// Something in a request couldn't be done. The connection stays open.
    Error {
        /// The subscription's name, when the request had one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        /// What went wrong.
        problem: Problem,
    },
}
