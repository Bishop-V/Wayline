//! The `transit` module: trip planning (with optional Transitous fallback), stop pages,
//! departure boards with lines grouped by kind of service, trip details and service alerts.
//!
//! Layer 2: depends on `wayline-model` and `wayline-kit` only. See `README.md` beside this file.

pub mod budget;
pub mod config;
pub mod convert;
pub mod engine;
pub mod gateway;
pub mod lines;
mod polyline;

use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderValue, header::CACHE_CONTROL},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::Utc;
use serde::Deserialize;
use wayline_kit::{ApiProblem, Module, Readiness, Shared, Visitor};
use wayline_model::{
    DeparturesResponse, Problem, ProblemKind, Source, TransitAlertsResponse, TransitStopResponse,
    TransitTiming, TransitTripResponse, TripRequest, TripsResponse,
};

pub use budget::{BudgetRefusal, TransitousBudget};
pub use config::{Config, TransitRoutingMode};
pub use engine::{Motis, TransitEngine};
pub use gateway::TransitGateway;

/// How far ahead a departure board looks, in seconds (2 hours).
pub const DEPARTURE_WINDOW_SECONDS: u32 = 2 * 60 * 60;

/// Minimum number of departures requested from MOTIS for a station page.
pub const DEPARTURE_COUNT: u32 = 24;

/// Default maximum trips returned by `POST /trips`.
const DEFAULT_TRIP_LIMIT: u32 = 6;
/// Upper bound on trips returned by `POST /trips`.
const MAX_TRIP_LIMIT: u32 = 12;

/// The `transit` module.
pub struct Transit {
    source: Source,
    gateway: TransitGateway<Motis, Motis>,
}

impl std::fmt::Debug for Transit {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Transit").finish_non_exhaustive()
    }
}

impl Module for Transit {
    const NAME: &'static str = "transit";
    type Config = Config;

    async fn build(config: Config, shared: &Shared) -> anyhow::Result<Self> {
        let local = Motis::local(
            shared.upstream("motis", &config.http)?,
            &config.motis_url,
            config.alerts_url.as_deref(),
        );
        let user_agent = config.transitous_user_agent();
        let transitous = Motis::transitous(
            shared.upstream("transitous", &config.http)?,
            &config.transitous_url,
            &user_agent,
        );
        let budget = TransitousBudget::new(
            config.transitous_daily_limit,
            config.transitous_client_limit,
            config.transitous_max_concurrent,
        );
        Ok(Self {
            source: shared.source().clone(),
            gateway: TransitGateway::new(
                config.mode,
                local,
                transitous,
                budget,
                config.cache_entries,
            ),
        })
    }

    fn routes(self: &Arc<Self>) -> Router {
        Router::new()
            .route("/trips", post(plan_trips))
            .route("/transit/stops/{id}", get(get_stop))
            .route("/transit/stops/{id}/departures", get(get_departures))
            .route("/transit/trips/{id}", get(get_trip))
            .route("/transit/alerts", get(get_alerts))
            .with_state(Arc::clone(self))
    }

    async fn ready(&self) -> Readiness {
        self.gateway.local().ready().await
    }
}

fn no_store(body: impl IntoResponse) -> Response {
    let mut response = body.into_response();
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn invalid(detail: impl Into<String>) -> ApiProblem {
    ApiProblem(Problem::of(ProblemKind::InvalidRequest).with_detail(detail))
}

fn valid_point(point: [f64; 2]) -> bool {
    let [lon, lat] = point;
    lon.is_finite()
        && lat.is_finite()
        && (-180.0..=180.0).contains(&lon)
        && (-90.0..=90.0).contains(&lat)
}

fn format_lat_lon([lon, lat]: [f64; 2]) -> String {
    format!("{lat:.6},{lon:.6}")
}

fn build_plan_params(request: &TripRequest) -> Result<(Vec<(String, String)>, bool), ApiProblem> {
    if !valid_point(request.from) {
        return Err(invalid(
            "`from` must be a valid [longitude, latitude] coordinate.",
        ));
    }
    if !valid_point(request.to) {
        return Err(invalid(
            "`to` must be a valid [longitude, latitude] coordinate.",
        ));
    }
    if let Some(limit) = request.limit
        && !(1..=MAX_TRIP_LIMIT).contains(&limit)
    {
        return Err(invalid("`limit` must be between 1 and 12."));
    }

    let modes = if request.modes.is_empty() {
        "TRANSIT".to_owned()
    } else {
        request.modes.join(",")
    };
    let mut params = vec![
        ("fromPlace".to_owned(), format_lat_lon(request.from)),
        ("toPlace".to_owned(), format_lat_lon(request.to)),
        ("transitModes".to_owned(), modes),
        ("directModes".to_owned(), String::new()),
    ];
    if matches!(
        request.preference,
        wayline_model::TripPreference::Accessible
    ) {
        params.push(("pedestrianProfile".to_owned(), "WHEELCHAIR".to_owned()));
    }
    if let Some(max_transfers) = request.max_transfers {
        params.push(("maxTransfers".to_owned(), max_transfers.to_string()));
    }

    let arrive_by = match &request.timing {
        TransitTiming::Now => false,
        TransitTiming::Depart { time } => {
            if chrono::DateTime::parse_from_rfc3339(time).is_err() {
                return Err(invalid("`timing.time` must be a valid RFC 3339 timestamp."));
            }
            params.push(("time".to_owned(), time.clone()));
            params.push(("arriveBy".to_owned(), "false".to_owned()));
            false
        }
        TransitTiming::Arrive { time } => {
            if chrono::DateTime::parse_from_rfc3339(time).is_err() {
                return Err(invalid("`timing.time` must be a valid RFC 3339 timestamp."));
            }
            params.push(("time".to_owned(), time.clone()));
            params.push(("arriveBy".to_owned(), "true".to_owned()));
            true
        }
    };

    Ok((params, arrive_by))
}

/// Plan transit trips
///
/// Plans transit trips with Leave now, Depart at or Arrive by, returning Wayline's trip model,
/// which source answered (`local` or `transitous`), and per-stop time zones.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/trips",
    tag = "transit",
    request_body = TripRequest,
    responses(
        (status = 200, description = "Planned transit trips", body = TripsResponse),
        (status = 400, description = "Invalid trip request", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "Transitous daily, hourly or concurrency limit reached", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "The transit planner didn't answer", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn plan_trips(
    State(transit): State<Arc<Transit>>,
    visitor: Option<Extension<Visitor>>,
    body: Bytes,
) -> Result<Response, ApiProblem> {
    let request: TripRequest = serde_json::from_slice(&body)
        .map_err(|_| invalid("The trip request body could not be parsed."))?;
    let (params, arrive_by) = build_plan_params(&request)?;
    let visitor_ip = visitor
        .map(|Extension(v)| v.0.into_inner())
        .unwrap_or(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST));

    let planned = transit.gateway.plan(&params, visitor_ip).await?;
    let trips: Vec<_> = planned
        .plan
        .itineraries
        .iter()
        .map(convert::convert_itinerary)
        .collect();
    let limit = usize::try_from(request.limit.unwrap_or(DEFAULT_TRIP_LIMIT))
        .unwrap_or(DEFAULT_TRIP_LIMIT as usize);
    let trips = convert::sort_and_limit_trips(trips, request.preference, arrive_by, limit);

    Ok(no_store(Json(TripsResponse {
        source: transit.source.clone(),
        answered_by: planned.answered_by,
        providers: planned.providers,
        trips,
    })))
}

/// Get a transit stop
///
/// Returns stop metadata and the lines serving the stop grouped by kind of service.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/transit/stops/{id}",
    tag = "transit",
    params(("id" = String, Path, description = "Feed stop ID")),
    responses(
        (status = 200, description = "Stop details and grouped lines", body = TransitStopResponse),
        (status = 404, description = "No such stop", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "The transit planner didn't answer", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn get_stop(
    State(transit): State<Arc<Transit>>,
    Path(id): Path<String>,
) -> Result<Response, ApiProblem> {
    if id.trim().is_empty() {
        return Err(invalid("Stop ID must not be empty."));
    }
    let raw = transit
        .gateway
        .local()
        .stop_times(&id, DEPARTURE_COUNT, DEPARTURE_WINDOW_SECONDS)
        .await?;
    let departures = convert::convert_departures(&raw.stop_times);
    let first = raw.stop_times.first().map(|st| &st.place);
    let line_groups = lines::group_station_lines(&departures);
    let response = TransitStopResponse {
        source: transit.source.clone(),
        providers: transit.gateway.local().providers(),
        id,
        name: first.map(|p| p.name.clone()).filter(|s| !s.is_empty()),
        stop_code: first
            .and_then(|p| p.stop_code.clone())
            .filter(|s| !s.is_empty()),
        location: first.map(|p| [p.lon, p.lat]),
        time_zone: departures.first().and_then(|d| d.time_zone.clone()),
        line_groups,
    };
    Ok(no_store(Json(response)))
}

/// Query parameters for departure boards.
#[derive(Debug, Default, Deserialize)]
pub struct DeparturesQuery {
    /// Minimum number of departures to fetch (1 to 100, default 24).
    pub limit: Option<u32>,
    /// Time window ahead in seconds (60 to 86400, default 7200).
    pub window: Option<u32>,
}

/// Get upcoming departures for a stop
///
/// Returns upcoming departures and lines grouped by kind of service on the server.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/transit/stops/{id}/departures",
    tag = "transit",
    params(
        ("id" = String, Path, description = "Feed stop ID"),
        ("limit" = Option<u32>, Query, description = "Minimum number of departures (1–100)"),
        ("window" = Option<u32>, Query, description = "Window ahead in seconds (60–86400)"),
    ),
    responses(
        (status = 200, description = "Departure board with grouped lines", body = DeparturesResponse),
        (status = 400, description = "Invalid query parameter", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "No such stop", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "The transit planner didn't answer", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn get_departures(
    State(transit): State<Arc<Transit>>,
    Path(id): Path<String>,
    Query(query): Query<DeparturesQuery>,
) -> Result<Response, ApiProblem> {
    if id.trim().is_empty() {
        return Err(invalid("Stop ID must not be empty."));
    }
    let n = query.limit.unwrap_or(DEPARTURE_COUNT);
    if !(1..=100).contains(&n) {
        return Err(invalid("`limit` must be between 1 and 100."));
    }
    let window = query.window.unwrap_or(DEPARTURE_WINDOW_SECONDS);
    if !(60..=86_400).contains(&window) {
        return Err(invalid("`window` must be between 60 and 86400."));
    }
    let raw = transit.gateway.local().stop_times(&id, n, window).await?;
    let departures = convert::convert_departures(&raw.stop_times);
    let has_real_time = departures.iter().any(|d| d.real_time);
    let time_zone = departures.first().and_then(|d| d.time_zone.clone());
    let line_groups = lines::group_station_lines(&departures);
    Ok(no_store(Json(DeparturesResponse {
        source: transit.source.clone(),
        providers: transit.gateway.local().providers(),
        stop_id: id,
        time_zone,
        has_real_time,
        line_groups,
        departures,
    })))
}

/// Get details for a single transit trip
///
/// Returns the trip's legs, intermediate stops, times and time zones.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/transit/trips/{id}",
    tag = "transit",
    params(("id" = String, Path, description = "Feed trip ID")),
    responses(
        (status = 200, description = "Trip details", body = TransitTripResponse),
        (status = 404, description = "No such trip", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "The transit planner didn't answer", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn get_trip(
    State(transit): State<Arc<Transit>>,
    Path(id): Path<String>,
) -> Result<Response, ApiProblem> {
    if id.trim().is_empty() {
        return Err(invalid("Trip ID must not be empty."));
    }
    let raw = transit.gateway.local().trip(&id).await?;
    let trip = convert::convert_itinerary(&raw);
    Ok(no_store(Json(TransitTripResponse {
        source: transit.source.clone(),
        providers: transit.gateway.local().providers(),
        trip_id: id,
        duration_s: trip.duration_s,
        start_time: trip.start_time,
        end_time: trip.end_time,
        start_time_zone: trip.start_time_zone,
        end_time_zone: trip.end_time_zone,
        legs: trip.legs,
    })))
}

/// Query parameters for service alerts.
#[derive(Debug, Default, Deserialize)]
pub struct AlertsQuery {
    /// Filter alerts affecting a stop ID.
    pub stop_id: Option<String>,
    /// Filter alerts affecting a route ID.
    pub route_id: Option<String>,
    /// Filter alerts affecting a trip ID.
    pub trip_id: Option<String>,
}

/// Get active service alerts
///
/// Returns active service alerts, optionally filtered by stop, route or trip.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/transit/alerts",
    tag = "transit",
    params(
        ("stop_id" = Option<String>, Query, description = "Filter by stop ID"),
        ("route_id" = Option<String>, Query, description = "Filter by route ID"),
        ("trip_id" = Option<String>, Query, description = "Filter by trip ID"),
    ),
    responses(
        (status = 200, description = "Active service alerts", body = TransitAlertsResponse),
        (status = 503, description = "The alerts feed didn't answer", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn get_alerts(
    State(transit): State<Arc<Transit>>,
    Query(query): Query<AlertsQuery>,
) -> Result<Response, ApiProblem> {
    let raw = transit.gateway.local().alerts().await?;
    let now_s = Utc::now().timestamp();
    let response = convert::convert_alerts(
        &raw,
        now_s,
        query.stop_id.as_deref().filter(|s| !s.is_empty()),
        query.route_id.as_deref().filter(|s| !s.is_empty()),
        query.trip_id.as_deref().filter(|s| !s.is_empty()),
        transit.source.clone(),
        transit.gateway.local().providers(),
    );
    Ok(no_store(Json(response)))
}

/// This module's part of the OpenAPI description, merged into the server's.
pub fn openapi() -> utoipa::openapi::OpenApi {
    use utoipa::OpenApi as _;

    #[derive(utoipa::OpenApi)]
    #[openapi(
        paths(plan_trips, get_stop, get_departures, get_trip, get_alerts),
        components(schemas(
            wayline_model::TransitSource,
            wayline_model::TransitMode,
            wayline_model::TransitTiming,
            wayline_model::TripPreference,
            wayline_model::TripRequest,
            wayline_model::TripsResponse,
            wayline_model::Trip,
            wayline_model::TripLeg,
            wayline_model::TripStop,
            wayline_model::TransitLineColors,
            wayline_model::TransitLine,
            wayline_model::TransitLineGroup,
            wayline_model::DeparturePlatform,
            wayline_model::Departure,
            wayline_model::TransitStopResponse,
            wayline_model::DeparturesResponse,
            wayline_model::TransitTripResponse,
            wayline_model::AlertPeriod,
            wayline_model::AlertEntity,
            wayline_model::TransitAlert,
            wayline_model::TransitAlertsResponse,
        )),
        tags((name = "transit", description = "Transit trip planning, stops, departure boards, trip details and alerts")),
    )]
    struct Doc;

    Doc::openapi()
}
