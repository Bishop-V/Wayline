use std::{future::Future, path::PathBuf, pin::Pin, sync::Arc};

use axum::Router;
use serde::de::DeserializeOwned;

use crate::Validate;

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

/// Services every module may use. Grows as the shared HTTP client, caches and the traits
/// between modules arrive.
#[derive(Debug, Clone, Default)]
pub struct Shared {
    _private: (),
}

impl Shared {
    /// The shared services for one server.
    pub fn new() -> Self {
        Self::default()
    }
}
