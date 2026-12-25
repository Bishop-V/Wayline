//! The `search` module: finding places by name. It holds the search index, which the data
//! build writes with [`IndexWriter`] and the server reads with [`SearchIndex`], the
//! `/search`, `/search/suggest`, `/search/categories` and `/reverse` endpoints, and the Photon
//! fallback for places outside the index, also served at the web app's old `/api/geocode`
//! path.
//!
//! Layer 2. See `README.md` beside this file, `docs/backend/data.md` and
//! `docs/backend/port-plan.md`.

mod api;
mod area;
mod categories;
mod index;
mod map;
mod photon;
mod read_only;

use std::{collections::HashMap, path::PathBuf, sync::Arc, time::Duration};

use anyhow::Context as _;
use axum::{
    Router,
    extract::{Query as QueryString, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Deserialize;
use wayline_kit::{Module, Readiness, Release, Shared, UpstreamSettings, Validate};
use wayline_model::Source;

pub use index::{
    ESTIMATED_ID, Entry, Hit, INDEX_SCHEMA_VERSION, IndexWriter, Query, Record, SearchIndex,
    normalise,
};
pub use photon::PUBLIC_PHOTON;

/// The `[modules.search]` settings.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// The folder of the search index the data build writes (`work/search` in its work
    /// folder). Empty means no index: searches go to the fallback alone and `/reverse` says
    /// it has no data.
    pub index: String,
    /// A basemap archive to find places in as well, where the index has none. Empty takes the
    /// one the data build put beside the index; `off` reads none.
    pub basemap: String,
    /// A Photon-compatible geocoder's `/api/` address, for places outside Wayline's own index.
    /// Photon's public server by default; empty turns the fallback off.
    pub photon_url: String,
    /// The least time between two calls to the geocoder, in milliseconds. Unset means 1000 for
    /// Photon's public server, which is shared by everyone, and 0 for any other.
    pub photon_spacing_ms: Option<u64>,
    /// Searches that may wait for their turn at once. More are turned away as busy.
    pub photon_max_waiting: usize,
    /// Geocoder answers kept.
    pub cache_entries: usize,
    /// How long a geocoder answer is kept, in hours.
    pub cache_hours: u64,
    /// Limits for the geocoder.
    pub http: UpstreamSettings,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            index: String::new(),
            basemap: String::new(),
            photon_url: PUBLIC_PHOTON.to_owned(),
            photon_spacing_ms: None,
            photon_max_waiting: 4,
            cache_entries: 500,
            cache_hours: 6,
            http: UpstreamSettings {
                timeout_ms: 6_500,
                ..UpstreamSettings::default()
            },
        }
    }
}

impl Validate for Config {
    fn validate(&self) -> Result<(), String> {
        if !self.photon_url.is_empty()
            && !(self.photon_url.starts_with("https://") || self.photon_url.starts_with("http://"))
        {
            return Err(
                "`photon_url` must be an http:// or https:// address, or empty to turn it off"
                    .to_owned(),
            );
        }
        if self.photon_spacing_ms.is_some_and(|ms| ms > 60_000) {
            return Err("`photon_spacing_ms` must be at most 60000".to_owned());
        }
        if self.index.trim() != self.index {
            return Err("`index` must not start or end with spaces".to_owned());
        }
        if !(1..=1_000).contains(&self.photon_max_waiting) {
            return Err("`photon_max_waiting` must be between 1 and 1000".to_owned());
        }
        if !(1..=1_000_000).contains(&self.cache_entries) {
            return Err("`cache_entries` must be between 1 and 1000000".to_owned());
        }
        if !(1..=168).contains(&self.cache_hours) {
            return Err("`cache_hours` must be between 1 and 168".to_owned());
        }
        self.http.validate()
    }
}

/// The `search` module.
pub struct Search {
    source: Source,
    index: tokio::sync::RwLock<Option<Arc<SearchIndex>>>,
    index_enabled: bool,
    photon: Option<photon::Photon>,
    basemaps: wayline_basemap::Basemaps,
}

impl std::fmt::Debug for Search {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Search")
            .field("index", &self.index_enabled)
            .field("photon", &self.photon.is_some())
            .finish_non_exhaustive()
    }
}

impl Module for Search {
    const NAME: &'static str = "search";
    type Config = Config;

    async fn build(config: Config, shared: &Shared) -> anyhow::Result<Self> {
        let index_enabled = !config.index.is_empty();
        let index = if config.index.is_empty() {
            None
        } else {
            let folder = PathBuf::from(&config.index);
            let index = tokio::task::spawn_blocking(move || SearchIndex::open(&folder))
                .await
                .context("opening the search index")??;
            Some(Arc::new(index))
        };
        let beside = (!config.index.is_empty()).then(|| PathBuf::from(&config.index));
        let basemaps = wayline_basemap::Basemaps::new(
            &config.basemap,
            beside.as_deref().and_then(std::path::Path::parent),
        )?;
        let photon = if config.photon_url.is_empty() {
            None
        } else {
            let spacing =
                config
                    .photon_spacing_ms
                    .unwrap_or(if config.photon_url == PUBLIC_PHOTON {
                        1_000
                    } else {
                        0
                    });
            Some(photon::Photon::new(
                shared.upstream("photon", &config.http)?,
                photon::PhotonSettings {
                    url: config.photon_url,
                    spacing: Duration::from_millis(spacing),
                    max_waiting: config.photon_max_waiting,
                    keep_for: Duration::from_secs(config.cache_hours * 60 * 60),
                    capacity: config.cache_entries,
                },
            ))
        };
        Ok(Self {
            source: shared.source().clone(),
            index: tokio::sync::RwLock::new(index),
            index_enabled,
            photon,
            basemaps,
        })
    }

    fn routes(self: &Arc<Self>) -> Router {
        Router::new()
            .route("/search", get(api::search))
            .route("/search/suggest", get(api::suggest))
            .route("/search/categories", get(api::search_categories))
            .route("/reverse", get(api::reverse))
            .with_state(Arc::clone(self))
    }

    async fn ready(&self) -> Readiness {
        // The index is opened before the server starts, or the server doesn't start, and a
        // geocoder that is down only fails its own searches.
        Readiness::Ready
    }

    fn reach(&self) -> Option<[f64; 4]> {
        self.basemaps.get().map(|basemap| basemap.bounds())
    }

    async fn on_release(&self, release: &Release) -> anyhow::Result<()> {
        self.basemaps.on_release(&release.path);
        if !self.index_enabled {
            return Ok(());
        }
        let folder = release.path.join("search");
        let index = tokio::task::spawn_blocking(move || SearchIndex::open(&folder))
            .await
            .context("opening the search index for the new release")??;
        *self.index.write().await = Some(Arc::new(index));
        Ok(())
    }
}

/// This module's part of the OpenAPI description, merged into the server's.
pub fn openapi() -> utoipa::openapi::OpenApi {
    use utoipa::OpenApi as _;

    #[derive(utoipa::OpenApi)]
    #[openapi(
        paths(api::search, api::suggest, api::search_categories, api::reverse),
        components(schemas(
            wayline_model::SearchResults,
            wayline_model::SearchResult,
            wayline_model::ResultType,
            wayline_model::FoundIn,
            wayline_model::SearchCategories,
            wayline_model::SearchCategory,
            wayline_model::Reverse,
            wayline_model::Nearby,
            wayline_model::Provider,
        )),
        tags((name = "search", description = "Search by name and what is at a point")),
    )]
    struct Doc;

    Doc::openapi()
}

impl Search {
    pub(crate) async fn index(&self) -> Option<Arc<SearchIndex>> {
        self.index.read().await.clone()
    }

    /// The web app's old `GET /api/geocode`, answered as the Node middleware answered it, so
    /// it can stop with no change in the browser. Not served when the fallback is off.
    pub fn legacy_routes(self: &Arc<Self>) -> Router {
        if self.photon.is_none() {
            return Router::new();
        }
        Router::new()
            .route("/api/geocode", get(geocode))
            .with_state(Arc::clone(self))
    }
}

async fn geocode(
    State(search): State<Arc<Search>>,
    QueryString(params): QueryString<HashMap<String, String>>,
) -> Response {
    let Some(photon) = &search.photon else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(query) = photon::upstream_query(&params) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    match photon.search(&query).await {
        Ok(body) => (
            [
                (
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/json; charset=utf-8"),
                ),
                (
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("public, max-age=3600"),
                ),
            ],
            body,
        )
            .into_response(),
        Err(refusal) => (
            refusal.status(),
            [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        )
            .into_response(),
    }
}
