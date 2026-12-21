//! The routing engine behind the module, and the Valhalla adapter for it.

use std::future::Future;

use serde::Deserialize;
use serde_json::Value;
use wayline_kit::{ApiProblem, Readiness, Upstream, UpstreamError};
use wayline_model::{Problem, ProblemKind, Provider};

/// What the module needs from a street routing engine. Valhalla is the one engine today; an
/// engine is chosen in the settings, and a new one implements this trait.
pub trait RoutingEngine: Send + Sync + 'static {
    /// Routes for a request body built by this module, in the OSRM shape.
    fn routes(&self, body: &Value) -> impl Future<Output = Result<Osrm, ApiProblem>> + Send;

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
        (Some(170 | 442 | 443), _) | (_, Some("NoRoute")) => {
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
