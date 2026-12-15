use std::sync::Arc;

use axum::{
    Json,
    extract::State,
    http::{StatusCode, header::CONTENT_TYPE},
    response::{IntoResponse, Response},
};
use wayline_kit::Metrics;
use wayline_model::{Limits, Meta, ReadyReport};

use crate::{App, middleware::KeepBody};

/// Liveness: answers as soon as the process can serve requests.
pub(crate) async fn healthz() -> &'static str {
    "ok"
}

/// Readiness: 200 when every module can answer, 503 with the reasons when one can't.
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
pub(crate) async fn meta(State(app): State<Arc<App>>) -> Json<Meta> {
    let server = app.server();
    Json(Meta {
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
