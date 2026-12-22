use std::sync::Arc;

use axum::http::HeaderValue;
use wayline_kit::{Metrics, RateLimiter, ServerSettings};

use crate::Modules;

/// Everything the routes and middleware share for one running server.
#[derive(Debug)]
pub struct App {
    server: ServerSettings,
    modules: Modules,
    metrics: Arc<Metrics>,
    limiter: RateLimiter,
    rate_limit_policy: Option<HeaderValue>,
}

impl App {
    /// A server with these settings and modules, recording into `metrics`.
    pub fn new(server: ServerSettings, modules: Modules, metrics: Arc<Metrics>) -> Self {
        let per_minute = server.rate_limit.requests_per_minute;
        let limiter = RateLimiter::new(per_minute);
        let rate_limit_policy =
            HeaderValue::from_str(&format!("\"default\";q={per_minute};w=60")).ok();
        Self {
            server,
            modules,
            metrics,
            limiter,
            rate_limit_policy,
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

    pub(crate) fn limiter(&self) -> &RateLimiter {
        &self.limiter
    }

    pub(crate) fn rate_limit_policy(&self) -> Option<&HeaderValue> {
        self.rate_limit_policy.as_ref()
    }
}
