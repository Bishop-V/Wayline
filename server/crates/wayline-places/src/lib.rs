//! The `places` module: place and area pages from the place store the data build writes. See
//! `README.md` for what it serves.
//!
//! Layer 2. See `docs/backend/data.md` and `docs/backend/port-plan.md`.

mod config;
mod hours;
mod photos;
mod refresh;
mod reviews;
mod routes;
mod store;
pub mod tags;
mod zone;

use std::{
    path::PathBuf,
    sync::{Arc, PoisonError, RwLock},
};

use axum::Router;
use wayline_kit::{Module, Readiness, Release, Shared};
use wayline_model::Source;

pub use config::Config;
pub use store::{
    PlaceStore, STORE_FILL_RTREE, STORE_SCHEMA, STORE_SCHEMA_VERSION, StoredArea, StoredPlace,
};

/// The `places` module, built once from its settings section.
pub struct Places {
    source: Source,
    store: RwLock<Arc<PlaceStore>>,
    photos: photos::Photos,
    reviews: reviews::Reviews,
    refreshes: refresh::Refreshes,
}

impl std::fmt::Debug for Places {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Places")
            .field("store", &self.store)
            .finish_non_exhaustive()
    }
}

impl Module for Places {
    const NAME: &'static str = "places";
    type Config = Config;

    async fn build(config: Self::Config, shared: &Shared) -> anyhow::Result<Self> {
        let store = PlaceStore::open(&PathBuf::from(&config.store)).await?;
        let photos = photos::Photos::new(
            shared.upstream("wikidata", &config.http)?,
            shared.upstream("commons", &config.http)?,
            config.wikidata_url,
            config.commons_url,
            config.cache_entries,
        );
        let reviews = reviews::Reviews::new(
            shared.upstream("mangrove", &config.http)?,
            config.mangrove_url,
            config.cache_entries,
        );
        let refreshes = refresh::Refreshes::new(
            shared.upstream("openstreetmap", &config.http)?,
            &config.osm_api,
            config.cache_entries,
        );
        Ok(Self {
            source: shared.source().clone(),
            store: RwLock::new(Arc::new(store)),
            photos,
            reviews,
            refreshes,
        })
    }

    fn routes(self: &Arc<Self>) -> Router {
        routes::router(Arc::clone(self))
    }

    async fn ready(&self) -> Readiness {
        // Photos and reviews depend on Wikimedia and Mangrove; when one is down, only its endpoint
        // says so.
        if self.store().ping().await {
            Readiness::Ready
        } else {
            Readiness::NotReady("the place store can't be read".to_owned())
        }
    }

    async fn on_release(&self, release: &Release) -> anyhow::Result<()> {
        let store = PlaceStore::open(&release.path.join("places.sqlite")).await?;
        *self.store.write().unwrap_or_else(PoisonError::into_inner) = Arc::new(store);
        Ok(())
    }
}

/// This module's part of the API description. The server merges it into its own.
pub fn openapi() -> utoipa::openapi::OpenApi {
    routes::openapi()
}

impl Places {
    pub(crate) fn store(&self) -> Arc<PlaceStore> {
        Arc::clone(&self.store.read().unwrap_or_else(PoisonError::into_inner))
    }

    /// A place as the store has it, with what was read again from OpenStreetMap since.
    pub(crate) async fn place(&self, id: &str) -> anyhow::Result<Option<StoredPlace>> {
        let place = self.store().place(id).await?;
        Ok(place.and_then(|place| self.refreshes.current(place)))
    }
}
