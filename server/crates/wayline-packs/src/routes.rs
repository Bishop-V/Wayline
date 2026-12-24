//! The module's HTTP handlers. The endpoint tests are in `tests/api.rs`.

use std::sync::Arc;

use axum::{
    Json, Router,
    body::Body,
    extract::{Path, Request, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use tower::ServiceExt as _;
use tower_http::services::ServeFile;
use wayline_kit::ApiProblem;
use wayline_model::{
    CoverageArea, CoverageAreas, FeatureCollectionType, FeatureType, PackManifest, Problem,
    ProblemKind,
};

use crate::Packs;

/// The content type of a pack's map tiles.
pub const MAP_TYPE: &str = "application/vnd.pmtiles";
/// The content type of a pack's compressed files.
pub const GZIP_TYPE: &str = "application/gzip";

/// A list may be kept, but is asked for again each time, so an update shows at once.
const LIST: &str = "no-cache";
/// A file's name changes whenever its contents do, so it can be kept for a year.
const FILE: &str = "public, max-age=31536000, immutable";

/// The module's routes, relative to the API base.
pub(crate) fn router(module: Arc<Packs>) -> Router {
    Router::new()
        .route("/coverage", get(coverage))
        .route("/packs", get(packs))
        .route("/packs/{id}/manifest", get(manifest))
        .route("/packs/files/{file}", get(file))
        // cargo xtask new-endpoint adds routes above this line.
        .with_state(module)
}

/// This module's paths, merged into the server's API description.
pub(crate) fn openapi() -> utoipa::openapi::OpenApi {
    use utoipa::OpenApi as _;

    #[derive(utoipa::OpenApi)]
    #[openapi(
        paths(
            coverage,
            packs,
            manifest,
            file,
            // cargo xtask new-endpoint adds paths above this line.
        ),
        components(schemas(
            wayline_model::CoverageAreas,
            wayline_model::CoverageArea,
            wayline_model::FeatureCollectionType,
            wayline_model::FeatureType,
            wayline_model::Packs,
            wayline_model::PackSummary,
            wayline_model::PackManifest,
            wayline_model::PackPart,
            wayline_model::PackPartKind,
            wayline_model::Coverage,
            wayline_model::CoverageType,
            wayline_model::Provider,
        )),
        tags((name = "packs", description = "Areas to keep on a device")),
    )]
    struct Doc;

    Doc::openapi()
}

fn list(body: impl IntoResponse) -> Response {
    (
        [(header::CACHE_CONTROL, HeaderValue::from_static(LIST))],
        body,
    )
        .into_response()
}

fn not_found(detail: &str) -> ApiProblem {
    ApiProblem(Problem::of(ProblemKind::NotFound).with_detail(detail))
}

/// The areas this server has packs for, and what each one offers.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/coverage",
    tag = "packs",
    responses(
        (status = 200, description = "The areas, as GeoJSON", body = CoverageAreas),
        (status = 429, description = "Too many requests", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn coverage(State(module): State<Arc<Packs>>) -> Response {
    let release = module.current();
    list(Json(CoverageAreas {
        kind: FeatureCollectionType::FeatureCollection,
        features: release
            .catalog
            .packs
            .iter()
            .map(|pack| CoverageArea {
                kind: FeatureType::Feature,
                geometry: pack.coverage.clone(),
                properties: pack.pack.clone(),
            })
            .collect(),
    }))
}

/// The areas people can keep on their device.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/packs",
    tag = "packs",
    responses(
        (status = 200, description = "The packs, with their sizes and versions", body = wayline_model::Packs),
        (status = 429, description = "Too many requests", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn packs(State(module): State<Arc<Packs>>) -> Response {
    let release = module.current();
    list(Json(wayline_model::Packs {
        format: release.catalog.format,
        packs: release
            .catalog
            .packs
            .iter()
            .map(|pack| pack.pack.clone())
            .collect(),
    }))
}

/// One pack's files, with what is needed to check and credit them.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/packs/{id}/manifest",
    tag = "packs",
    params(("id" = String, Path, description = "The pack's id, from the list")),
    responses(
        (status = 200, description = "The pack's files", body = PackManifest),
        (status = 404, description = "There is no such pack", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "Too many requests", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn manifest(
    State(module): State<Arc<Packs>>,
    Path(id): Path<String>,
) -> Result<Response, ApiProblem> {
    let release = module.current();
    let pack = release
        .catalog
        .packs
        .iter()
        .find(|pack| pack.pack.id == id)
        .ok_or_else(|| not_found("This server has no pack with that id."))?;
    Ok(list(Json(pack.clone())))
}

/// One file of a pack, whole or in ranges. A stopped download can go on from where it was.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/packs/files/{file}",
    tag = "packs",
    params(("file" = String, Path, description = "The file's name, from a pack's manifest")),
    responses(
        (status = 200, description = "The file", content_type = "application/octet-stream"),
        (status = 206, description = "The range asked for", content_type = "application/octet-stream"),
        (status = 404, description = "There is no such file, or it is from an older version", body = Problem, content_type = "application/problem+json"),
        (status = 416, description = "The range is outside the file", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "Too many requests", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn file(
    State(module): State<Arc<Packs>>,
    Path(name): Path<String>,
    request: Request,
) -> Result<Response, ApiProblem> {
    let gone = || not_found("There is no such file. Ask for the pack's manifest again.");
    // Only names the packs list are looked for, so no other file can be asked for.
    let path = module.file(&name).ok_or_else(gone)?;
    let mut response = match ServeFile::new(path).oneshot(request).await {
        Ok(response) => response.map(Body::new),
        Err(never) => match never {},
    };
    if response.status() == StatusCode::NOT_FOUND {
        return Err(gone());
    }
    let headers = response.headers_mut();
    if headers.contains_key(header::CONTENT_TYPE) {
        let content_type = if name.ends_with(".gz") {
            GZIP_TYPE
        } else {
            MAP_TYPE
        };
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    }
    if response.status().is_success() {
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static(FILE));
    }
    Ok(response)
}
