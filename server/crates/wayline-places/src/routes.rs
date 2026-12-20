//! The module's HTTP handlers: `/places/{id}` and `/areas/{id}`. The endpoint tests are in
//! `tests/api.rs`.

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderValue, header},
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use wayline_kit::ApiProblem;
use wayline_model::{
    AreaDetails, PlaceDetails, PlacePhotos, PlaceReviews, Problem, ProblemKind, Provider,
};

use crate::Places;

/// How long a client may keep a place or area: the data changes only with a new build.
const MAX_AGE: u32 = 3_600;

/// How long a client may keep a place whose answer says whether it is open now.
const OPEN_NOW_MAX_AGE: u32 = 60;

/// The module's routes, relative to the API base.
pub(crate) fn router(module: Arc<Places>) -> Router {
    Router::new()
        .route("/places/{id}", get(place))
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
            place,
            photos,
            reviews,
            area,
            // cargo xtask new-endpoint adds paths above this line.
        ),
        components(schemas(
            wayline_model::PlaceDetails,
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
        .store()
        .place(&id)
        .await
        .map_err(|error| failed(&error))?
        .ok_or_else(|| not_found("place"))?;
    let open = place.opening_hours.as_deref().and_then(|hours| {
        crate::hours::open_state(
            hours,
            place.time_zone.as_deref(),
            place.lat,
            place.lon,
            at.unwrap_or_else(Utc::now),
        )
    });
    // An answer about now goes stale as the clock moves; one about a set time doesn't.
    let max_age = if open.is_some() && at.is_none() {
        OPEN_NOW_MAX_AGE
    } else {
        MAX_AGE
    };
    Ok(cached(
        max_age,
        Json(PlaceDetails {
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
        }),
    ))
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
        .store()
        .place(&id)
        .await
        .map_err(|error| failed(&error))?
        .ok_or_else(|| not_found("place"))?;
    let links = crate::photos::Links::of(
        place.wikidata.as_deref(),
        place.tags.get("wikimedia_commons").map(String::as_str),
    );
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
        .store()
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
