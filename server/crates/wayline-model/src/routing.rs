use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::{Provider, Source};

/// How a street route is travelled.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum StreetMode {
    /// By car.
    Drive,
    /// By bicycle.
    Bike,
    /// On foot.
    Walk,
}

/// What a route favours over the default, which is the quickest reasonable route.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RoutePreference {
    /// The quickest reasonable route.
    Fastest,
    /// The shortest distance (driving).
    Shortest,
    /// Fewer and gentler hills (cycling).
    FewerHills,
    /// Step-free paths for a wheelchair (walking).
    Accessible,
}

/// Something a route keeps away from where it can. Each is for the ways of travelling it names, and
/// ignored for the others.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RouteAvoid {
    /// Toll roads (driving).
    Tolls,
    /// Motorways and other highways (driving).
    Highways,
    /// Ferries (driving).
    Ferries,
    /// Gravel, dirt and other unpaved roads (driving).
    Unpaved,
    /// Main roads, going by the type of road and not by the traffic on it (cycling).
    BusyRoads,
    /// Stairs (walking).
    Stairs,
}

/// How distances are written in spoken and banner instructions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum DistanceUnits {
    /// Kilometres and metres.
    #[default]
    Metric,
    /// Miles and feet.
    Imperial,
}

/// The body of `POST /api/wayline/v1/routes` and `POST /api/wayline/v1/routes/navigation`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct RouteRequest {
    /// How the route is travelled.
    pub mode: StreetMode,
    /// The start, any stops in order, and the destination, each `[longitude, latitude]`. From
    /// 2 to 20 positions, with no two in a row the same.
    pub stops: Vec<[f64; 2]>,
    /// The direction of travel at the start, in degrees clockwise from north, so a new route
    /// keeps going the way the person is already heading.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading: Option<f64>,
    /// What the route favours. The default is `fastest`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preference: Option<RoutePreference>,
    /// What the route keeps away from where it can. A choice for another way of travelling is
    /// ignored. Each route lists what it still has of `unpaved`, `busy-roads` and `stairs` in
    /// `avoid_unmet`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub avoid: Vec<RouteAvoid>,
    /// Up to two other routes as well, when there are exactly two stops.
    #[serde(default)]
    pub alternatives: bool,
    /// How distances are written in instructions.
    #[serde(default)]
    pub units: DistanceUnits,
    /// The language of instructions, as a BCP 47 tag such as `en-US` or `pt-PT`. The server's
    /// default when missing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
}

/// The answer to `POST /api/wayline/v1/routes`: Wayline's own route model, the same whatever
/// engine made the routes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Routes {
    /// The server that answered.
    pub source: Source,
    /// Who made the routes, and the map data they follow, credited as their licence asks.
    pub providers: Vec<Provider>,
    /// The best route first, then any alternatives.
    pub routes: Vec<Route>,
}

/// One way to travel between all the stops.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Route {
    /// The whole length, in metres.
    pub distance_m: f64,
    /// The expected travel time, in seconds.
    pub duration_s: f64,
    /// The whole route's line, as an encoded polyline with precision 6.
    pub shape: String,
    /// One leg between each stop and the next.
    pub legs: Vec<RouteLeg>,
    /// What the route was asked to avoid and has all the same, as nothing else leads there or the
    /// way round is far too long: `unpaved`, `busy-roads` or `stairs`. The others aren't checked.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub avoid_unmet: Vec<RouteAvoid>,
}

/// The part of a route between one stop and the next.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct RouteLeg {
    /// The leg's length, in metres.
    pub distance_m: f64,
    /// The leg's expected travel time, in seconds.
    pub duration_s: f64,
    /// The main roads the leg follows, for telling routes apart: `A2, IC19`. Empty when the
    /// engine gave none.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub summary: String,
    /// The leg's line, as an encoded polyline with precision 6.
    pub shape: String,
    /// The turns along the leg, from leaving the stop to arriving at the next.
    pub steps: Vec<RouteStep>,
}

/// One manoeuvre and the stretch of road after it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct RouteStep {
    /// The kind of manoeuvre, as in OSRM: `depart`, `turn`, `continue`, `new name`, `merge`,
    /// `on ramp`, `off ramp`, `fork`, `roundabout`, `rotary`, `exit roundabout`, `arrive` and so
    /// on.
    pub maneuver: String,
    /// Which way, as in OSRM: `left`, `slight right`, `sharp left`, `straight`, `uturn`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modifier: Option<String>,
    /// The written instruction, in the request's language.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instruction: Option<String>,
    /// The street's name, or its number when it has no name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub street: Option<String>,
    /// Where the manoeuvre is, `[longitude, latitude]`.
    pub location: [f64; 2],
    /// The length of the stretch after the manoeuvre, in metres.
    pub distance_m: f64,
    /// The expected time for that stretch, in seconds.
    pub duration_s: f64,
}

/// The answer to `POST /api/wayline/v1/routes/navigation`: routes in the OSRM shape, with the
/// banner and voice instructions that turn-by-turn guidance (Ferrostar) reads.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct NavigationRoutes {
    /// Always `Ok`, as OSRM answers when it found routes.
    pub code: String,
    /// The server that answered.
    pub source: Source,
    /// Who made the routes, and the map data they follow.
    pub providers: Vec<Provider>,
    /// OSRM route objects, with legs, steps, `bannerInstructions` and `voiceInstructions`, and
    /// lines as encoded polylines with precision 6. As in `POST /routes`, `avoid_unmet` lists what
    /// a route was asked to avoid and has all the same.
    #[schema(value_type = Vec<Object>)]
    pub routes: Vec<serde_json::Value>,
    /// OSRM waypoint objects: where each stop met the road.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schema(value_type = Vec<Object>)]
    pub waypoints: Vec<serde_json::Value>,
}

/// The answer to `POST /api/wayline/v1/routes/order`: the quickest order to visit the stops in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct RouteOrder {
    /// The server that answered.
    pub source: Source,
    /// Who worked out the order, and the map data it follows.
    pub providers: Vec<Provider>,
    /// The request's positions in `stops`, counted from 0, in the order to visit them. It starts
    /// with 0 and ends with the last one, as the start and the destination stay where they are.
    pub order: Vec<u32>,
}

/// The body of `POST /api/wayline/v1/isochrones`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct IsochroneRequest {
    /// How the area is travelled.
    pub mode: StreetMode,
    /// The place to start from, `[longitude, latitude]`.
    pub center: [f64; 2],
    /// Travel times to draw an area for, in minutes: 1 to 4 of them, each from 1 to 120.
    pub minutes: Vec<u32>,
}

/// The answer to `POST /api/wayline/v1/isochrones`: a GeoJSON `FeatureCollection` with one
/// polygon feature for each travel time, largest first, each with a `contour` property holding
/// its minutes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Isochrones {
    /// Always `FeatureCollection`.
    #[serde(rename = "type")]
    pub kind: String,
    /// The server that answered.
    pub source: Source,
    /// Who made the areas, and the map data they follow.
    pub providers: Vec<Provider>,
    /// GeoJSON features, one for each travel time.
    #[schema(value_type = Vec<Object>)]
    pub features: Vec<serde_json::Value>,
}
