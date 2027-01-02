//! The routing engine behind the module, and the Valhalla adapter for it.

use std::future::Future;

use serde::Deserialize;
use serde_json::{Value, json};
use wayline_kit::{ApiProblem, Readiness, Upstream, UpstreamError};
use wayline_model::{Problem, ProblemKind, Provider};

use crate::polyline;

/// What the module needs from a street routing engine. Valhalla is the one engine today; an
/// engine is chosen in the settings, and a new one implements this trait.
pub trait RoutingEngine: Send + Sync + 'static {
    /// Routes for a request body built by this module, in the OSRM shape.
    fn routes(&self, body: &Value) -> impl Future<Output = Result<Osrm, ApiProblem>> + Send;

    /// The quickest order to visit the positions of a request body built by this module in,
    /// keeping the first and the last where they are: each entry is a position's index in the
    /// request.
    fn order(&self, body: &Value) -> impl Future<Output = Result<Vec<u32>, ApiProblem>> + Send;

    /// The ways a route follows, from its line with precision 6 and the kind of travel it was
    /// found for, as the engine names it.
    fn ways(
        &self,
        shape: &str,
        costing: &str,
    ) -> impl Future<Output = Result<Vec<Way>, ApiProblem>> + Send;

    /// Travel time areas, as GeoJSON features.
    fn isochrones(
        &self,
        body: &Value,
    ) -> impl Future<Output = Result<Vec<Value>, ApiProblem>> + Send;

    /// Whether the engine answers.
    fn ready(&self) -> impl Future<Output = Readiness> + Send;

    /// Who makes the routes and whose map data they follow, to credit in every answer.
    fn providers(&self) -> Vec<Provider>;
}

/// An OSRM-shaped answer: routes and the waypoints where the stops met the road.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Osrm {
    /// OSRM route objects.
    #[serde(default)]
    pub routes: Vec<Value>,
    /// OSRM waypoint objects.
    #[serde(default)]
    pub waypoints: Vec<Value>,
}

/// A stretch of road or path that a route follows.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Way {
    /// Its length, in metres.
    pub length_m: f64,
    /// Whether it is a flight of stairs.
    pub stairs: bool,
    /// Whether its surface is unpaved.
    pub unpaved: bool,
    /// Whether it is a main road by its type, from a secondary road up to a motorway.
    pub main_road: bool,
    /// Whether it has a lane for bicycles.
    pub cycle_lane: bool,
    /// A position on it away from its ends, `[longitude, latitude]`.
    pub middle: Option<[f64; 2]>,
}

/// One edge of Valhalla's `/trace_attributes` answer.
#[derive(Deserialize)]
struct Edge {
    /// In kilometres.
    length: f64,
    #[serde(default)]
    r#use: String,
    #[serde(default)]
    road_class: String,
    #[serde(default)]
    unpaved: bool,
    #[serde(default)]
    cycle_lane: String,
    /// Where it starts and ends along the traced line.
    begin_shape_index: Option<usize>,
    end_shape_index: Option<usize>,
}

impl Edge {
    /// The road or path it is, on the line that was traced.
    fn way(self, line: &[[f64; 2]]) -> Way {
        let edge = self;
        Way {
            middle: middle(line, edge.begin_shape_index, edge.end_shape_index),
            length_m: edge.length * 1000.0,
            stairs: edge.r#use == "steps",
            unpaved: edge.unpaved,
            main_road: matches!(
                edge.road_class.as_str(),
                "motorway" | "trunk" | "primary" | "secondary"
            ),
            // `shared` is a lane shared with the traffic.
            cycle_lane: matches!(edge.cycle_lane.as_str(), "dedicated" | "separated"),
        }
    }
}

/// A position halfway along part of a line, never one of that part's ends.
fn middle(line: &[[f64; 2]], begin: Option<usize>, end: Option<usize>) -> Option<[f64; 2]> {
    let part = line.get(begin?..=end?)?;
    match part {
        [] | [_] => None,
        [[west, south], [east, north]] => {
            Some([f64::midpoint(*west, *east), f64::midpoint(*south, *north)])
        }
        _ => part.get(part.len() / 2).copied(),
    }
}

/// A [Valhalla](https://github.com/valhalla/valhalla) server, usually on the same machine.
#[derive(Debug)]
pub struct Valhalla {
    upstream: Upstream,
    url: String,
}

impl Valhalla {
    /// The Valhalla server at `url`, such as `http://127.0.0.1:8002`.
    pub fn new(upstream: Upstream, url: &str) -> Self {
        Self {
            upstream,
            url: url.trim_end_matches('/').to_owned(),
        }
    }

    async fn post(&self, path: &str, body: &Value) -> Result<Value, ApiProblem> {
        let answer = self
            .upstream
            .post(&format!("{}{path}", self.url))
            .json(body)
            .send()
            .await?;
        // Non-JSON or empty bodies fall back to Null: engine_error maps Null to
        // UpstreamError::Status(400) on errors, and Osrm/features deserialisation reports Decode on 2xx.
        let value: Value = answer.json().unwrap_or(Value::Null);
        if answer.status().is_success() {
            Ok(value)
        } else {
            Err(engine_error(&value))
        }
    }
}

#[derive(Deserialize, Default)]
struct ValhallaError {
    error_code: Option<u32>,
    code: Option<String>,
}

/// Turns Valhalla's error answer into a problem the apps understand, without passing on its
/// text, which can hold the request's positions.
fn engine_error(value: &Value) -> ApiProblem {
    let error = ValhallaError::deserialize(value).unwrap_or_default();
    let problem = |kind, detail: &str| ApiProblem(Problem::of(kind).with_detail(detail));
    match (error.error_code, error.code.as_deref()) {
        (Some(171), _) | (_, Some("NoSegment")) => problem(
            ProblemKind::NoRoute,
            "One of the places is too far from any road or path to route from.",
        ),
        (Some(170 | 441 | 442 | 443), _) | (_, Some("NoRoute")) => {
            problem(ProblemKind::NoRoute, "No route connects these places.")
        }
        (Some(150..=158), _) => problem(
            ProblemKind::InvalidRequest,
            "The route or area is larger than this server allows. Try closer places or fewer stops.",
        ),
        _ => ApiProblem::from(UpstreamError::Status(400)),
    }
}

impl RoutingEngine for Valhalla {
    async fn routes(&self, body: &Value) -> Result<Osrm, ApiProblem> {
        let value = self.post("/route", body).await?;
        let answer = Osrm::deserialize(&value).map_err(|_| UpstreamError::Decode)?;
        if answer.routes.is_empty() {
            return Err(engine_error(&value));
        }
        Ok(answer)
    }

    async fn order(&self, body: &Value) -> Result<Vec<u32>, ApiProblem> {
        #[derive(Deserialize)]
        struct Answer {
            trip: Trip,
        }
        #[derive(Deserialize)]
        struct Trip {
            /// In the order to visit them.
            locations: Vec<Location>,
        }
        #[derive(Deserialize)]
        struct Location {
            original_index: u32,
        }
        let value = self.post("/optimized_route", body).await?;
        let answer = Answer::deserialize(value).map_err(|_| UpstreamError::Decode)?;
        Ok(answer
            .trip
            .locations
            .into_iter()
            .map(|location| location.original_index)
            .collect())
    }

    async fn ways(&self, shape: &str, costing: &str) -> Result<Vec<Way>, ApiProblem> {
        #[derive(Deserialize)]
        struct Trace {
            edges: Vec<Edge>,
            #[serde(default)]
            shape: String,
        }
        // The line is the engine's own, so it can be walked edge by edge with no guessing.
        let body = json!({
            "encoded_polyline": shape,
            "shape_format": "polyline6",
            "shape_match": "edge_walk",
            "costing": costing,
            "units": "kilometers",
            "filters": {
                "action": "include",
                "attributes": [
                    "edge.length", "edge.use", "edge.road_class", "edge.unpaved", "edge.cycle_lane",
                    "edge.begin_shape_index", "edge.end_shape_index", "shape",
                ],
            },
        });
        let value = self.post("/trace_attributes", &body).await?;
        let trace = Trace::deserialize(value).map_err(|_| UpstreamError::Decode)?;
        let line = polyline::decode(&trace.shape);
        Ok(trace
            .edges
            .into_iter()
            .map(|edge| edge.way(&line))
            .collect())
    }

    async fn isochrones(&self, body: &Value) -> Result<Vec<Value>, ApiProblem> {
        let value = self.post("/isochrone", body).await?;
        match value.get("features") {
            Some(Value::Array(features)) => Ok(features.clone()),
            _ => Err(UpstreamError::Decode.into()),
        }
    }

    async fn ready(&self) -> Readiness {
        match self
            .upstream
            .get(&format!("{}/status", self.url))
            .send()
            .await
        {
            Ok(answer) if answer.status().is_success() => Readiness::Ready,
            _ => Readiness::NotReady("the Valhalla routing server isn't answering".to_owned()),
        }
    }

    fn providers(&self) -> Vec<Provider> {
        vec![
            Provider {
                name: "Valhalla".to_owned(),
                url: "https://github.com/valhalla/valhalla".to_owned(),
                licence: "MIT".to_owned(),
            },
            Provider {
                name: "OpenStreetMap contributors".to_owned(),
                url: "https://www.openstreetmap.org/copyright".to_owned(),
                licence: "ODbL-1.0".to_owned(),
            },
        ]
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use wayline_model::{Problem, ProblemKind};

    use super::engine_error;

    #[test]
    fn valhalla_errors_become_problems_without_its_text() {
        let cases = [
            (
                json!({ "error_code": 442, "error": "No path could be found for input" }),
                ProblemKind::NoRoute,
            ),
            // `/optimized_route`'s, when a place can't be reached from the others.
            (
                json!({ "error_code": 441, "error": "Location is unreachable at index 1" }),
                ProblemKind::NoRoute,
            ),
            (
                json!({ "error_code": 171, "error": "No suitable edges near location" }),
                ProblemKind::NoRoute,
            ),
            (
                json!({ "code": "NoRoute", "message": "Impossible route between points" }),
                ProblemKind::NoRoute,
            ),
            (
                json!({ "error_code": 154, "error": "Path distance exceeds the max distance limit" }),
                ProblemKind::InvalidRequest,
            ),
            (
                json!({ "error_code": 199, "error": "Unknown" }),
                ProblemKind::UpstreamUnavailable,
            ),
            (json!(null), ProblemKind::UpstreamUnavailable),
        ];
        for (answer, kind) in cases {
            let problem = engine_error(&answer).0;
            assert_eq!(problem.kind, Problem::of(kind).kind, "{answer}");
            assert!(!format!("{problem:?}").contains("edges"));
        }
    }
}
