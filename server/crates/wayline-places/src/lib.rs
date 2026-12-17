//! The `places` module: place and area pages from the place store the data build writes. See
//! `README.md` for what it serves.
//!
//! Layer 2. See `docs/backend/data.md` and `docs/backend/port-plan.md`.

mod config;
mod hours;
mod routes;
mod store;

use std::{path::PathBuf, sync::Arc};

use axum::Router;
use wayline_kit::{Module, Readiness, Shared};
use wayline_model::Source;

pub use config::Config;
pub use store::{PlaceStore, STORE_SCHEMA, STORE_SCHEMA_VERSION, StoredArea, StoredPlace};

/// The `places` module, built once from its settings section.
#[derive(Debug)]
pub struct Places {
    source: Source,
    store: PlaceStore,
}

impl Module for Places {
    const NAME: &'static str = "places";
    type Config = Config;

    async fn build(config: Self::Config, shared: &Shared) -> anyhow::Result<Self> {
        let store = PlaceStore::open(&PathBuf::from(&config.store)).await?;
        Ok(Self {
            source: shared.source().clone(),
            store,
        })
    }

    fn routes(self: &Arc<Self>) -> Router {
        routes::router(Arc::clone(self))
    }

    async fn ready(&self) -> Readiness {
        if self.store.ping().await {
            Readiness::Ready
        } else {
            Readiness::NotReady("the place store can't be read".to_owned())
        }
    }
}

/// This module's part of the API description. The server merges it into its own.
pub fn openapi() -> utoipa::openapi::OpenApi {
    routes::openapi()
}
