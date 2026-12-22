//! `GET /weather`: the next hour's forecast near a place, from MET Norway's Locationforecast.

use std::{sync::Arc, time::Duration, time::SystemTime};

use axum::{
    Json,
    extract::{Query, State},
    http::{
        HeaderValue,
        header::{ACCEPT, CACHE_CONTROL, EXPIRES},
    },
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use wayline_kit::{ApiProblem, Cache, FAILURE_MEMORY, Upstream, UpstreamError};
use wayline_model::{Provider, Weather};

use crate::{
    Context,
    grid::{Cell, coordinate},
};

/// How long a forecast is kept when the provider doesn't say: an hour.
const DEFAULT_FRESH: Duration = Duration::from_secs(60 * 60);
/// Forecasts are kept at least a minute and at most six hours, whatever the provider says.
const MIN_FRESH: Duration = Duration::from_secs(60);
const MAX_FRESH: Duration = Duration::from_secs(6 * 60 * 60);

pub(crate) fn provider() -> Provider {
    Provider {
        name: "MET Norway".to_owned(),
        url: "https://www.met.no/en".to_owned(),
        licence: "CC-BY-4.0".to_owned(),
    }
}

pub(crate) struct Forecasts {
    upstream: Upstream,
    url: String,
    cache: Cache<Cell, Arc<Forecast>, ApiProblem>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Forecast {
    time: String,
    temperature_c: f64,
    symbol: Option<String>,
}

impl Forecasts {
    pub(crate) fn new(upstream: Upstream, url: String, cache_entries: usize) -> Self {
        Self {
            upstream,
            url,
            cache: Cache::new(cache_entries).remember_failures(FAILURE_MEMORY),
        }
    }

    /// The forecast for a grid point, from the cache or the provider, with how long it stays
    /// fresh.
    async fn get(&self, cell: Cell) -> Result<(Arc<Forecast>, Duration), ApiProblem> {
        // Visitors near the same point at once share one call.
        self.cache.get_or_fetch(cell, || self.fetch(cell)).await
    }

    /// Asks the provider for a grid point's forecast, with how long it stays fresh.
    async fn fetch(&self, cell: Cell) -> Result<(Arc<Forecast>, Duration), ApiProblem> {
        let response = self
            .upstream
            .get(&self.url)
            .query(&[("lat", cell.lat_text()), ("lon", cell.lon_text())])
            .header(ACCEPT, HeaderValue::from_static("application/json"))
            .send()
            .await?
            .ok()?;
        let fresh = response
            .headers()
            .get(EXPIRES)
            .and_then(|value| value.to_str().ok())
            .and_then(|text| httpdate::parse_http_date(text).ok())
            .and_then(|expires| expires.duration_since(SystemTime::now()).ok())
            .unwrap_or(DEFAULT_FRESH)
            .clamp(MIN_FRESH, MAX_FRESH);
        let forecast = Arc::new(parse(&response.json::<Locationforecast>()?)?);
        Ok((forecast, fresh))
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct WeatherQuery {
    lat: Option<String>,
    lon: Option<String>,
}

/// The weather near a place
///
/// The next hour's forecast for the grid point nearest the position, rounded to 0.05 degrees
/// (about 5 km) before the provider is asked. Answers are cached until the provider says the
/// forecast changes, so they carry a `Cache-Control` max-age.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/weather",
    tag = "context",
    params(
        ("lat" = f64, Query, description = "Latitude in degrees, -90 to 90"),
        ("lon" = f64, Query, description = "Longitude in degrees, -180 to 180"),
    ),
    responses(
        (status = 200, description = "The forecast", body = Weather),
        (status = 400, description = "A missing or invalid position", body = wayline_model::Problem, content_type = "application/problem+json"),
        (status = 503, description = "The forecast provider couldn't be reached", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn weather(
    State(context): State<Arc<Context>>,
    Query(query): Query<WeatherQuery>,
) -> Result<Response, ApiProblem> {
    let lat = coordinate("lat", query.lat.as_deref(), 90.0)?;
    let lon = coordinate("lon", query.lon.as_deref(), 180.0)?;
    let cell = Cell::of(lat, lon);
    let (forecast, fresh) = context.forecasts.get(cell).await?;
    let answer = Weather {
        source: context.source.clone(),
        provider: provider(),
        lat: cell.lat(),
        lon: cell.lon(),
        time: forecast.time.clone(),
        temperature_c: forecast.temperature_c,
        symbol: forecast.symbol.clone(),
    };
    Ok((
        [(
            CACHE_CONTROL,
            format!("public, max-age={}", fresh.as_secs()),
        )],
        Json(answer),
    )
        .into_response())
}

/// The parts of a Locationforecast answer Wayline reads.
#[derive(Debug, Deserialize)]
struct Locationforecast {
    properties: Properties,
}

#[derive(Debug, Deserialize)]
struct Properties {
    timeseries: Vec<Step>,
}

#[derive(Debug, Deserialize)]
struct Step {
    time: String,
    data: StepData,
}

#[derive(Debug, Deserialize)]
struct StepData {
    instant: Instant,
    next_1_hours: Option<Period>,
    next_6_hours: Option<Period>,
}

#[derive(Debug, Deserialize)]
struct Instant {
    details: InstantDetails,
}

#[derive(Debug, Deserialize)]
struct InstantDetails {
    air_temperature: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct Period {
    summary: Option<Summary>,
}

#[derive(Debug, Deserialize)]
struct Summary {
    symbol_code: Option<String>,
}

fn parse(answer: &Locationforecast) -> Result<Forecast, UpstreamError> {
    let step = answer
        .properties
        .timeseries
        .first()
        .ok_or(UpstreamError::Decode)?;
    let temperature_c = step
        .data
        .instant
        .details
        .air_temperature
        .filter(|value| value.is_finite())
        .ok_or(UpstreamError::Decode)?;
    let symbol = [&step.data.next_1_hours, &step.data.next_6_hours]
        .into_iter()
        .flatten()
        .find_map(|period| period.summary.as_ref()?.symbol_code.clone());
    Ok(Forecast {
        time: step.time.clone(),
        temperature_c,
        symbol,
    })
}
