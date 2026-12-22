//! `GET /air-quality`: the current air quality index at a set of positions, from Open-Meteo's
//! Air Quality API.

use std::{collections::HashMap, sync::Arc, time::Duration};

use axum::{
    Json,
    extract::{Query, State},
    http::{
        HeaderValue,
        header::{ACCEPT, CACHE_CONTROL},
    },
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use wayline_kit::{ApiProblem, Cache, Flights, Upstream, UpstreamError};
use wayline_model::{AirQuality, AirReading, Problem, ProblemKind, Provider};

use crate::{
    Context,
    grid::{Cell, coordinate},
};

/// The most positions one request may ask for.
pub const MAX_POSITIONS: usize = 64;
/// Readings change hourly; a quarter of an hour keeps answers close to the provider's.
const FRESH: Duration = Duration::from_secs(15 * 60);

pub(crate) fn provider() -> Provider {
    Provider {
        name: "Open-Meteo".to_owned(),
        url: "https://open-meteo.com/".to_owned(),
        licence: "CC-BY-4.0".to_owned(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Reading {
    european_aqi: Option<u32>,
    us_aqi: Option<u32>,
}

pub(crate) struct Readings {
    upstream: Upstream,
    url: String,
    cache: Cache<Cell, Reading>,
    /// The sets of cells being asked for, so visitors asking for the same ones at once share
    /// one call.
    asking: Flights<Vec<Cell>>,
}

impl Readings {
    pub(crate) fn new(upstream: Upstream, url: String, cache_entries: usize) -> Self {
        Self {
            upstream,
            url,
            cache: Cache::new(cache_entries),
            asking: Flights::default(),
        }
    }

    /// A reading for each cell, asking the provider once for every cell not in the cache.
    async fn get(&self, cells: &[Cell]) -> Result<HashMap<Cell, Reading>, ApiProblem> {
        let mut found = HashMap::new();
        let mut missing = Vec::new();
        for &cell in cells {
            if found.contains_key(&cell) || missing.contains(&cell) {
                continue;
            }
            match self.cache.get(&cell) {
                Some((reading, _)) => {
                    found.insert(cell, reading);
                }
                None => missing.push(cell),
            }
        }
        if missing.is_empty() {
            return Ok(found);
        }
        let mut set = missing.clone();
        set.sort_unstable();
        let _asking = self.asking.hold(set).await;
        // Whoever asked for the same cells first may have filled them in.
        missing.retain(|cell| match self.cache.get(cell) {
            Some((reading, _)) => {
                found.insert(*cell, reading);
                false
            }
            None => true,
        });
        if missing.is_empty() {
            return Ok(found);
        }
        let join = |text: fn(Cell) -> String| {
            missing
                .iter()
                .map(|&cell| text(cell))
                .collect::<Vec<_>>()
                .join(",")
        };
        let response = self
            .upstream
            .get(&self.url)
            .query(&[
                ("latitude", join(Cell::lat_text)),
                ("longitude", join(Cell::lon_text)),
                ("current", "european_aqi,us_aqi".to_owned()),
            ])
            .header(ACCEPT, HeaderValue::from_static("application/json"))
            .send()
            .await?
            .ok()?;
        // One position gives one object; several give a list in the order asked.
        let places = match response.json::<OneOrMany>()? {
            OneOrMany::One(place) => vec![place],
            OneOrMany::Many(places) => places,
        };
        if places.len() != missing.len() {
            return Err(UpstreamError::Decode.into());
        }
        for (cell, place) in missing.into_iter().zip(places) {
            let current = place.current.unwrap_or_default();
            let reading = Reading {
                european_aqi: index(current.european_aqi),
                us_aqi: index(current.us_aqi),
            };
            self.cache.insert(cell, reading, FRESH);
            found.insert(cell, reading);
        }
        Ok(found)
    }
}

/// A rounded index, or none for a missing or nonsensical value.
fn index(value: Option<f64>) -> Option<u32> {
    let value = value.filter(|value| value.is_finite() && *value >= 0.0 && *value < 100_000.0)?;
    // In range by the check above.
    #[allow(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "checked to be from 0 to 100 000"
    )]
    Some(value.round() as u32)
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum OneOrMany {
    Many(Vec<Place>),
    One(Place),
}

#[derive(Debug, Deserialize)]
struct Place {
    current: Option<Current>,
}

#[derive(Debug, Default, Deserialize)]
struct Current {
    european_aqi: Option<f64>,
    us_aqi: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct AirQualityQuery {
    lat: Option<String>,
    lon: Option<String>,
}

/// Air quality at a set of positions
///
/// The current European and United States air quality indexes at each position, such as a
/// grid over the map view. Positions are rounded to 0.05 degrees (about 5 km) before the
/// provider is asked, and readings are cached for 15 minutes.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/air-quality",
    tag = "context",
    params(
        ("lat" = String, Query, description = "Latitudes in degrees, separated by commas", example = "-33.87,52.52"),
        ("lon" = String, Query, description = "Longitudes in degrees, separated by commas, as many as latitudes (at most 64)", example = "151.21,13.40"),
    ),
    responses(
        (status = 200, description = "A reading for each position, in the order asked", body = AirQuality),
        (status = 400, description = "Missing or invalid positions, or more than 64", body = wayline_model::Problem, content_type = "application/problem+json"),
        (status = 503, description = "The provider couldn't be reached", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn air_quality(
    State(context): State<Arc<Context>>,
    Query(query): Query<AirQualityQuery>,
) -> Result<Response, ApiProblem> {
    let cells = positions(query.lat.as_deref(), query.lon.as_deref())?;
    let readings = context.readings.get(&cells).await?;
    let readings = cells
        .iter()
        .map(|cell| {
            let reading = readings.get(cell).copied().unwrap_or(Reading {
                european_aqi: None,
                us_aqi: None,
            });
            AirReading {
                lat: cell.lat(),
                lon: cell.lon(),
                european_aqi: reading.european_aqi,
                us_aqi: reading.us_aqi,
            }
        })
        .collect();
    let answer = AirQuality {
        source: context.source.clone(),
        provider: provider(),
        readings,
    };
    Ok((
        [(
            CACHE_CONTROL,
            format!("public, max-age={}", FRESH.as_secs()),
        )],
        Json(answer),
    )
        .into_response())
}

fn positions(lat: Option<&str>, lon: Option<&str>) -> Result<Vec<Cell>, ApiProblem> {
    let invalid =
        |detail: &str| ApiProblem(Problem::of(ProblemKind::InvalidRequest).with_detail(detail));
    let (Some(lat), Some(lon)) = (lat, lon) else {
        return Err(invalid(
            "`lat` and `lon` are needed: numbers separated by commas",
        ));
    };
    let lats: Vec<&str> = lat.split(',').collect();
    let lons: Vec<&str> = lon.split(',').collect();
    if lats.len() != lons.len() {
        return Err(invalid(
            "`lat` and `lon` must list as many numbers as each other",
        ));
    }
    if lats.len() > MAX_POSITIONS {
        return Err(invalid("at most 64 positions may be asked for at once"));
    }
    lats.into_iter()
        .zip(lons)
        .map(|(lat, lon)| {
            Ok(Cell::of(
                coordinate("lat", Some(lat), 90.0)?,
                coordinate("lon", Some(lon), 180.0)?,
            ))
        })
        .collect()
}
