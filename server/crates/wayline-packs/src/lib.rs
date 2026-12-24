//! The `packs` module: the areas people can keep on their device, listed from the packs the
//! data build writes. See `README.md` for what it serves.
//!
//! Layer 2. See `docs/backend/data.md`.

mod catalog;
mod config;
mod routes;

use std::{
    path::{Path, PathBuf},
    sync::{Arc, PoisonError, RwLock},
};

use axum::Router;
use wayline_kit::{Module, Readiness, Shared};

pub use catalog::{CATALOG_FILE, Catalog, FILES_FOLDER, PACK_FORMAT, PACKS_FOLDER};
pub use config::Config;
pub use routes::{GZIP_TYPE, MAP_TYPE};

/// The `packs` module, built once from its settings section.
#[derive(Debug)]
pub struct Packs {
    releases: RwLock<Releases>,
}

/// The release being served and the one before it, whose files are still handed out so that a
/// download under way when the data changes can finish.
#[derive(Debug, Clone)]
struct Releases {
    current: Arc<catalog::Release>,
    previous: Option<Arc<catalog::Release>>,
}

impl Module for Packs {
    const NAME: &'static str = "packs";
    type Config = Config;

    async fn build(config: Self::Config, _shared: &Shared) -> anyhow::Result<Self> {
        Ok(Self {
            releases: RwLock::new(Releases {
                current: Arc::new(catalog::Release::read(Path::new(&config.folder))?),
                previous: None,
            }),
        })
    }

    fn routes(self: &Arc<Self>) -> Router {
        routes::router(Arc::clone(self))
    }

    async fn ready(&self) -> Readiness {
        Readiness::Ready
    }

    async fn on_release(&self, release: &wayline_kit::Release) -> anyhow::Result<()> {
        let next = Arc::new(catalog::Release::read(&release.path.join(PACKS_FOLDER))?);
        let mut releases = self
            .releases
            .write()
            .unwrap_or_else(PoisonError::into_inner);
        // Asked to load the same release again, the one before it stays.
        if releases.current.files != next.files {
            releases.previous = Some(Arc::clone(&releases.current));
        }
        releases.current = next;
        Ok(())
    }
}

/// This module's part of the API description. The server merges it into its own.
pub fn openapi() -> utoipa::openapi::OpenApi {
    routes::openapi()
}

impl Packs {
    fn current(&self) -> Arc<catalog::Release> {
        let releases = self.releases.read().unwrap_or_else(PoisonError::into_inner);
        Arc::clone(&releases.current)
    }

    /// Where the file of this name is, in this release or the one before it.
    fn file(&self, name: &str) -> Option<PathBuf> {
        let releases = self
            .releases
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        releases
            .current
            .file(name)
            .or_else(|| releases.previous?.file(name))
    }
}
