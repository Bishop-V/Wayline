//! The transit engine trait, typed MOTIS response models, and the HTTP MOTIS adapter.

use std::future::Future;

use axum::http::header::{ACCEPT, HeaderValue, USER_AGENT};
use serde::Deserialize;
use wayline_kit::{ApiProblem, Readiness, Upstream, UpstreamError};
use wayline_model::{Problem, ProblemKind, Provider, TransitMode};

use crate::lines::motis_modes;

/// Typed MOTIS `/api/v6/plan` response.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotisPlanResponse {
    /// Transit itineraries returned by MOTIS.
    #[serde(default)]
    pub itineraries: Vec<MotisItinerary>,
    /// Direct street itineraries (walk/bike/car), if requested.
    #[serde(default)]
    pub direct: Vec<MotisItinerary>,
}

/// One MOTIS itinerary (also returned by `/api/v6/trip`).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotisItinerary {
    /// Duration in seconds.
    #[serde(default)]
    pub duration: f64,
    /// RFC 3339 start timestamp.
    #[serde(default)]
    pub start_time: String,
    /// RFC 3339 end timestamp.
    #[serde(default)]
    pub end_time: String,
    /// Number of transfers between transit legs.
    #[serde(default)]
    pub transfers: u32,
    /// Ordered legs.
    #[serde(default)]
    pub legs: Vec<MotisLeg>,
}

/// One leg in a MOTIS itinerary.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotisLeg {
    /// Mode such as `WALK`, `BUS`, `TRAM`, `RAIL`, `SUBWAY`, `FERRY`.
    #[serde(default)]
    pub mode: String,
    /// Duration in seconds.
    #[serde(default)]
    pub duration: f64,
    /// Distance in metres, when present.
    pub distance: Option<f64>,
    /// RFC 3339 start timestamp.
    #[serde(default)]
    pub start_time: String,
    /// RFC 3339 end timestamp.
    #[serde(default)]
    pub end_time: String,
    /// Origin place/stop.
    #[serde(default)]
    pub from: MotisPlace,
    /// Destination place/stop.
    #[serde(default)]
    pub to: MotisPlace,
    /// GTFS route ID.
    pub route_id: Option<String>,
    /// GTFS `route_type`.
    pub route_type: Option<i32>,
    /// Short route name.
    pub route_short_name: Option<String>,
    /// Long route name.
    pub route_long_name: Option<String>,
    /// Route colour (`RRGGBB` or `#RRGGBB`).
    pub route_color: Option<String>,
    /// Route text colour (`RRGGBB` or `#RRGGBB`).
    pub route_text_color: Option<String>,
    /// Display name (MOTIS 2.2+).
    pub display_name: Option<String>,
    /// Destination headsign.
    pub headsign: Option<String>,
    /// Agency name.
    pub agency_name: Option<String>,
    /// Agency website URL.
    pub agency_url: Option<String>,
    /// Agency fares URL.
    pub agency_fare_url: Option<String>,
    /// Feed trip ID.
    pub trip_id: Option<String>,
    /// Whether live data was used.
    #[serde(default)]
    pub real_time: bool,
    /// Whether the leg is cancelled.
    #[serde(default)]
    pub cancelled: bool,
    /// Intermediate stops along the leg.
    pub intermediate_stops: Option<Vec<MotisPlace>>,
    /// Instructions along a leg on foot.
    pub steps: Option<Vec<MotisStep>>,
    /// Encoded polyline geometry.
    #[serde(default)]
    pub leg_geometry: MotisEncodedLine,
}

/// One instruction on a leg on foot.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotisStep {
    /// Which way, such as `SLIGHTLY_LEFT`.
    #[serde(default)]
    pub relative_direction: String,
    /// The street, empty when it has no name.
    #[serde(default)]
    pub street_name: String,
    /// Metres until the next step.
    #[serde(default)]
    pub distance: f64,
    /// The step's own line.
    #[serde(default)]
    pub polyline: MotisEncodedLine,
}

/// An encoded polyline from MOTIS.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct MotisEncodedLine {
    /// Encoded points string.
    #[serde(default)]
    pub points: String,
    /// Decimal precision (MOTIS usually sends 7).
    #[serde(default = "default_precision")]
    pub precision: u32,
}

fn default_precision() -> u32 {
    7
}

/// One match from MOTIS `/api/v1/geocode`.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct MotisMatch {
    /// `STOP`, `PLACE` or `ADDRESS`.
    #[serde(default, rename = "type")]
    pub kind: String,
    /// The stop ID, for a stop.
    #[serde(default)]
    pub id: String,
    /// The name.
    #[serde(default)]
    pub name: String,
    /// Latitude.
    pub lat: f64,
    /// Longitude.
    pub lon: f64,
    /// The MOTIS modes that call at a stop.
    #[serde(default)]
    pub modes: Vec<String>,
    /// The areas it's in.
    #[serde(default)]
    pub areas: Vec<MotisArea>,
}

/// An area a match is in.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct MotisArea {
    /// Its name.
    #[serde(default)]
    pub name: String,
}

/// A stop or place inside a MOTIS leg or stop-times entry.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotisPlace {
    /// Stop ID.
    pub stop_id: Option<String>,
    /// Stop or place name.
    #[serde(default)]
    pub name: String,
    /// Latitude in degrees.
    #[serde(default)]
    pub lat: f64,
    /// Longitude in degrees.
    #[serde(default)]
    pub lon: f64,
    /// Rider-facing stop code.
    pub stop_code: Option<String>,
    /// Live or assigned track/platform.
    pub track: Option<String>,
    /// Scheduled track/platform.
    pub scheduled_track: Option<String>,
    /// Arrival time (RFC 3339).
    pub arrival: Option<String>,
    /// Scheduled arrival time (RFC 3339).
    pub scheduled_arrival: Option<String>,
    /// Departure time (RFC 3339).
    pub departure: Option<String>,
    /// Scheduled departure time (RFC 3339).
    pub scheduled_departure: Option<String>,
    /// IANA time zone name (accepted from `tz`, `timeZone`, or `zone`).
    #[serde(alias = "tz", alias = "zone")]
    pub time_zone: Option<String>,
    /// Whether this stop call is cancelled.
    #[serde(default)]
    pub cancelled: bool,
}

/// Typed MOTIS `/api/v6/stoptimes` response.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotisStopTimesResponse {
    /// The requested stop, known even when nothing leaves soon.
    pub place: Option<MotisPlace>,
    /// Upcoming departures/arrivals at the requested stop.
    #[serde(default)]
    pub stop_times: Vec<MotisStopTime>,
}

/// One stop-time entry in a MOTIS departure board.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotisStopTime {
    /// Transit mode.
    #[serde(default)]
    pub mode: String,
    /// GTFS route ID.
    pub route_id: Option<String>,
    /// GTFS `route_type`.
    pub route_type: Option<i32>,
    /// Direction ID.
    pub direction_id: Option<String>,
    /// Short line name.
    #[serde(default)]
    pub route_short_name: String,
    /// Long line name.
    pub route_long_name: Option<String>,
    /// Display name when short name is absent.
    pub display_name: Option<String>,
    /// Line background colour.
    pub route_color: Option<String>,
    /// Line text colour.
    pub route_text_color: Option<String>,
    /// Agency name.
    pub agency_name: Option<String>,
    /// Destination headsign.
    #[serde(default)]
    pub headsign: String,
    /// Whether live estimates are included.
    #[serde(default)]
    pub real_time: bool,
    /// Whether this stop call is cancelled.
    #[serde(default)]
    pub cancelled: bool,
    /// Whether the entire trip is cancelled.
    #[serde(default)]
    pub trip_cancelled: bool,
    /// Feed trip ID.
    pub trip_id: Option<String>,
    /// Stop and time information.
    #[serde(default)]
    pub place: MotisPlace,
}

/// Which stops a departure board is for.
#[derive(Debug, Clone, PartialEq)]
pub enum BoardStops {
    /// One stop or station by its feed id, with the platforms and stops MOTIS counts as part of it.
    Id(String),
    /// Every stop within `radius_m` metres of a `[longitude, latitude]` position.
    Near {
        /// The middle of the search.
        point: [f64; 2],
        /// Metres around it.
        radius_m: u32,
    },
}

/// One question about upcoming departures.
#[derive(Debug, Clone, PartialEq)]
pub struct BoardQuery {
    /// The stops to ask about.
    pub stops: BoardStops,
    /// The fewest departures to ask for.
    pub count: u32,
    /// How far ahead to look, in seconds.
    pub window_s: u32,
    /// Only this kind of service, or every kind.
    pub kind: Option<TransitMode>,
}

/// What the `transit` module needs from a transit routing engine.
pub trait TransitEngine: Send + Sync + 'static {
    /// Plans transit trips using sorted query parameters.
    fn plan(
        &self,
        params: &[(String, String)],
    ) -> impl Future<Output = Result<MotisPlanResponse, ApiProblem>> + Send;

    /// Fetches upcoming departures.
    fn stop_times(
        &self,
        query: &BoardQuery,
    ) -> impl Future<Output = Result<MotisStopTimesResponse, ApiProblem>> + Send;

    /// Whether any stop lies within `radius_m` metres of a `[longitude, latitude]` position.
    fn has_stops(
        &self,
        point: [f64; 2],
        radius_m: u32,
    ) -> impl Future<Output = Result<bool, ApiProblem>> + Send;

    /// Fetches details for a single trip ID.
    fn trip(
        &self,
        trip_id: &str,
    ) -> impl Future<Output = Result<MotisItinerary, ApiProblem>> + Send;

    /// Whether the engine is reachable.
    fn ready(&self) -> impl Future<Output = Readiness> + Send;

    /// Providers to credit in responses from this engine.
    fn providers(&self) -> Vec<Provider>;
}

/// A `[longitude, latitude]` position the way MOTIS reads one.
pub(crate) fn lat_lon([lon, lat]: [f64; 2]) -> String {
    format!("{lat:.6},{lon:.6}")
}

/// A [MOTIS](https://github.com/motis-project/motis) HTTP adapter (used for both local MOTIS
/// and Transitous).
#[derive(Debug)]
pub struct Motis {
    upstream: Upstream,
    base_url: String,
    user_agent: Option<HeaderValue>,
    transitous: bool,
}

impl Motis {
    /// Builds a local MOTIS adapter at `base_url`.
    pub fn local(upstream: Upstream, base_url: &str) -> Self {
        Self {
            upstream,
            base_url: base_url.trim_end_matches('/').to_owned(),
            user_agent: None,
            transitous: false,
        }
    }

    /// Stops whose name matches `text`, best first, preferring those near a `[longitude,
    /// latitude]` position.
    pub async fn find_stops(
        &self,
        text: &str,
        near: Option<[f64; 2]>,
        language: Option<&str>,
        limit: u32,
    ) -> Result<Vec<MotisMatch>, ApiProblem> {
        let url = format!("{}/api/v1/geocode", self.base_url);
        let mut query = vec![
            ("text".to_owned(), text.to_owned()),
            ("type".to_owned(), "STOP".to_owned()),
            ("numResults".to_owned(), limit.to_string()),
        ];
        if let Some(near) = near {
            query.push(("place".to_owned(), lat_lon(near)));
        }
        if let Some(language) = language {
            query.push(("language".to_owned(), language.to_owned()));
        }
        self.get_json(&url, &query).await
    }

    /// Builds a Transitous adapter at `base_url` with a contact `User-Agent`.
    pub fn transitous(upstream: Upstream, base_url: &str, user_agent: &str) -> Self {
        Self {
            upstream,
            base_url: base_url.trim_end_matches('/').to_owned(),
            user_agent: HeaderValue::from_str(user_agent).ok(),
            transitous: true,
        }
    }

    async fn get_json<T: serde::de::DeserializeOwned>(
        &self,
        url: &str,
        query: &[(String, String)],
    ) -> Result<T, ApiProblem> {
        let mut req = self
            .upstream
            .get(url)
            .header(ACCEPT, HeaderValue::from_static("application/json"));
        if let Some(ua) = &self.user_agent {
            req = req.header(USER_AGENT, ua.clone());
        }
        if !query.is_empty() {
            req = req.query(query);
        }
        let response = req.send().await?;
        let status = response.status();
        if status.as_u16() == 404 {
            return Err(ApiProblem(
                Problem::of(ProblemKind::NotFound).with_detail("No matching transit item found."),
            ));
        }
        if matches!(status.as_u16(), 400 | 422) {
            return Err(ApiProblem(
                Problem::of(ProblemKind::InvalidRequest)
                    .with_detail("The transit planner could not use these parameters."),
            ));
        }
        if !status.is_success() {
            return Err(ApiProblem::from(UpstreamError::Status(status.as_u16())));
        }
        response
            .json::<T>()
            .map_err(|_| ApiProblem::from(UpstreamError::Decode))
    }
}

impl TransitEngine for Motis {
    async fn plan(&self, params: &[(String, String)]) -> Result<MotisPlanResponse, ApiProblem> {
        let url = format!("{}/api/v6/plan", self.base_url);
        self.get_json(&url, params).await
    }

    async fn stop_times(&self, board: &BoardQuery) -> Result<MotisStopTimesResponse, ApiProblem> {
        let url = format!("{}/api/v6/stoptimes", self.base_url);
        let mut query = match &board.stops {
            BoardStops::Id(id) => vec![
                ("stopId".to_owned(), id.clone()),
                ("radius".to_owned(), "0".to_owned()),
            ],
            BoardStops::Near { point, radius_m } => vec![
                ("center".to_owned(), lat_lon(*point)),
                ("radius".to_owned(), radius_m.to_string()),
            ],
        };
        query.push(("n".to_owned(), board.count.to_string()));
        query.push(("window".to_owned(), board.window_s.to_string()));
        if let Some(kind) = board.kind {
            query.push(("mode".to_owned(), motis_modes(kind).to_owned()));
        }
        self.get_json(&url, &query).await
    }

    async fn has_stops(&self, point: [f64; 2], radius_m: u32) -> Result<bool, ApiProblem> {
        let url = format!("{}/api/v6/map/stops", self.base_url);
        let [lon, lat] = point;
        let north = f64::from(radius_m) / 111_320.0;
        let east = north / lat.to_radians().cos().abs().max(0.01);
        // MOTIS takes the lower right corner as `min` and the upper left one as `max`.
        let query = vec![
            ("min".to_owned(), lat_lon([lon + east, lat - north])),
            ("max".to_owned(), lat_lon([lon - east, lat + north])),
        ];
        let stops: Vec<MotisPlace> = self.get_json(&url, &query).await?;
        Ok(!stops.is_empty())
    }

    async fn trip(&self, trip_id: &str) -> Result<MotisItinerary, ApiProblem> {
        let url = format!("{}/api/v6/trip", self.base_url);
        let query = vec![("tripId".to_owned(), trip_id.to_owned())];
        self.get_json(&url, &query).await
    }

    async fn ready(&self) -> Readiness {
        // Any answer will do: MOTIS says 400 here until each live feed was read once, and older
        // versions have no health check.
        let url = format!("{}/api/v1/health", self.base_url);
        match self.upstream.get(&url).send().await {
            Ok(answer) if !answer.status().is_server_error() => Readiness::Ready,
            _ => Readiness::NotReady("the MOTIS transit server isn't answering".to_owned()),
        }
    }

    fn providers(&self) -> Vec<Provider> {
        let mut providers = Vec::new();
        if self.transitous {
            providers.push(Provider {
                name: "Transitous".to_owned(),
                url: "https://transitous.org/sources/".to_owned(),
                licence: "Various".to_owned(),
            });
        }
        providers.push(Provider {
            name: "MOTIS".to_owned(),
            url: "https://github.com/motis-project/motis".to_owned(),
            licence: "MIT".to_owned(),
        });
        providers.push(Provider {
            name: "OpenStreetMap contributors".to_owned(),
            url: "https://www.openstreetmap.org/copyright".to_owned(),
            licence: "ODbL-1.0".to_owned(),
        });
        providers
    }
}
