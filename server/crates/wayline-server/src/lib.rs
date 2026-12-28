//! The Wayline server's wiring: settings, modules, middleware and the routes every host serves.
//!
//! Layer 3: wiring only, no feature logic. Feature areas arrive as modules in their own crates
//! and are added in `modules.rs`. See `README.md` beside this file.

mod app;
mod legacy;
pub mod logging;
mod middleware;
mod modules;
mod routes;
mod shared_check;
mod site;
mod streets;

use std::sync::Arc;

use axum::{Router, routing::get};
use tower::ServiceBuilder;
use tower_http::{
    catch_panic::CatchPanicLayer,
    compression::{
        CompressionLayer,
        predicate::{DefaultPredicate, NotForContentType, Predicate as _},
    },
    limit::RequestBodyLimitLayer,
};
use wayline_kit::Metrics;

pub use app::App;
pub use middleware::RequestId;
pub use modules::{Modules, build_modules};
pub use site::{ClientIds, with_site};

/// Every API path starts with this.
pub const API_BASE: &str = "/api/wayline/v1";

/// The API version this server serves, as listed in `/meta` and the OpenAPI description.
pub const API_VERSION: &str = "v1";

/// The API's routes with the whole middleware stack.
///
/// Middleware, from the outside in: request id, the visitor's address, logs and metrics (route
/// template only), compression, problem bodies for every error, panic catcher, overall
/// timeout, CORS, rate limit, body size limit. Compatibility routes (`legacy.rs`) sit outside
/// the API base; the rate limit covers the account ones and leaves the others to their module.
pub fn router(app: Arc<App>) -> Router {
    let mut api = Router::new()
        .route("/meta", get(routes::meta))
        .route("/openapi.json", get(routes::openapi_json))
        .with_state(Arc::clone(&app));
    for module_routes in app.modules().routes() {
        api = api.merge(module_routes);
    }

    let body_limit = usize::try_from(app.server().body_limit_bytes).unwrap_or(usize::MAX);
    let stack = ServiceBuilder::new()
        .layer(axum::middleware::from_fn(middleware::request_id))
        .layer(axum::middleware::from_fn_with_state(
            Arc::clone(&app),
            middleware::visitor,
        ))
        .layer(axum::middleware::from_fn_with_state(
            Arc::clone(&app),
            middleware::observe,
        ))
        // Pack files are compressed already and answer range requests.
        .layer(
            CompressionLayer::new().compress_when(
                DefaultPredicate::new()
                    .and(NotForContentType::const_new(wayline_packs::MAP_TYPE))
                    .and(NotForContentType::const_new(wayline_packs::GZIP_TYPE)),
            ),
        )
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

    let legacy: Vec<Router> = app.modules().legacy_routes().collect();
    let mut root = Router::new()
        .route("/healthz", get(routes::healthz))
        .route("/readyz", get(routes::readyz))
        .route(
            "/.well-known/wayline-server",
            get(routes::well_known_server),
        )
        .fallback(routes::not_found)
        .with_state(app)
        .nest(API_BASE, api);
    for routes in legacy {
        root = root.merge(routes);
    }
    root.layer(stack)
}

/// The API's OpenAPI description, built from the route and type annotations.
///
/// `server/openapi.json` holds the same document; `cargo xtask spec` rewrites it, and a test
/// fails when the two differ. Each module's own description is merged in here.
pub fn openapi() -> utoipa::openapi::OpenApi {
    use utoipa::OpenApi as _;

    #[derive(utoipa::OpenApi)]
    #[openapi(
        info(
            title = "Wayline API",
            description = "The API every Wayline client uses. Errors are RFC 9457 problems; see docs/backend/api.md.",
            license(name = "GPL-3.0-or-later", identifier = "GPL-3.0-or-later"),
        ),
        paths(
            routes::healthz,
            routes::readyz,
            routes::well_known_server,
            routes::meta,
            routes::openapi_json,
        ),
        components(schemas(wayline_model::Problem, wayline_model::Source)),
        tags(
            (name = "health", description = "Liveness and readiness"),
            (name = "meta", description = "What a server is and offers"),
        ),
    )]
    struct Doc;

    let mut doc = Doc::openapi();
    doc.merge(wayline_context::openapi());
    doc.merge(wayline_routing::openapi());
    doc.merge(wayline_search::openapi());
    doc.merge(wayline_places::openapi());
    doc.merge(wayline_accounts::openapi());
    doc.merge(wayline_transit::openapi());
    doc.merge(wayline_live::openapi());
    doc.merge(wayline_packs::openapi());
    // cargo xtask new-module adds each module's description above this line.
    doc.info.version = API_VERSION.to_owned();
    doc
}

/// [`openapi`] as pretty JSON with a final newline, exactly as stored in `server/openapi.json`.
pub fn openapi_json() -> String {
    let mut json = openapi()
        .to_pretty_json()
        .unwrap_or_else(|error| format!("{{\"error\": \"{error}\"}}"));
    json.push('\n');
    json
}

/// The metrics listener's routes: only `GET /metrics`. Serve this on a private address.
pub fn metrics_router(metrics: Arc<Metrics>) -> Router {
    Router::new()
        .route("/metrics", get(routes::metrics))
        .with_state(metrics)
}
