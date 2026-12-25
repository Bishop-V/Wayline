//! The module's HTTP handlers: `/places`, `/places/{id}` with its photos, reviews and refresh, and
//! `/areas/{id}`. The endpoint tests are in
//! `tests/api.rs`.

use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::{HeaderValue, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use wayline_kit::{ApiProblem, Visitor};
use wayline_model::{
    AreaDetails, PlaceDetails, PlacePhotos, PlaceReviews, PlaceSummary, PlacesInArea, Problem,
    ProblemKind, Provider,
};

use crate::{Places, StoredPlace, map};

/// How long a client may keep a place or area: the data changes only with a new build.
const MAX_AGE: u32 = 3_600;

/// How long a client may keep a place whose answer says whether it is open now.
const OPEN_NOW_MAX_AGE: u32 = 60;

/// The module's routes, relative to the API base.
pub(crate) fn router(module: Arc<Places>) -> Router {
    Router::new()
        .route("/places", get(places_in_area))
        .route("/places/{id}", get(place))
        .route("/places/{id}/refresh", post(refresh))
        .route("/places/{id}/photos", get(photos))
        .route("/places/{id}/reviews", get(reviews))
        .route("/areas/{id}", get(area))
        // cargo xtask new-endpoint adds routes above this line.
        .with_state(module)
}

/// This module's paths, merged into the server's API description.
pub(crate) fn openapi() -> utoipa::openapi::OpenApi {
    use utoipa::OpenApi as _;

    #[derive(utoipa::OpenApi)]
    #[openapi(
        paths(
            places_in_area,
            place,
            refresh,
            photos,
            reviews,
            area,
            // cargo xtask new-endpoint adds paths above this line.
        ),
        components(schemas(
            wayline_model::PlaceDetails,
            wayline_model::PlacesInArea,
            wayline_model::PlaceSummary,
            wayline_model::AreaDetails,
            wayline_model::AreaName,
            wayline_model::Contact,
            wayline_model::OpenState,
            wayline_model::OpenStatus,
            wayline_model::PlacePhotos,
            wayline_model::PlacePhoto,
            wayline_model::PlaceReviews,
            wayline_model::PlaceReview,
            wayline_model::RatingSummary,
            wayline_model::StarCount,
            wayline_model::Coverage,
            wayline_model::CoverageType,
            wayline_model::Provider,
        )),
        tags((name = "places", description = "Place and area pages")),
    )]
    struct Doc;

    Doc::openapi()
}

fn openstreetmap() -> Provider {
    Provider {
        name: "OpenStreetMap contributors".to_owned(),
        url: "https://www.openstreetmap.org/copyright".to_owned(),
        licence: "ODbL-1.0".to_owned(),
    }
}

fn cached(max_age: u32, body: impl IntoResponse) -> Response {
    (
        [(
            header::CACHE_CONTROL,
            HeaderValue::from_str(&format!("public, max-age={max_age}"))
                .unwrap_or(HeaderValue::from_static("no-store")),
        )],
        body,
    )
        .into_response()
}

fn not_found(what: &str) -> ApiProblem {
    ApiProblem(
        Problem::of(ProblemKind::NotFound)
            .with_detail(format!("This server's data has no {what} with that id.")),
    )
}

fn failed(error: &anyhow::Error) -> ApiProblem {
    tracing::error!(%error, "the place store failed");
    ApiProblem::from(ProblemKind::Internal)
}

/// The most places `/places` lists at once.
const MOST_PLACES: usize = 500;
/// How many it lists when `limit` is missing.
const DEFAULT_PLACES: usize = 200;
/// The most kinds `/places` filters by at once.
const MOST_KINDS: usize = 50;
/// The widest area `/places` lists, in degrees on each side: about a large city.
const WIDEST_AREA: f64 = 2.0;

/// The query string of `/places`.
#[derive(Debug, Deserialize)]
pub(crate) struct BoxQuery {
    bbox: Option<String>,
    kind: Option<String>,
    limit: Option<String>,
}

fn invalid(detail: impl Into<String>) -> ApiProblem {
    ApiProblem(Problem::of(ProblemKind::InvalidRequest).with_detail(detail.into()))
}

/// The bounds in `bbox`: west, south, east and north, in degrees.
fn bounds(value: Option<&str>) -> Result<[f64; 4], ApiProblem> {
    let message = "`bbox` must be west,south,east,north in degrees, such as -114.1,51.0,-114.0,51.1, at most 2 degrees on each side";
    let numbers: Vec<f64> = value
        .unwrap_or_default()
        .split(',')
        .map(|part| part.trim().parse::<f64>())
        .collect::<Result<_, _>>()
        .map_err(|_| invalid(message))?;
    let [west, south, east, north] = numbers[..] else {
        return Err(invalid(message));
    };
    let fine = [west, south, east, north]
        .iter()
        .all(|value| value.is_finite())
        && (-180.0..=180.0).contains(&west)
        && (-180.0..=180.0).contains(&east)
        && (-90.0..=90.0).contains(&south)
        && (-90.0..=90.0).contains(&north)
        && west <= east
        && south <= north
        && east - west <= WIDEST_AREA
        && north - south <= WIDEST_AREA;
    if fine {
        Ok([west, south, east, north])
    } else {
        Err(invalid(message))
    }
}

/// Places in an area
///
/// The places from this server's map data inside a box, nearest its middle first, with what a
/// map or a list needs to show and filter them: name, kind, position, opening hours, cuisine.
/// Where the place data has none, they come from the map itself, which has no opening hours;
/// `partial` says a box was too wide to read all of from the map.
/// `kind` keeps only places of those kinds. A box holds at most `limit` places; `more` says
/// whether it had others, farther from the middle. Ids open with `GET /places/{id}`.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/places",
    tag = "places",
    params(
        ("bbox" = String, Query, description = "The box: west,south,east,north in degrees, at most 2 degrees on each side"),
        ("kind" = Option<String>, Query, description = "Kinds to keep, separated by commas, such as `cafe,restaurant`; any kind when missing"),
        ("limit" = Option<u32>, Query, description = "Most places, 1 to 500; 200 when missing"),
    ),
    responses(
        (status = 200, description = "The places, nearest the middle of the box first", body = PlacesInArea),
        (status = 400, description = "A missing or invalid `bbox`, `kind` or `limit`", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn places_in_area(
    State(places): State<Arc<Places>>,
    Query(query): Query<BoxQuery>,
) -> Result<Response, ApiProblem> {
    let bounds = bounds(query.bbox.as_deref())?;
    let kinds: Vec<String> = query
        .kind
        .as_deref()
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|kind| !kind.is_empty())
        .map(str::to_owned)
        .collect();
    if kinds.len() > MOST_KINDS || kinds.iter().any(|kind| kind.len() > 64) {
        return Err(invalid(format!(
            "`kind` takes at most {MOST_KINDS} kinds, each at most 64 characters"
        )));
    }
    let limit = match query.limit.as_deref().map(str::trim) {
        None | Some("") => DEFAULT_PLACES,
        Some(text) => text
            .parse::<usize>()
            .ok()
            .filter(|limit| (1..=MOST_PLACES).contains(limit))
            .ok_or_else(|| {
                invalid(format!(
                    "`limit` must be a whole number from 1 to {MOST_PLACES}"
                ))
            })?,
    };
    let (found, more) = places
        .store()
        .places_in(bounds, &kinds, limit)
        .await
        .map_err(|error| failed(&error))?;
    let mut listed: Vec<PlaceSummary> = found
        .into_iter()
        .filter_map(|place| places.refreshes.current_summary(place))
        .map(|place| PlaceSummary {
            id: place.id,
            name: place.name,
            kind: place.kind,
            lat: place.lat,
            lon: place.lon,
            opening_hours: place.opening_hours,
            cuisine: place.cuisine,
            wikidata: place.wikidata,
        })
        .collect();
    let map = places.on_map(bounds, kinds).await.unwrap_or_else(|error| {
        tracing::warn!(%error, "couldn't read the basemap");
        map::FromMap::default()
    });
    let (more, partial) = map::merge(&places.basemaps, &mut listed, map, bounds, limit, more);
    Ok(cached(
        MAX_AGE,
        Json(PlacesInArea {
            source: places.source.clone(),
            places: listed,
            more,
            partial,
            attribution: vec![openstreetmap()],
        }),
    ))
}

/// The query string of `/places/{id}`.
#[derive(Debug, Deserialize)]
pub(crate) struct PlaceQuery {
    at: Option<String>,
}

/// One place
///
/// A place from this server's map data: its names, kind, address, the areas it is in, how to
/// reach it, opening hours and whether it is open, wheelchair access, when it was last checked,
/// and every map tag. Ids are the ones `/search` gives for results found in this server's index.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/places/{id}",
    tag = "places",
    params(
        ("id" = String, Path, description = "The place's id, such as `osm:node:123`"),
        ("at" = Option<String>, Query, description = "A time with an offset, such as `2026-12-18T18:00:00-07:00`, to say whether the place is open then; now when missing"),
    ),
    responses(
        (status = 200, description = "The place", body = PlaceDetails),
        (status = 400, description = "`at` isn't a time with an offset", body = wayline_model::Problem, content_type = "application/problem+json"),
        (status = 404, description = "This server's data has no place with that id", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn place(
    State(places): State<Arc<Places>>,
    Path(id): Path<String>,
    Query(query): Query<PlaceQuery>,
) -> Result<Response, ApiProblem> {
    let at = match query.at.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(text) => Some(
            DateTime::parse_from_rfc3339(text)
                .map(|time| time.with_timezone(&Utc))
                .map_err(|_| {
                    ApiProblem(Problem::of(ProblemKind::InvalidRequest).with_detail(
                        "`at` must be a time with an offset, such as 2026-12-18T18:00:00-07:00.",
                    ))
                })?,
        ),
    };
    let place = places
        .place(&id)
        .await
        .map_err(|error| failed(&error))?
        .ok_or_else(|| not_found("place"))?;
    let bare = place.tags.is_empty();
    let details = details(&places, place, at.unwrap_or_else(Utc::now));
    // An answer about now goes stale as the clock moves; one about a set time doesn't.
    let max_age = if bare || (details.open.is_some() && at.is_none()) {
        OPEN_NOW_MAX_AGE
    } else {
        MAX_AGE
    };
    Ok(cached(max_age, Json(details)))
}

/// A place as the API answers it, saying whether it is open at `at`.
fn details(places: &Places, place: StoredPlace, at: DateTime<Utc>) -> PlaceDetails {
    let open = place.opening_hours.as_deref().and_then(|hours| {
        crate::hours::open_state(hours, place.time_zone.as_deref(), place.lat, place.lon, at)
    });
    PlaceDetails {
        source: places.source.clone(),
        id: place.id,
        name: place.name,
        other_names: place.other_names,
        kind: place.kind,
        lat: place.lat,
        lon: place.lon,
        address: place.address,
        areas: place.areas,
        contact: place.contact,
        opening_hours: place.opening_hours,
        time_zone: place.time_zone,
        open,
        wheelchair: place.wheelchair,
        cuisine: place.cuisine,
        religion: place.religion,
        check_date: place.check_date,
        last_edited: place.last_edited,
        wikidata: place.wikidata,
        tags: place.tags,
        attribution: vec![openstreetmap()],
    }
}

/// Refresh a place after an edit
///
/// Reads one place again from OpenStreetMap and answers with it as it is now, so an edit shows
/// straight away. From then on `/places` and `/places/{id}` give the new details too, until a
/// data build with a later edit replaces them or the server restarts. Search keeps the older
/// name and address until the next data build. Call it once a change is saved: a visitor can
/// refresh 20 places a minute. A place that was deleted, or that lost its name, is not found.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/places/{id}/refresh",
    tag = "places",
    params(
        ("id" = String, Path, description = "The place's id, such as `osm:node:123`"),
    ),
    responses(
        (status = 200, description = "The place as OpenStreetMap has it now", body = PlaceDetails),
        (status = 404, description = "This server's data has no place with that id, or it is no longer on OpenStreetMap", body = wayline_model::Problem, content_type = "application/problem+json"),
        (status = 429, description = "Too many refreshes; `Retry-After` says how many seconds to wait", body = wayline_model::Problem, content_type = "application/problem+json"),
        (status = 503, description = "OpenStreetMap couldn't be reached", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn refresh(
    State(places): State<Arc<Places>>,
    visitor: Option<Extension<Visitor>>,
    Path(id): Path<String>,
) -> Result<Response, ApiProblem> {
    // Only places this server has are worth asking OpenStreetMap about.
    if places.basemaps.listed(&id).is_none()
        && places
            .store()
            .place(&id)
            .await
            .map_err(|error| failed(&error))?
            .is_none()
    {
        return Err(not_found("place"));
    }
    if let Some(seconds) = visitor.and_then(|Extension(visitor)| places.refreshes.wait(&visitor)) {
        let mut response = ApiProblem::from(ProblemKind::RateLimited).into_response();
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from(seconds));
        return Ok(response);
    }
    places.refreshes.refresh(&id).await?;
    let place = places
        .place(&id)
        .await
        .map_err(|error| failed(&error))?
        .ok_or_else(|| not_found("place"))?;
    Ok((
        [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        Json(details(&places, place, Utc::now())),
    )
        .into_response())
}

/// How long a client may keep a place's photo list.
const PHOTOS_MAX_AGE: u32 = 3_600;

/// A place's photos
///
/// Freely licensed photos of a place from Wikimedia Commons, found through its Wikidata item
/// (its main image, its Commons category and files that depict it) and its own
/// `wikimedia_commons` tag: the main image first, at most 24. Each photo carries the credit and
/// licence to show beside it. The images themselves load from Wikimedia's image host. A place
/// with nothing to find photos by gets an empty list.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/places/{id}/photos",
    tag = "places",
    params(
        ("id" = String, Path, description = "The place's id, such as `osm:node:123`"),
    ),
    responses(
        (status = 200, description = "The place's photos", body = PlacePhotos),
        (status = 404, description = "This server's data has no place with that id", body = wayline_model::Problem, content_type = "application/problem+json"),
        (status = 503, description = "Wikimedia couldn't be reached", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn photos(
    State(places): State<Arc<Places>>,
    Path(id): Path<String>,
) -> Result<Response, ApiProblem> {
    let place = places
        .place(&id)
        .await
        .map_err(|error| failed(&error))?
        .ok_or_else(|| not_found("place"))?;
    let links = crate::photos::Links::of(
        place.wikidata.as_deref(),
        place.tags.get("wikimedia_commons").map(String::as_str),
    )
    .for_kind(&place.kind);
    let photos = places.photos.of(&place.id, &links).await?;
    Ok(cached(
        PHOTOS_MAX_AGE,
        Json(PlacePhotos {
            source: places.source.clone(),
            id: place.id,
            photos: photos.as_ref().clone(),
            attribution: vec![Provider {
                name: "Wikimedia Commons".to_owned(),
                url: "https://commons.wikimedia.org".to_owned(),
                licence: "each photo's own".to_owned(),
            }],
        }),
    ))
}

/// How long a client may keep a place's reviews: a new review shows up within this.
const REVIEWS_MAX_AGE: u32 = 900;

/// A place's reviews
///
/// Reviews of a place from [Mangrove](https://mangrove.reviews/), the open review service,
/// newest first, with its ratings summed up as stars. Mangrove reviews points on the map, so
/// the reviews kept are those that name the place's OpenStreetMap object, or that have its name
/// within 50 metres of it. Only reviews under CC BY 4.0, CC BY-SA 4.0 or CC BY-SA 3.0 are
/// kept, and generated ones are left out. `write_url` opens Mangrove's page to write one.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/places/{id}/reviews",
    tag = "places",
    params(
        ("id" = String, Path, description = "The place's id, such as `osm:node:123`"),
    ),
    responses(
        (status = 200, description = "The place's reviews", body = PlaceReviews),
        (status = 404, description = "This server's data has no place with that id", body = wayline_model::Problem, content_type = "application/problem+json"),
        (status = 503, description = "Mangrove couldn't be reached", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn reviews(
    State(places): State<Arc<Places>>,
    Path(id): Path<String>,
) -> Result<Response, ApiProblem> {
    let place = places
        .place(&id)
        .await
        .map_err(|error| failed(&error))?
        .ok_or_else(|| not_found("place"))?;
    let subject = crate::reviews::Subject {
        id: &place.id,
        name: &place.name,
        lat: place.lat,
        lon: place.lon,
    };
    let reviews = places.reviews.of(&subject).await?;
    Ok(cached(
        REVIEWS_MAX_AGE,
        Json(PlaceReviews {
            source: places.source.clone(),
            id: place.id.clone(),
            summary: crate::reviews::summary(&reviews),
            reviews: reviews.as_ref().clone(),
            write_url: crate::reviews::write_url(&subject),
            attribution: vec![Provider {
                name: "Mangrove".to_owned(),
                url: "https://mangrove.reviews".to_owned(),
                licence: "each review's own".to_owned(),
            }],
        }),
    ))
}

/// The query string of `/areas/{id}`.
#[derive(Debug, Deserialize)]
pub(crate) struct AreaQuery {
    outline: Option<String>,
}

/// One area
///
/// A country, region, city or neighbourhood from this server's map data, with the larger areas
/// it is in and its outline. Outlines of large areas can be big, so ask with `outline=false`
/// when only the name and position are needed.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/areas/{id}",
    tag = "places",
    params(
        ("id" = String, Path, description = "The area's id, such as `osm:relation:62422`"),
        ("outline" = Option<bool>, Query, description = "Whether to include the outline; `true` when missing"),
    ),
    responses(
        (status = 200, description = "The area", body = AreaDetails),
        (status = 400, description = "`outline` is neither `true` nor `false`", body = wayline_model::Problem, content_type = "application/problem+json"),
        (status = 404, description = "This server's data has no area with that id", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn area(
    State(places): State<Arc<Places>>,
    Path(id): Path<String>,
    Query(query): Query<AreaQuery>,
) -> Result<Response, ApiProblem> {
    let outline = match query.outline.as_deref().map(str::trim) {
        None | Some("" | "true") => true,
        Some("false") => false,
        Some(_) => {
            return Err(ApiProblem(
                Problem::of(ProblemKind::InvalidRequest)
                    .with_detail("`outline` must be `true` or `false`."),
            ));
        }
    };
    let area = places
        .store()
        .area(&id, outline)
        .await
        .map_err(|error| failed(&error))?
        .ok_or_else(|| not_found("area"))?;
    Ok(cached(
        MAX_AGE,
        Json(AreaDetails {
            source: places.source.clone(),
            id: area.id,
            name: area.name,
            other_names: area.other_names,
            level: area.level,
            lat: area.lat,
            lon: area.lon,
            wikidata: area.wikidata,
            parents: area.parents,
            outline: area.outline,
            attribution: vec![openstreetmap()],
        }),
    ))
}
