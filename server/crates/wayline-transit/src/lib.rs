//! The `transit` module: trip planning (with optional Transitous fallback), stop pages,
//! departure boards with lines grouped by kind of service, and trip details.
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
    extract::{Path, Query, RawQuery, State},
    http::{HeaderValue, header::CACHE_CONTROL},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use futures_util::future::join_all;
use serde::{Deserialize, de::IntoDeserializer};
use wayline_kit::{
    AlertSource, ApiProblem, BoardFuture, BoardSource, Module, Readiness, Shared, Visitor,
};
use wayline_model::{
    Departure, DeparturesResponse, Problem, ProblemKind, Source, TransitMode, TransitSource,
    TransitStopMatch, TransitStopResponse, TransitStopSearchResponse, TransitTiming,
    TransitTripResponse, TripRequest, TripsResponse,
};

use crate::engine::{
    BoardQuery, BoardStops, MotisMatch, MotisPlace, MotisStopTimesResponse, lat_lon,
};

pub use budget::{BudgetRefusal, TransitousBudget};
pub use config::{Config, TransitRoutingMode};
pub use engine::{Motis, TransitEngine};
pub use gateway::{Board, BoardPosition, TransitGateway};

/// How far ahead a departure board looks, in seconds (2 hours).
pub const DEPARTURE_WINDOW_SECONDS: u32 = 2 * 60 * 60;

/// Minimum number of departures requested from MOTIS for a station page.
pub const DEPARTURE_COUNT: u32 = 24;

/// How far around a position a departure board looks when the request doesn't say, in metres.
pub const NEAR_RADIUS_M: u32 = 100;
/// The widest board around a position, in metres.
const MAX_NEAR_RADIUS_M: u32 = 500;
/// The most stops one board may ask for.
const MAX_BOARD_STOPS: usize = 24;

/// The longest stop name asked for, in characters.
const LONGEST_STOP_QUERY: usize = 200;
/// Stops a search returns when it doesn't ask, and the most it may ask for.
const DEFAULT_STOP_LIMIT: u32 = 10;
const MAX_STOP_LIMIT: u32 = 20;

/// Default maximum trips returned by `POST /trips`.
const DEFAULT_TRIP_LIMIT: u32 = 6;
/// Upper bound on trips returned by `POST /trips`.
const MAX_TRIP_LIMIT: u32 = 12;

/// The `transit` module.
pub struct Transit {
    source: Source,
    gateway: TransitGateway<Motis, Motis>,
    alerts: Option<Arc<dyn AlertSource>>,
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
        let local = Motis::local(shared.upstream("motis", &config.http)?, &config.motis_url);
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
            alerts: shared.alerts().cloned(),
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
            .route("/transit/departures", get(get_board))
            .route("/transit/stops", get(search_stops))
            .route("/transit/stops/{id}", get(get_stop))
            .route("/transit/stops/{id}/departures", get(get_departures))
            .route("/transit/trips/{id}", get(get_trip))
            .with_state(Arc::clone(self))
    }

    async fn ready(&self) -> Readiness {
        // Without a local MOTIS, trips still work; stop pages say so when asked.
        if self.gateway.mode() == TransitRoutingMode::Transitous {
            return Readiness::Ready;
        }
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

    if let Some(mode) = request
        .modes
        .iter()
        .find(|mode| !lines::is_requestable_mode(mode))
    {
        return Err(invalid(format!(
            "`modes` has no transit mode named {mode:?}."
        )));
    }

    let modes = if request.modes.is_empty() {
        "TRANSIT".to_owned()
    } else {
        request.modes.join(",")
    };
    let mut params = vec![
        ("fromPlace".to_owned(), lat_lon(request.from)),
        ("toPlace".to_owned(), lat_lon(request.to)),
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

/// Which stops a `/transit/stops` query looks for.
#[derive(Debug, Default, Deserialize)]
struct StopSearchQuery {
    q: Option<String>,
    lat: Option<f64>,
    lon: Option<f64>,
    lang: Option<String>,
    limit: Option<u32>,
}

/// Find transit stops by name
///
/// Stops and stations of the server's own timetables whose names match `q`, best first, with the
/// stop ids departure boards take. With `lat` and `lon`, nearer stops rank higher. It asks the
/// local MOTIS in every mode, so what someone types is never sent to Transitous.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/transit/stops",
    tag = "transit",
    params(
        ("q" = String, Query, description = "The name to look for, 1 to 200 characters"),
        ("lat" = Option<f64>, Query, description = "Latitude to prefer stops near, with `lon`"),
        ("lon" = Option<f64>, Query, description = "Longitude to prefer stops near, with `lat`"),
        ("lang" = Option<String>, Query, description = "Language tag for names, such as `fr`"),
        ("limit" = Option<u32>, Query, description = "Most stops, 1 to 20; 10 when missing"),
    ),
    responses(
        (status = 200, description = "The stops, best first", body = TransitStopSearchResponse),
        (status = 400, description = "A missing query or an invalid parameter", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "The transit planner didn't answer", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn search_stops(
    State(transit): State<Arc<Transit>>,
    Query(query): Query<StopSearchQuery>,
) -> Result<Response, ApiProblem> {
    let text = query.q.as_deref().unwrap_or_default().trim();
    if text.is_empty() || text.chars().count() > LONGEST_STOP_QUERY {
        return Err(invalid(format!(
            "`q` must be 1 to {LONGEST_STOP_QUERY} characters."
        )));
    }
    let near = match (query.lat, query.lon) {
        (None, None) => None,
        (Some(lat), Some(lon)) if valid_point([lon, lat]) => Some([lon, lat]),
        _ => return Err(invalid("`lat` and `lon` must be a position on Earth.")),
    };
    let language = query.lang.as_deref().filter(|lang| !lang.is_empty());
    if language.is_some_and(|lang| {
        lang.len() > 35 || !lang.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    }) {
        return Err(invalid("`lang` must be a language tag, such as `fr`."));
    }
    let limit = query.limit.unwrap_or(DEFAULT_STOP_LIMIT);
    if !(1..=MAX_STOP_LIMIT).contains(&limit) {
        return Err(invalid(format!(
            "`limit` must be between 1 and {MAX_STOP_LIMIT}."
        )));
    }
    let engine = transit.gateway.local();
    let stops = engine
        .find_stops(text, near, language, limit)
        .await?
        .into_iter()
        .filter_map(stop_match)
        .collect();
    Ok(no_store(Json(TransitStopSearchResponse {
        source: transit.source.clone(),
        providers: engine.providers(),
        stops,
    })))
}

/// A MOTIS match as a stop, or nothing when it isn't a stop that can be shown and asked about.
fn stop_match(found: MotisMatch) -> Option<TransitStopMatch> {
    let location = [found.lon, found.lat];
    if found.kind != "STOP"
        || found.id.is_empty()
        || found.name.is_empty()
        || !valid_point(location)
    {
        return None;
    }
    let mut modes: Vec<TransitMode> = found
        .modes
        .iter()
        .map(|mode| lines::service_kind(mode, None))
        .collect();
    modes.sort_unstable();
    modes.dedup();
    Some(TransitStopMatch {
        id: found.id,
        name: found.name,
        location,
        modes,
        areas: found
            .areas
            .into_iter()
            .map(|area| area.name)
            .filter(|name| !name.is_empty())
            .collect(),
    })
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
    let (place, departures) = transit
        .departures(
            vec![BoardStops::Id(id.clone())],
            &DeparturesQuery::default(),
            None,
        )
        .await?;
    Ok(no_store(Json(TransitStopResponse {
        source: transit.source.clone(),
        providers: transit.gateway.local().providers(),
        id,
        name: place
            .as_ref()
            .map(|place| place.name.clone())
            .filter(|name| !name.is_empty()),
        stop_code: place
            .as_ref()
            .and_then(|place| place.stop_code.clone())
            .filter(|code| !code.is_empty()),
        location: place.as_ref().map(|place| [place.lon, place.lat]),
        time_zone: time_zone(place.as_ref(), &departures),
        line_groups: lines::group_station_lines(&departures),
    })))
}

impl Transit {
    /// The upcoming departures from some stops on the local MOTIS, each listed once, soonest
    /// first, with what it knows about the first stop that answered. One stop that fails doesn't
    /// empty the board.
    async fn departures(
        &self,
        stops: Vec<BoardStops>,
        query: &DeparturesQuery,
        kind: Option<TransitMode>,
    ) -> Result<(Option<MotisPlace>, Vec<Departure>), ApiProblem> {
        let queries = query.queries(stops, kind)?;
        let engine = self.gateway.local();
        let answers = join_all(queries.iter().map(|query| engine.stop_times(query))).await;
        let mut boards = Vec::with_capacity(answers.len());
        let mut failure = None;
        for answer in answers {
            match answer {
                Ok(board) => boards.push(board),
                Err(problem) => failure = failure.or(Some(problem)),
            }
        }
        if let (true, Some(problem)) = (boards.is_empty(), failure) {
            return Err(problem);
        }
        Ok(merge(boards))
    }

    fn departures_response(
        &self,
        stop_ids: Vec<String>,
        place: Option<&MotisPlace>,
        departures: Vec<Departure>,
    ) -> DeparturesResponse {
        DeparturesResponse {
            source: self.source.clone(),
            providers: self.gateway.local().providers(),
            answered_by: None,
            no_timetable: false,
            alerts: self
                .alerts
                .as_ref()
                .map(|alerts| alerts.alerts_for(&stop_ids, &departures))
                .unwrap_or_default(),
            stop_ids,
            time_zone: time_zone(place, &departures),
            has_real_time: departures.iter().any(|departure| departure.real_time),
            line_groups: lines::group_station_lines(&departures),
            departures,
        }
    }
}

impl BoardSource for Transit {
    fn board(&self, stop_ids: Vec<String>) -> BoardFuture<'_> {
        Box::pin(async move {
            let request = BoardRequest {
                stop_ids,
                ..BoardRequest::default()
            };
            let (place, departures) = self
                .departures(request.stops()?, &request.size, None)
                .await?;
            Ok(self.departures_response(request.stop_ids, place.as_ref(), departures))
        })
    }
}

/// One list of departures from several stops' answers, with the first stop they describe.
fn merge(boards: Vec<MotisStopTimesResponse>) -> (Option<MotisPlace>, Vec<Departure>) {
    let departures = convert::convert_departures(boards.iter().flat_map(|board| &board.stop_times));
    let place = boards.into_iter().find_map(|board| {
        board
            .place
            .or_else(|| board.stop_times.into_iter().next().map(|time| time.place))
    });
    (place, departures)
}

/// The time zone a board's times are read in.
fn time_zone(place: Option<&MotisPlace>, departures: &[Departure]) -> Option<String> {
    convert::valid_time_zone(place.and_then(|place| place.time_zone.as_deref())).or_else(|| {
        departures
            .iter()
            .find_map(|departure| departure.time_zone.clone())
    })
}

/// Query parameters for departure boards.
#[derive(Debug, Default, Deserialize)]
pub struct DeparturesQuery {
    /// Minimum number of departures to fetch (1 to 100, default 24).
    pub limit: Option<u32>,
    /// Time window ahead in seconds (60 to 86400, default 7200).
    pub window: Option<u32>,
}

impl DeparturesQuery {
    /// What to ask a transit engine about each of `stops`.
    fn queries(
        &self,
        stops: Vec<BoardStops>,
        kind: Option<TransitMode>,
    ) -> Result<Vec<BoardQuery>, ApiProblem> {
        let count = self.limit.unwrap_or(DEPARTURE_COUNT);
        if !(1..=100).contains(&count) {
            return Err(invalid("`limit` must be between 1 and 100."));
        }
        let window_s = self.window.unwrap_or(DEPARTURE_WINDOW_SECONDS);
        if !(60..=86_400).contains(&window_s) {
            return Err(invalid("`window` must be between 60 and 86400."));
        }
        Ok(stops
            .into_iter()
            .map(|stops| BoardQuery {
                stops,
                count,
                window_s,
                kind,
            })
            .collect())
    }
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
    let (place, departures) = transit
        .departures(vec![BoardStops::Id(id.clone())], &query, None)
        .await?;
    Ok(no_store(Json(transit.departures_response(
        vec![id],
        place.as_ref(),
        departures,
    ))))
}

/// Which stops, kind and size of board a `/transit/departures` query asks for.
#[derive(Debug, Default)]
struct BoardRequest {
    stop_ids: Vec<String>,
    lat: Option<f64>,
    lon: Option<f64>,
    radius_m: Option<u32>,
    kind: Option<TransitMode>,
    size: DeparturesQuery,
}

impl BoardRequest {
    /// Reads the query by hand, since `stop` may repeat.
    fn parse(query: &str) -> Result<Self, ApiProblem> {
        fn number<T: std::str::FromStr>(name: &str, value: &str) -> Result<Option<T>, ApiProblem> {
            value
                .parse()
                .map(Some)
                .map_err(|_| invalid(format!("`{name}` must be a number.")))
        }
        let mut request = Self::default();
        for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
            match name.as_ref() {
                "stop" if !value.trim().is_empty() => request.stop_ids.push(value.into_owned()),
                "lat" => request.lat = number("lat", &value)?,
                "lon" => request.lon = number("lon", &value)?,
                "radius" => request.radius_m = number("radius", &value)?,
                "limit" => request.size.limit = number("limit", &value)?,
                "window" => request.size.window = number("window", &value)?,
                "kind" => {
                    let kind: Result<TransitMode, serde::de::value::Error> =
                        TransitMode::deserialize(value.as_ref().into_deserializer());
                    request.kind =
                        Some(kind.map_err(|_| invalid("`kind` isn't a kind of service."))?);
                }
                _ => {}
            }
        }
        Ok(request)
    }

    fn stops(&self) -> Result<Vec<BoardStops>, ApiProblem> {
        if self.stop_ids.len() > MAX_BOARD_STOPS {
            return Err(invalid(format!(
                "A board can cover up to {MAX_BOARD_STOPS} stops."
            )));
        }
        if !self.stop_ids.is_empty() {
            // A position beside the ids says where the stop is, should no id be known.
            self.position()?;
            return Ok(self.stop_ids.iter().cloned().map(BoardStops::Id).collect());
        }
        let Some(position) = self.position()? else {
            return Err(invalid("Give at least one `stop`, or `lat` and `lon`."));
        };
        Ok(vec![BoardStops::Near {
            point: position.point,
            radius_m: position.radius_m,
        }])
    }

    /// Where the board is about, when the request says.
    fn position(&self) -> Result<Option<BoardPosition>, ApiProblem> {
        let (Some(lat), Some(lon)) = (self.lat, self.lon) else {
            return Ok(None);
        };
        if !valid_point([lon, lat]) {
            return Err(invalid("`lat` and `lon` must be a position on Earth."));
        }
        let radius_m = self.radius_m.unwrap_or(NEAR_RADIUS_M);
        if !(1..=MAX_NEAR_RADIUS_M).contains(&radius_m) {
            return Err(invalid(format!(
                "`radius` must be between 1 and {MAX_NEAR_RADIUS_M} metres."
            )));
        }
        Ok(Some(BoardPosition {
            point: [lon, lat],
            radius_m,
        }))
    }
}

/// Get one departure board for a station
///
/// Upcoming departures from every stop named with `stop`, which may repeat, as one board. For a
/// station with no known stop IDs, `lat` and `lon` ask for the stops around a position instead.
///
/// Give `lat` and `lon` beside `stop` too, and a stop the local timetables don't know is looked
/// up by position: on Transitous in `hybrid` and `transitous` modes (`answered_by`). When nobody
/// asked has a timetable for it, the board is empty with `no_timetable` set.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/transit/departures",
    tag = "transit",
    params(
        ("stop" = Option<Vec<String>>, Query, description = "Feed stop IDs, each in its own `stop` parameter"),
        ("lat" = Option<f64>, Query, description = "Latitude to look around when no `stop` is given, with `lon`"),
        ("lon" = Option<f64>, Query, description = "Longitude to look around when no `stop` is given, with `lat`"),
        ("radius" = Option<u32>, Query, description = "Metres around the position (1–500, 100 when not given)"),
        ("kind" = Option<TransitMode>, Query, description = "Only this kind of service"),
        ("limit" = Option<u32>, Query, description = "Minimum number of departures from each stop (1–100)"),
        ("window" = Option<u32>, Query, description = "Window ahead in seconds (60–86400)"),
    ),
    responses(
        (status = 200, description = "Departure board with grouped lines", body = DeparturesResponse),
        (status = 400, description = "Invalid query parameter", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "No such stop", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "Transitous limit reached", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "The transit planner didn't answer", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn get_board(
    State(transit): State<Arc<Transit>>,
    visitor: Option<Extension<Visitor>>,
    RawQuery(query): RawQuery,
) -> Result<Response, ApiProblem> {
    let request = BoardRequest::parse(query.as_deref().unwrap_or_default())?;
    let queries = request.size.queries(request.stops()?, request.kind)?;
    let visitor_ip = visitor
        .map(|Extension(v)| v.0.into_inner())
        .unwrap_or(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST));
    let board = transit
        .gateway
        .board(&queries, request.position()?, visitor_ip)
        .await?;
    let response = match board {
        Board::Local(boards) => {
            let (place, departures) = merge(boards);
            transit.departures_response(request.stop_ids, place.as_ref(), departures)
        }
        Board::Transitous(board) => {
            let (place, departures) = merge(vec![*board]);
            // The local alerts are about local stop and route ids, which mean something else here.
            DeparturesResponse {
                providers: transit.gateway.transitous().providers(),
                answered_by: Some(TransitSource::Transitous),
                alerts: Vec::new(),
                ..transit.departures_response(request.stop_ids, place.as_ref(), departures)
            }
        }
        Board::NoTimetable => DeparturesResponse {
            no_timetable: true,
            ..transit.departures_response(request.stop_ids, None, Vec::new())
        },
    };
    Ok(no_store(Json(response)))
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

/// This module's part of the OpenAPI description, merged into the server's.
pub fn openapi() -> utoipa::openapi::OpenApi {
    use utoipa::OpenApi as _;

    #[derive(utoipa::OpenApi)]
    #[openapi(
        paths(plan_trips, get_board, search_stops, get_stop, get_departures, get_trip),
        components(schemas(
            wayline_model::TransitSource,
            wayline_model::TransitMode,
            wayline_model::TransitTiming,
            wayline_model::TripPreference,
            wayline_model::TripRequest,
            wayline_model::TripsResponse,
            wayline_model::Trip,
            wayline_model::TripLeg,
            wayline_model::TripStep,
            wayline_model::TripStop,
            wayline_model::TransitLineColors,
            wayline_model::TransitLine,
            wayline_model::TransitLineGroup,
            wayline_model::DeparturePlatform,
            wayline_model::Departure,
            wayline_model::TransitStopResponse,
            wayline_model::TransitStopMatch,
            wayline_model::TransitStopSearchResponse,
            wayline_model::DeparturesResponse,
            wayline_model::TransitTripResponse,
        )),
        tags((name = "transit", description = "Transit trip planning, stops, departure boards and trip details")),
    )]
    struct Doc;

    Doc::openapi()
}
