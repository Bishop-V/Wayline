//! The `search` module: finding places by name. It holds the search index, which the data
//! build writes with [`IndexWriter`] and the server reads with [`SearchIndex`], and the Photon
//! fallback for places outside the index, served for now at the web app's old
//! `/api/geocode` path. The `/search`, `/search/suggest` and `/reverse` endpoints come next.
//!
//! Layer 2. See `README.md` beside this file, `docs/backend/data.md` and
//! `docs/backend/port-plan.md`.

mod index;
mod photon;

use std::{collections::HashMap, sync::Arc, time::Duration};

use axum::{
    Router,
    extract::{Query as QueryString, State},
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Deserialize;
use wayline_kit::{Module, Readiness, Shared, UpstreamSettings, Validate};

pub use index::{
    Entry, Hit, INDEX_SCHEMA_VERSION, IndexWriter, Query, Record, SearchIndex, normalise,
};
pub use photon::PUBLIC_PHOTON;

/// The `[modules.search]` settings.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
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
    photon: Option<photon::Photon>,
}

impl std::fmt::Debug for Search {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Search")
            .field("photon", &self.photon.is_some())
            .finish_non_exhaustive()
    }
}

impl Module for Search {
    const NAME: &'static str = "search";
    type Config = Config;

    async fn build(config: Config, shared: &Shared) -> anyhow::Result<Self> {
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
        Ok(Self { photon })
    }

    fn routes(self: &Arc<Self>) -> Router {
        // The v1 search endpoints come with the index; until then only the old path below.
        Router::new()
    }

    async fn ready(&self) -> Readiness {
        // Nothing is loaded yet, and a geocoder that is down only fails its own searches.
        Readiness::Ready
    }
}

impl Search {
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
