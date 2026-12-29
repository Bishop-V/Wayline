//! The `routing` module: street routes for driving, cycling and walking, the same routes in the
//! shape turn-by-turn guidance reads, and travel time areas.
//!
//! Layer 2. The routes come from a routing engine, Valhalla today, behind the
//! [`RoutingEngine`] trait. The module checks every request against its limits and its area
//! first, so a place outside the area gets a clear `outside-coverage` problem instead of an
//! empty route. See `README.md` beside this file.

mod avoid;
mod convert;
mod engine;
mod polyline;
mod request;

use std::sync::Arc;

use axum::{
    Json, Router,
    body::Bytes,
    extract::State,
    http::{HeaderValue, header::CACHE_CONTROL},
    response::{IntoResponse, Response},
    routing::post,
};
use serde::Deserialize;
use wayline_kit::{ApiProblem, Module, Readiness, Shared, UpstreamSettings, Validate};
use wayline_model::{
    IsochroneRequest, Isochrones, NavigationRoutes, Problem, RouteOrder, RouteRequest, Routes,
    Source,
};

pub use engine::{Osrm, RoutingEngine, Valhalla, Way};
pub use request::{MAX_CONTOURS, MAX_MINUTES, MAX_STOPS};

/// The `[modules.routing]` settings.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// The Valhalla server's address. Run your own: every route request carries the visitor's
    /// start and destination.
    pub valhalla_url: String,
    /// The language of instructions when a request names none, as a BCP 47 tag.
    pub language: String,
    /// Limits for the calls to Valhalla.
    pub http: UpstreamSettings,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            valhalla_url: "http://127.0.0.1:8002".to_owned(),
            language: "en-US".to_owned(),
            http: UpstreamSettings {
                timeout_ms: 10_000,
                ..UpstreamSettings::default()
            },
        }
    }
}

impl Validate for Config {
    fn validate(&self) -> Result<(), String> {
        if !(self.valhalla_url.starts_with("http://") || self.valhalla_url.starts_with("https://"))
        {
            return Err("`valhalla_url` must be an http:// or https:// address".to_owned());
        }
        if !request::valid_language(&self.language) {
            return Err("`language` must be a BCP 47 tag such as `en-US`".to_owned());
        }
        self.http.validate()
    }
}

/// The `routing` module.
pub struct Routing {
    source: Source,
    coverage: Vec<Vec<[f64; 2]>>,
    language: String,
    engine: Valhalla,
}

impl std::fmt::Debug for Routing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Routing").finish_non_exhaustive()
    }
}

impl Module for Routing {
    const NAME: &'static str = "routing";
    type Config = Config;

    async fn build(config: Config, shared: &Shared) -> anyhow::Result<Self> {
        Ok(Self {
            source: shared.source().clone(),
            coverage: shared.coverage().to_vec(),
            language: config.language,
            engine: Valhalla::new(
                shared.upstream("valhalla", &config.http)?,
                &config.valhalla_url,
            ),
        })
    }

    fn routes(self: &Arc<Self>) -> Router {
        Router::new()
            .route("/routes", post(routes))
            .route("/routes/navigation", post(navigation))
            .route("/routes/order", post(order))
            .route("/isochrones", post(isochrones))
            .with_state(Arc::clone(self))
    }

    async fn ready(&self) -> Readiness {
        self.engine.ready().await
    }
}

/// Answers that carry the visitor's start and destination are never kept by caches.
fn private(body: impl IntoResponse) -> Response {
    let mut response = body.into_response();
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// Plan street routes
///
/// Routes for driving, cycling or walking from the start through any stops to the destination,
/// as Wayline's own route model: summary figures, legs, steps and lines. Every stop must be
/// inside the area this server routes in.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/routes",
    tag = "routing",
    request_body = RouteRequest,
    responses(
        (status = 200, description = "The best route, then any alternatives", body = Routes),
        (status = 400, description = "A request outside the limits", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "A place outside this server's area (`outside-coverage`), or no route between the places (`no-route`)", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "The routing engine didn't answer", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn routes(State(routing): State<Arc<Routing>>, body: Bytes) -> Result<Response, ApiProblem> {
    let request: RouteRequest = request::parse(&body, "route request")?;
    let valhalla = request::route_body(&request, &routing.coverage, &routing.language)?;
    let answer = avoid::plan(&routing.engine, &request, valhalla).await?;
    let routes = answer
        .routes
        .iter()
        .map(convert::route)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(private(Json(Routes {
        source: routing.source.clone(),
        providers: routing.engine.providers(),
        routes,
    })))
}

/// Plan routes for turn-by-turn guidance
///
/// The same request as `POST /routes`, answered in the OSRM shape with banner and voice
/// instructions, which turn-by-turn guidance (Ferrostar) reads on the web, Android and iOS.
/// Where OpenStreetMap has them, banners carry the lanes before a turn, and a driving route's
/// legs carry the speed limit of each stretch (`annotation.maxspeed`).
#[utoipa::path(
    post,
    path = "/api/wayline/v1/routes/navigation",
    tag = "routing",
    request_body = RouteRequest,
    responses(
        (status = 200, description = "OSRM routes with guidance", body = NavigationRoutes),
        (status = 400, description = "A request outside the limits", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "A place outside this server's area (`outside-coverage`), or no route between the places (`no-route`)", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "The routing engine didn't answer", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn navigation(
    State(routing): State<Arc<Routing>>,
    body: Bytes,
) -> Result<Response, ApiProblem> {
    let request: RouteRequest = request::parse(&body, "route request")?;
    let mut valhalla = request::route_body(&request, &routing.coverage, &routing.language)?;
    request::add_speed_limits(&request, &mut valhalla);
    let answer = avoid::plan(&routing.engine, &request, valhalla).await?;
    Ok(private(Json(NavigationRoutes {
        code: "Ok".to_owned(),
        source: routing.source.clone(),
        providers: routing.engine.providers(),
        routes: answer.routes,
        waypoints: answer.waypoints,
    })))
}

/// Find the quickest order for stops
///
/// The same request as `POST /routes`, answered with the order to visit its stops in, keeping the
/// start and the destination where they are. Plan the route in that order to see what it saves:
/// the engine estimates the order from travel times between each pair of places, so it isn't
/// promised to be quicker than the one asked with. `heading` and `alternatives` don't change it.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/routes/order",
    tag = "routing",
    request_body = RouteRequest,
    responses(
        (status = 200, description = "The stops in the order to visit them", body = RouteOrder),
        (status = 400, description = "A request outside the limits", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "A place outside this server's area (`outside-coverage`), or no route between the places (`no-route`)", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "The routing engine didn't answer", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn order(State(routing): State<Arc<Routing>>, body: Bytes) -> Result<Response, ApiProblem> {
    let request: RouteRequest = request::parse(&body, "route request")?;
    let valhalla = request::order_body(&request, &routing.coverage, &routing.language)?;
    let order = avoid::order(&routing.engine, &request, valhalla).await?;
    Ok(private(Json(RouteOrder {
        source: routing.source.clone(),
        providers: routing.engine.providers(),
        order,
    })))
}

/// Travel time areas
///
/// The area reachable from a place within each travel time, by car, bicycle or on foot, as
/// GeoJSON polygons.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/isochrones",
    tag = "routing",
    request_body = IsochroneRequest,
    responses(
        (status = 200, description = "One polygon for each travel time", body = Isochrones),
        (status = 400, description = "A request outside the limits", body = Problem, content_type = "application/problem+json"),
        (status = 422, description = "A place outside this server's area (`outside-coverage`), or no road near it (`no-route`)", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "The routing engine didn't answer", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn isochrones(
    State(routing): State<Arc<Routing>>,
    body: Bytes,
) -> Result<Response, ApiProblem> {
    let request: IsochroneRequest = request::parse(&body, "travel time request")?;
    let valhalla = request::isochrone_body(&request, &routing.coverage)?;
    let features = routing.engine.isochrones(&valhalla).await?;
    Ok(private(Json(Isochrones {
        kind: "FeatureCollection".to_owned(),
        source: routing.source.clone(),
        providers: routing.engine.providers(),
        features,
    })))
}

/// This module's part of the OpenAPI description, merged into the server's.
pub fn openapi() -> utoipa::openapi::OpenApi {
    use utoipa::OpenApi as _;

    #[derive(utoipa::OpenApi)]
    #[openapi(
        paths(routes, navigation, order, isochrones),
        components(schemas(
            wayline_model::RouteRequest,
            wayline_model::Routes,
            wayline_model::Route,
            wayline_model::RouteLeg,
            wayline_model::RouteStep,
            wayline_model::RouteOrder,
            wayline_model::NavigationRoutes,
            wayline_model::IsochroneRequest,
            wayline_model::Isochrones,
            wayline_model::StreetMode,
            wayline_model::RoutePreference,
            wayline_model::RouteAvoid,
            wayline_model::DistanceUnits,
        )),
        tags((name = "routing", description = "Street routes, turn-by-turn guidance and travel time areas")),
    )]
    struct Doc;

    Doc::openapi()
}
