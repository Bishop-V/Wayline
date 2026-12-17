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
use serde::Deserialize;
use wayline_kit::ApiProblem;
use wayline_model::{AreaDetails, PlaceDetails, Problem, ProblemKind, Provider};

use crate::Places;

/// How long a client may keep a place or area: the data changes only with a new build.
const MAX_AGE: u32 = 3_600;

/// The module's routes, relative to the API base.
pub(crate) fn router(module: Arc<Places>) -> Router {
    Router::new()
        .route("/places/{id}", get(place))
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
            area,
            // cargo xtask new-endpoint adds paths above this line.
        ),
        components(schemas(
            wayline_model::PlaceDetails,
            wayline_model::AreaDetails,
            wayline_model::AreaName,
            wayline_model::Contact,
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

fn cached(body: impl IntoResponse) -> Response {
    (
        [(
            header::CACHE_CONTROL,
            HeaderValue::from_str(&format!("public, max-age={MAX_AGE}"))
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

/// One place
///
/// A place from this server's map data: its names, kind, address, the areas it is in, how to
/// reach it, opening hours, wheelchair access, when it was last checked, and every map tag. Ids
/// are the ones `/search` gives for results found in this server's index.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/places/{id}",
    tag = "places",
    params(("id" = String, Path, description = "The place's id, such as `osm:node:123`")),
    responses(
        (status = 200, description = "The place", body = PlaceDetails),
        (status = 404, description = "This server's data has no place with that id", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn place(
    State(places): State<Arc<Places>>,
    Path(id): Path<String>,
) -> Result<Response, ApiProblem> {
    let place = places
        .store
        .place(&id)
        .await
        .map_err(|error| failed(&error))?
        .ok_or_else(|| not_found("place"))?;
    Ok(cached(Json(PlaceDetails {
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
        wheelchair: place.wheelchair,
        cuisine: place.cuisine,
        religion: place.religion,
        check_date: place.check_date,
        last_edited: place.last_edited,
        wikidata: place.wikidata,
        tags: place.tags,
        attribution: vec![openstreetmap()],
    })))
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
        .store
        .area(&id, outline)
        .await
        .map_err(|error| failed(&error))?
        .ok_or_else(|| not_found("area"))?;
    Ok(cached(Json(AreaDetails {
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
    })))
}
