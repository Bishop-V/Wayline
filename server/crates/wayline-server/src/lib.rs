//! The Wayline server's wiring: settings, modules, middleware and the routes every host serves.
//!
//! Layer 3: wiring only, no feature logic. Feature areas arrive as modules in their own crates
//! and are added in `modules.rs`. See `README.md` beside this file.

mod app;
pub mod logging;
mod middleware;
mod modules;
mod routes;

use std::sync::Arc;

use axum::{Router, routing::get};
use tower::ServiceBuilder;
use tower_http::{
    catch_panic::CatchPanicLayer, compression::CompressionLayer, limit::RequestBodyLimitLayer,
};
use wayline_kit::Metrics;

pub use app::App;
pub use middleware::RequestId;
pub use modules::{Modules, build_modules};

/// Every API path starts with this.
pub const API_BASE: &str = "/api/wayline/v1";

/// The API's routes with the whole middleware stack.
///
/// Middleware, from the outside in: request id, logs and metrics (route template only),
/// compression, problem bodies for every error, panic catcher, overall timeout, CORS, rate
/// limit, body size limit.
pub fn router(app: Arc<App>) -> Router {
    let mut api = Router::new()
        .route("/meta", get(routes::meta))
        .with_state(Arc::clone(&app));
    for module_routes in app.modules().routes() {
        api = api.merge(module_routes);
    }

    let body_limit = usize::try_from(app.server().body_limit_bytes).unwrap_or(usize::MAX);
    let stack = ServiceBuilder::new()
        .layer(axum::middleware::from_fn(middleware::request_id))
        .layer(axum::middleware::from_fn_with_state(
            Arc::clone(&app),
            middleware::observe,
        ))
        .layer(CompressionLayer::new())
        .layer(axum::middleware::from_fn(middleware::problems))
        .layer(CatchPanicLayer::custom(middleware::panic_response))
        .layer(axum::middleware::from_fn_with_state(
            Arc::clone(&app),
            middleware::timeout,
        ))
        .layer(middleware::cors(app.server()))
        .layer(axum::middleware::from_fn_with_state(
            Arc::clone(&app),
            middleware::rate_limit,
        ))
        .layer(RequestBodyLimitLayer::new(body_limit));

    Router::new()
        .route("/healthz", get(routes::healthz))
        .route("/readyz", get(routes::readyz))
        .fallback(routes::not_found)
        .with_state(app)
        .nest(API_BASE, api)
        .layer(stack)
}

/// The metrics listener's routes: only `GET /metrics`. Serve this on a private address.
pub fn metrics_router(metrics: Arc<Metrics>) -> Router {
    Router::new()
        .route("/metrics", get(routes::metrics))
        .with_state(metrics)
}
