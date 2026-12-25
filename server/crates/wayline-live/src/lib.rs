//! The `live` module: live transit vehicles and service alerts from any number of GTFS-Realtime
//! feeds, as snapshots and over a WebSocket.
//!
//! Layer 2: depends on `wayline-model` and `wayline-kit` only. See `README.md` beside this file.

mod alerts;
pub mod config;
mod feed;
pub mod gtfs;
mod socket;
mod timetable;

use std::{
    collections::HashMap,
    net::IpAddr,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};

use axum::{
    Extension, Json, Router,
    extract::{Query, State, ws::WebSocketUpgrade},
    http::{HeaderValue, header::CACHE_CONTROL},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Deserialize;
use tokio::sync::{Semaphore, watch};
use wayline_kit::{
    AlertSource, ApiProblem, BackgroundTask, BoardSource, Module, Readiness, Shared, Visitor,
};
use wayline_model::{
    AlertsResponse, Departure, Problem, ProblemKind, ServiceAlert, Source, VehiclesInView,
    VehiclesResponse,
};

use crate::feed::Feed;

pub use config::{Config, FeedConfig};

/// The `live` module.
#[derive(Debug)]
pub struct Live {
    source: Source,
    feeds: Vec<Arc<Feed>>,
    vehicle_poll: Duration,
    alert_poll: Duration,
    stale_after: i64,
    max_vehicles: usize,
    /// Goes up with every new vehicle report.
    reports: watch::Sender<u64>,
    /// Departure boards, set once the `transit` module is there.
    boards: OnceLock<Arc<dyn BoardSource>>,
    connections: Arc<Semaphore>,
    /// Open connections by address, in memory only and only while they are open.
    visitors: Mutex<HashMap<IpAddr, usize>>,
    max_per_visitor: usize,
}

impl Module for Live {
    const NAME: &'static str = "live";
    type Config = Config;

    async fn build(config: Config, shared: &Shared) -> anyhow::Result<Self> {
        let reports = watch::Sender::new(0);
        let feeds = config
            .feeds
            .into_iter()
            .map(|(id, feed)| {
                let upstream = shared.redirecting_upstream("gtfs-realtime", &config.http)?;
                Ok(Arc::new(Feed::new(id, feed, upstream, reports.clone())))
            })
            .collect::<anyhow::Result<_>>()?;
        Ok(Self {
            source: shared.source().clone(),
            feeds,
            vehicle_poll: Duration::from_secs(config.vehicle_poll_secs),
            alert_poll: Duration::from_secs(config.alert_poll_secs),
            stale_after: i64::try_from(config.stale_after_secs)?,
            max_vehicles: config.max_vehicles,
            reports,
            boards: OnceLock::new(),
            connections: Arc::new(Semaphore::new(
                config.max_connections.min(Semaphore::MAX_PERMITS),
            )),
            visitors: Mutex::default(),
            max_per_visitor: config.max_connections_per_visitor,
        })
    }

    fn routes(self: &Arc<Self>) -> Router {
        Router::new()
            .route("/live", get(connect))
            .route("/live/vehicles", get(get_vehicles))
            .route("/transit/alerts", get(get_alerts))
            .with_state(Arc::clone(self))
    }

    /// Always ready: an agency's feed being down makes its vehicles stale, not this server.
    async fn ready(&self) -> Readiness {
        Readiness::Ready
    }

    fn tasks(self: &Arc<Self>) -> Vec<BackgroundTask> {
        let mut tasks = Vec::new();
        for feed in &self.feeds {
            if feed.has_vehicles() {
                tasks.push(BackgroundTask {
                    name: "live:vehicles",
                    run: Box::pin(Arc::clone(feed).follow_vehicles(self.vehicle_poll)),
                });
            }
            if feed.has_alerts() {
                tasks.push(BackgroundTask {
                    name: "live:alerts",
                    run: Box::pin(Arc::clone(feed).follow_alerts(self.alert_poll)),
                });
            }
        }
        tasks
    }
}

impl AlertSource for Live {
    fn alerts_for(&self, stop_ids: &[String], departures: &[Departure]) -> Vec<ServiceAlert> {
        self.alerts(|feed, alert| alert.is_for(feed, stop_ids, departures))
    }
}

impl Live {
    /// Says which line, kind of service, destination and trip each vehicle is on, from the
    /// GTFS zips in `folder` named after the feeds. Without them a vehicle has only what its
    /// feed sends.
    pub fn use_timetables(&self, folder: &std::path::Path) {
        for feed in &self.feeds {
            feed.use_timetables(folder);
        }
    }

    /// Lets live connections follow departure boards. Without it they get vehicles only.
    pub fn connect_boards(&self, boards: Arc<dyn BoardSource>) {
        let _ = self.boards.set(boards);
    }

    fn alerts(&self, keep: impl Fn(&Feed, &alerts::FeedAlert) -> bool) -> Vec<ServiceAlert> {
        let now = now();
        self.feeds
            .iter()
            .flat_map(|feed| {
                feed.alerts_at(now)
                    .into_iter()
                    .filter(|alert| keep(feed, alert))
                    .map(|alert| alert.to_model(feed))
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    /// The feeds that may have vehicles in a view.
    fn feeds_in(&self, view: [f64; 4]) -> impl Iterator<Item = &Arc<Feed>> {
        self.feeds.iter().filter(move |feed| feed.touches(view))
    }

    fn vehicles_in(&self, view: [f64; 4]) -> VehiclesInView {
        let now = now();
        let mut feeds = Vec::new();
        let mut vehicles = Vec::new();
        for feed in self.feeds_in(view) {
            let (about, mut found) = feed.vehicles_in(view, now, self.stale_after);
            feeds.push(about);
            vehicles.append(&mut found);
        }
        let more = vehicles.len() > self.max_vehicles;
        vehicles.truncate(self.max_vehicles);
        VehiclesInView {
            feeds,
            vehicles,
            more,
        }
    }
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn no_store(body: impl IntoResponse) -> Response {
    let mut response = body.into_response();
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn invalid(detail: impl Into<String>) -> ApiProblem {
    ApiProblem(Problem::of(ProblemKind::InvalidRequest).with_detail(detail.into()))
}

const BAD_BOX: &str = "A map view must be west, south, east and north in degrees, such as -0.2,51.4,0.0,51.6. West may be greater than east across the 180th meridian.";

/// Query parameters for `/live/vehicles`.
#[derive(Debug, Deserialize)]
struct VehiclesQuery {
    bbox: Option<String>,
}

/// Get the live vehicles in a map view
///
/// Vehicles with a recent position inside the box, and how fresh each feed is. A stale feed is
/// listed without its vehicles. Apps that can hold a connection open should use `GET /live`,
/// which sends each new report as it arrives.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/live/vehicles",
    tag = "live",
    params(("bbox" = String, Query, description = "The view: west,south,east,north in degrees")),
    responses(
        (status = 200, description = "Vehicles in the view", body = VehiclesResponse),
        (status = 400, description = "Invalid view", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn get_vehicles(
    State(live): State<Arc<Live>>,
    Query(query): Query<VehiclesQuery>,
) -> Result<Response, ApiProblem> {
    let numbers: Vec<f64> = query
        .bbox
        .unwrap_or_default()
        .split(',')
        .map(|part| part.trim().parse())
        .collect::<Result<_, _>>()
        .map_err(|_| invalid(BAD_BOX))?;
    let view = <[f64; 4]>::try_from(numbers)
        .ok()
        .filter(|&view| config::valid_box(view))
        .ok_or_else(|| invalid(BAD_BOX))?;
    let mut asking = tokio::task::JoinSet::new();
    for feed in live.feeds_in(view) {
        let feed = Arc::clone(feed);
        asking.spawn(async move { feed.ask().await });
    }
    asking.join_all().await;
    Ok(no_store(Json(VehiclesResponse {
        source: live.source.clone(),
        providers: live.feeds_in(view).map(|feed| feed.provider()).collect(),
        view: live.vehicles_in(view),
    })))
}

/// Get the service alerts in force
///
/// Every alert in force now from this server's alert feeds. Departure boards already carry the
/// alerts about their own stop and lines.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/transit/alerts",
    tag = "live",
    responses((status = 200, description = "Alerts in force", body = AlertsResponse)),
)]
async fn get_alerts(State(live): State<Arc<Live>>) -> Response {
    no_store(Json(AlertsResponse {
        source: live.source.clone(),
        providers: live
            .feeds
            .iter()
            .filter(|feed| feed.has_alerts())
            .map(|feed| feed.provider())
            .collect(),
        alerts: live.alerts(|_, _| true),
    }))
}

/// Follow live vehicles and departures
///
/// Upgrades to a WebSocket. The client sends `LiveRequest` messages and gets `LiveMessage`
/// messages, both as JSON text. The server pings every 30 seconds and closes a connection that
/// has been silent for 75.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/live",
    tag = "live",
    responses(
        (status = 101, description = "The connection is now a WebSocket"),
        (status = 400, description = "Not a WebSocket request", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "Too many live connections from this address", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "The server has no room for another live connection", body = Problem, content_type = "application/problem+json"),
    ),
)]
async fn connect(
    State(live): State<Arc<Live>>,
    visitor: Option<Extension<Visitor>>,
    upgrade: WebSocketUpgrade,
) -> Result<Response, ApiProblem> {
    let address = visitor.map(|Extension(visitor)| visitor.0.into_inner());
    let place = socket::Place::take(&live, address)?;
    Ok(upgrade
        .max_message_size(socket::MAX_MESSAGE_BYTES)
        .max_frame_size(socket::MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| async move {
            socket::serve(socket, &live).await;
            drop(place);
        }))
}

/// This module's part of the OpenAPI description, merged into the server's.
pub fn openapi() -> utoipa::openapi::OpenApi {
    use utoipa::OpenApi as _;

    #[derive(utoipa::OpenApi)]
    #[openapi(
        paths(connect, get_vehicles, get_alerts),
        components(schemas(
            wayline_model::LiveFeed,
            wayline_model::LiveVehicle,
            wayline_model::VehiclesInView,
            wayline_model::VehiclesResponse,
            wayline_model::ActivePeriod,
            wayline_model::AlertScope,
            wayline_model::ServiceAlert,
            wayline_model::AlertsResponse,
            wayline_model::LiveRequest,
            wayline_model::LiveMessage,
        )),
        tags((name = "live", description = "Live transit vehicles, service alerts and the live connection")),
    )]
    struct Doc;

    Doc::openapi()
}
