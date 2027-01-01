//! The `places` module: place and area pages from the place store the data build writes. See
//! `README.md` for what it serves.
//!
//! Layer 2. See `docs/backend/data.md` and `docs/backend/port-plan.md`.

mod config;
mod hours;
mod map;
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
    basemaps: wayline_basemap::Basemaps,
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
        let store_path = PathBuf::from(&config.store);
        let store = PlaceStore::open(&store_path).await?;
        let basemaps = wayline_basemap::Basemaps::new(&config.basemap, store_path.parent())?;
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
            basemaps,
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

    fn reach(&self) -> Vec<[f64; 4]> {
        self.basemaps
            .get()
            .map(|basemap| basemap.reach())
            .unwrap_or_default()
    }

    async fn on_release(&self, release: &Release) -> anyhow::Result<()> {
        let store = PlaceStore::open(&release.path.join("places.sqlite")).await?;
        *self.store.write().unwrap_or_else(PoisonError::into_inner) = Arc::new(store);
        self.basemaps.on_release(&release.path);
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

    /// A place as the store has it, with what was read again from OpenStreetMap since. One the
    /// store lacks but that was listed from the map is read from OpenStreetMap, and is its
    /// name, kind and position alone when that can't be done.
    pub(crate) async fn place(&self, id: &str) -> anyhow::Result<Option<StoredPlace>> {
        let place = match self.store().place(id).await? {
            Some(place) => place,
            None => {
                let Some(poi) = self.basemaps.listed(id) else {
                    return Ok(None);
                };
                if !self.refreshes.has(id)
                    && self.refreshes.may_read_listed()
                    && let Err(error) = self.refreshes.refresh(id).await
                {
                    tracing::warn!(%error, "couldn't read a listed place from OpenStreetMap");
                }
                // The map listed it, so it opens as the map has it unless it was deleted, even
                // as a kind the place data wouldn't hold, such as a peak.
                if self.refreshes.deleted(id) {
                    return Ok(None);
                }
                let place = map::stored(poi);
                return Ok(Some(self.refreshes.current(place.clone()).unwrap_or(place)));
            }
        };
        Ok(self.refreshes.current(place))
    }
}
