//! Turning an OSRM-shaped answer into Wayline's own route model.

use serde::Deserialize;
use serde_json::Value;
use wayline_kit::{ApiProblem, UpstreamError};
use wayline_model::{Route, RouteAvoid, RouteLeg, RouteStep};

use crate::polyline;

#[derive(Deserialize)]
struct OsrmRoute {
    distance: f64,
    duration: f64,
    geometry: Option<String>,
    legs: Vec<OsrmLeg>,
    #[serde(default)]
    avoid_unmet: Vec<RouteAvoid>,
}

#[derive(Deserialize)]
struct OsrmLeg {
    distance: f64,
    duration: f64,
    #[serde(default)]
    summary: String,
    steps: Vec<OsrmStep>,
}

#[derive(Deserialize)]
struct OsrmStep {
    #[serde(default)]
    geometry: String,
    maneuver: OsrmManeuver,
    #[serde(default)]
    name: String,
    #[serde(default)]
    r#ref: Option<String>,
    distance: f64,
    duration: f64,
}

#[derive(Deserialize)]
struct OsrmManeuver {
    #[serde(rename = "type")]
    kind: String,
    modifier: Option<String>,
    instruction: Option<String>,
    location: [f64; 2],
}

fn non_empty(text: Option<String>) -> Option<String> {
    text.filter(|text| !text.trim().is_empty())
}

/// One OSRM route object as a Wayline [`Route`].
pub(crate) fn route(value: &Value) -> Result<Route, ApiProblem> {
    let route = OsrmRoute::deserialize(value).map_err(|_| UpstreamError::Decode)?;
    let legs: Vec<RouteLeg> = route
        .legs
        .into_iter()
        .map(|leg| RouteLeg {
            distance_m: leg.distance,
            duration_s: leg.duration,
            summary: leg.summary,
            shape: polyline::join(leg.steps.iter().map(|step| step.geometry.as_str())),
            steps: leg
                .steps
                .into_iter()
                .map(|step| RouteStep {
                    maneuver: step.maneuver.kind,
                    modifier: non_empty(step.maneuver.modifier),
                    instruction: non_empty(step.maneuver.instruction),
                    street: non_empty(Some(step.name)).or_else(|| non_empty(step.r#ref)),
                    location: step.maneuver.location,
                    distance_m: step.distance,
                    duration_s: step.duration,
                })
                .collect(),
        })
        .collect();
    let shape = route
        .geometry
        .filter(|line| !line.is_empty())
        .unwrap_or_else(|| polyline::join(legs.iter().map(|leg| leg.shape.as_str())));
    Ok(Route {
        distance_m: route.distance,
        duration_s: route.duration,
        shape,
        legs,
        avoid_unmet: route.avoid_unmet,
    })
}
