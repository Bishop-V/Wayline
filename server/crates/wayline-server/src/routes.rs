use std::sync::Arc;

use axum::{
    Json,
    extract::State,
    http::{StatusCode, header::CONTENT_TYPE},
    response::{IntoResponse, Response},
};
use wayline_kit::Metrics;
use wayline_model::{
    Access, Coverage, CoverageType, FloorRange, Limits, Meta, Privacy, Problem, ReadyReport,
    ServerDocument,
};

use crate::{App, middleware::KeepBody};

/// Liveness: answers as soon as the process can serve requests.
#[utoipa::path(
    get,
    path = "/healthz",
    tag = "health",
    responses((status = 200, description = "The process can serve requests", body = String, content_type = "text/plain")),
)]
pub(crate) async fn healthz() -> &'static str {
    "ok"
}

/// Readiness: 200 when every module can answer, 503 with the reasons when one can't.
#[utoipa::path(
    get,
    path = "/readyz",
    tag = "health",
    responses(
        (status = 200, description = "Every module is ready", body = ReadyReport),
        (status = 503, description = "A module isn't ready", body = ReadyReport),
    ),
)]
pub(crate) async fn readyz(State(app): State<Arc<App>>) -> Response {
    let not_ready = app.modules().not_ready().await;
    let ready = not_ready.is_empty();
    let status = if ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    let mut response = (status, Json(ReadyReport { ready, not_ready })).into_response();
    response.extensions_mut().insert(KeepBody);
    response
}

/// What this server is and offers.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/meta",
    tag = "meta",
    responses(
        (status = 200, description = "What this server is and offers", body = Meta),
        (status = 429, description = "Too many requests", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn meta(State(app): State<Arc<App>>) -> Json<Meta> {
    let server = app.server();
    Json(Meta {
        server: server_document(&app),
        server_version: env!("CARGO_PKG_VERSION").to_owned(),
        api_versions: vec!["v1".to_owned()],
        modules: app.modules().names(),
        release: None,
        limits: Limits {
            requests_per_minute: server.rate_limit.requests_per_minute,
            body_limit_bytes: server.body_limit_bytes,
            request_timeout_ms: server.request_timeout_ms,
        },
    })
}

/// The server document on its own, where apps and registries look for it on a domain.
#[utoipa::path(
    get,
    path = "/.well-known/wayline-server",
    tag = "meta",
    responses((status = 200, description = "What the server says about itself", body = ServerDocument)),
)]
pub(crate) async fn well_known_server(State(app): State<Arc<App>>) -> Json<ServerDocument> {
    Json(server_document(&app))
}

/// This API's OpenAPI description, the same as `server/openapi.json` in the repository.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/openapi.json",
    tag = "meta",
    responses((status = 200, description = "The OpenAPI description of this API", content_type = "application/json")),
)]
pub(crate) async fn openapi_json() -> Response {
    ([(CONTENT_TYPE, "application/json")], crate::openapi_json()).into_response()
}

/// Builds the server document from the identity settings and what is running.
pub(crate) fn server_document(app: &App) -> ServerDocument {
    let identity = &app.server().identity;
    let coverage = (!identity.coverage.is_empty()).then(|| Coverage {
        kind: CoverageType::MultiPolygon,
        coordinates: identity
            .coverage
            .iter()
            .map(|ring| vec![ring.clone()])
            .collect(),
    });
    ServerDocument {
        id: identity.id.clone(),
        name: identity.name.clone(),
        operator: identity.operator.clone(),
        contact: identity.contact.clone(),
        kind: identity.kind,
        coverage,
        floors: identity
            .floors
            .map(|[lowest, highest]| FloorRange { lowest, highest }),
        modules: app.modules().names(),
        api: vec!["v1".to_owned()],
        data_date: None,
        access: match &identity.sign_in_url {
            Some(url) => Access::SignIn {
                sign_in_url: url.clone(),
            },
            None => Access::Public,
        },
        privacy: Privacy {
            policy_url: identity.privacy_policy_url.clone(),
            follows_wayline_rules: identity.follows_wayline_privacy_rules,
        },
        key: None,
        signature: None,
    }
}

/// Any path nothing else serves. The problem middleware turns this into a problem body.
pub(crate) async fn not_found() -> StatusCode {
    StatusCode::NOT_FOUND
}

/// Prometheus metrics, on the metrics listener only.
pub(crate) async fn metrics(State(metrics): State<Arc<Metrics>>) -> Response {
    (
        [(CONTENT_TYPE, "text/plain; version=0.0.4")],
        metrics.render(),
    )
        .into_response()
}
