use std::sync::Arc;

use wayline_kit::{Metrics, RateLimiter, ServerSettings};

use crate::Modules;

/// Everything the routes and middleware share for one running server.
#[derive(Debug)]
pub struct App {
    server: ServerSettings,
    modules: Modules,
    metrics: Arc<Metrics>,
    limiter: RateLimiter,
}

impl App {
    /// A server with these settings and modules, recording into `metrics`.
    pub fn new(server: ServerSettings, modules: Modules, metrics: Arc<Metrics>) -> Self {
        let limiter = RateLimiter::new(server.rate_limit.requests_per_minute);
        Self {
            server,
            modules,
            metrics,
            limiter,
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
}
