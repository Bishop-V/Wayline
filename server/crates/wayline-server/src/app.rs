use std::sync::Arc;

use axum::{body::Bytes, http::HeaderValue};
use wayline_kit::{Metrics, RateLimiter, ServerSettings};
use wayline_model::NotReady;

use crate::{Modules, routes, shared_check::SharedCheck};

/// Everything the routes and middleware share for one running server.
#[derive(Debug)]
pub struct App {
    server: ServerSettings,
    modules: Modules,
    metrics: Arc<Metrics>,
    limiter: RateLimiter,
    rate_limit_policy: Option<HeaderValue>,
    meta_json: Bytes,
    server_document_json: Bytes,
    readiness: SharedCheck<Vec<NotReady>>,
}

fn to_json_bytes<T: serde::Serialize>(value: &T) -> Bytes {
    match serde_json::to_vec(value) {
        Ok(encoded) => Bytes::from(encoded),
        Err(_) => Bytes::from_static(b"{}"),
    }
}

impl App {
    /// A server with these settings and modules, recording into `metrics`.
    pub fn new(server: ServerSettings, modules: Modules, metrics: Arc<Metrics>) -> Self {
        let per_minute = server.rate_limit.requests_per_minute;
        let limiter = RateLimiter::new(per_minute);
        let rate_limit_policy =
            HeaderValue::from_str(&format!("\"default\";q={per_minute};w=60")).ok();
        let document = routes::build_server_document(&server, &modules);
        let server_document_json = to_json_bytes(&document);
        let meta = routes::build_meta(&server, &modules, document);
        let meta_json = to_json_bytes(&meta);
        Self {
            server,
            modules,
            metrics,
            limiter,
            rate_limit_policy,
            meta_json,
            server_document_json,
            readiness: SharedCheck::default(),
        }
    }

    /// The `[server]` settings.
    pub fn server(&self) -> &ServerSettings {
        &self.server
    }

    /// The modules switched on.
    pub fn modules(&self) -> &Modules {
        &self.modules
    }

    /// Request metrics.
    pub fn metrics(&self) -> &Arc<Metrics> {
        &self.metrics
    }

    /// The modules that can't answer. `/readyz` asks engines and databases for this, so
    /// requests that arrive together share one round of asking.
    pub(crate) async fn not_ready(&self) -> Vec<NotReady> {
        self.readiness.get(self.modules.not_ready()).await
    }

    pub(crate) fn limiter(&self) -> &RateLimiter {
        &self.limiter
    }

    pub(crate) fn rate_limit_policy(&self) -> Option<&HeaderValue> {
        self.rate_limit_policy.as_ref()
    }

    pub(crate) fn meta_json(&self) -> Bytes {
        self.meta_json.clone()
    }

    pub(crate) fn server_document_json(&self) -> Bytes {
        self.server_document_json.clone()
    }
}
