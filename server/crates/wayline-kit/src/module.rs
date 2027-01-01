use std::{future::Future, path::PathBuf, pin::Pin, sync::Arc};

use axum::Router;
use serde::de::DeserializeOwned;
use wayline_model::Source;

use crate::{
    AlertSource, Metrics, Validate,
    http::{HttpClient, Upstream, UpstreamSettings},
    redirect::Elsewhere,
};

/// One feature area of the server: search, places, routing, transit and so on.
///
/// Each module is its own crate that implements this trait. `wayline-server` wires modules by
/// name in its `modules.rs`, never as `dyn Module`, so the trait can use associated types and
/// async methods. Modules never depend on each other: what one needs from another is a trait in
/// this crate, passed in through [`Shared`].
pub trait Module: Send + Sync + Sized + 'static {
    /// Short name used in the settings file, logs, metrics and `/meta`: `search`, `routing`.
    const NAME: &'static str;

    /// This module's section of `wayline.toml`, without the `enabled` key, which the server
    /// reads itself. Unknown keys must be refused (`#[serde(deny_unknown_fields)]`).
    type Config: DeserializeOwned + Validate;

    /// Builds the module from its settings and the shared services.
    fn build(
        config: Self::Config,
        shared: &Shared,
    ) -> impl Future<Output = anyhow::Result<Self>> + Send;

    /// The module's routes, mounted under `/api/wayline/v1`. Paths are relative to that.
    fn routes(self: &Arc<Self>) -> Router;

    /// Ready only when the module can answer: data loaded, engine reachable.
    fn ready(&self) -> impl Future<Output = Readiness> + Send;

    /// Background work such as polling a feed. The server stops it on shutdown.
    fn tasks(self: &Arc<Self>) -> Vec<BackgroundTask> {
        Vec::new()
    }

    /// Boxes (west, south, east, north) the module also answers for, beyond the area its
    /// settings or the server's state, such as those of a map it reads places from.
    fn reach(&self) -> Vec<[f64; 4]> {
        Vec::new()
    }

    /// Called when a new data release is in place, to swap indexes without a restart.
    fn on_release(&self, _release: &Release) -> impl Future<Output = anyhow::Result<()>> + Send {
        async { Ok(()) }
    }
}

/// Whether a module can answer requests.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Readiness {
    /// Ready to answer.
    Ready,
    /// Not ready, with the reason in words. Never holds personal data.
    NotReady(String),
}

/// A named piece of background work a module runs for as long as the server does.
pub struct BackgroundTask {
    /// Name used in logs: `live:vehicles`.
    pub name: &'static str,
    /// The work. It should run until the server stops it.
    pub run: Pin<Box<dyn Future<Output = ()> + Send>>,
}

impl std::fmt::Debug for BackgroundTask {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BackgroundTask")
            .field("name", &self.name)
            .finish_non_exhaustive()
    }
}

/// A complete data release on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    /// The release id from its manifest.
    pub id: String,
    /// The release folder.
    pub path: PathBuf,
}

/// Services every module may use: the shared outbound HTTP client, the server's metrics and
/// who the server is. Grows as the traits between modules arrive.
#[derive(Debug, Clone)]
pub struct Shared {
    http: HttpClient,
    metrics: Arc<Metrics>,
    source: Source,
    coverage: Vec<Vec<[f64; 2]>>,
    alerts: Option<Arc<dyn AlertSource>>,
}

impl Default for Shared {
    fn default() -> Self {
        Self::new()
    }
}

impl Shared {
    /// The shared services for one server, with metrics of their own.
    pub fn new() -> Self {
        Self::with_metrics(Arc::new(Metrics::default()))
    }

    /// The shared services, recording into the server's metrics.
    pub fn with_metrics(metrics: Arc<Metrics>) -> Self {
        Self {
            http: HttpClient::default(),
            metrics,
            source: Source {
                server: "wayline.test".to_owned(),
                name: "Wayline".to_owned(),
            },
            coverage: Vec::new(),
            alerts: None,
        }
    }

    /// The same services, for the server named in `source`: its id and name from the
    /// `[server.identity]` settings.
    #[must_use]
    pub fn with_source(mut self, source: Source) -> Self {
        self.source = source;
        self
    }

    /// Who this server is, for the `source` of every answer a module gives. Until the server
    /// sets it, the development identity `wayline.test`.
    pub fn source(&self) -> &Source {
        &self.source
    }

    /// The same services, for a module that answers only inside `coverage`: closed
    /// `[longitude, latitude]` rings from its own settings section, or else the server's.
    #[must_use]
    pub fn with_coverage(mut self, coverage: Vec<Vec<[f64; 2]>>) -> Self {
        self.coverage = coverage;
        self
    }

    /// The area this module answers for, as closed outer rings. Empty means no stated limit.
    /// Check a position with [`crate::covers`].
    pub fn coverage(&self) -> &[Vec<[f64; 2]>] {
        &self.coverage
    }

    /// The same services, with service alerts for departure boards.
    #[must_use]
    pub fn with_alerts(mut self, alerts: Arc<dyn AlertSource>) -> Self {
        self.alerts = Some(alerts);
        self
    }

    /// Service alerts for departure boards, when a module on this server has them.
    pub fn alerts(&self) -> Option<&Arc<dyn AlertSource>> {
        self.alerts.as_ref()
    }

    /// The metrics modules and their upstreams record into.
    pub fn metrics(&self) -> &Arc<Metrics> {
        &self.metrics
    }

    /// An outside service for a module to call, named for metrics (`weather`, `valhalla`), with
    /// its own limits. Every upstream shares one connection pool. Call it once per service in
    /// [`Module::build`] and keep the result. Fails only if the HTTP client can't be set up.
    pub fn upstream(
        &self,
        name: &'static str,
        settings: &UpstreamSettings,
    ) -> anyhow::Result<Upstream> {
        Ok(Upstream::new(
            name,
            self.http.get()?,
            None,
            settings,
            Arc::clone(&self.metrics),
        ))
    }

    /// Like [`Shared::upstream`], for a service that hands its downloads to another host, as
    /// open data sites do with file storage. A `GET` follows a few redirects from https to https
    /// on public hosts. Headers the module sets, such as an API key, stay with the first host,
    /// but for `Accept`, `If-None-Match` and `If-Modified-Since`. Any other redirect is
    /// [`UpstreamError::Redirect`](crate::UpstreamError::Redirect).
    pub fn redirecting_upstream(
        &self,
        name: &'static str,
        settings: &UpstreamSettings,
    ) -> anyhow::Result<Upstream> {
        Ok(Upstream::new(
            name,
            self.http.get()?,
            Some(Elsewhere::new(self.http.elsewhere()?)),
            settings,
            Arc::clone(&self.metrics),
        ))
    }
}
