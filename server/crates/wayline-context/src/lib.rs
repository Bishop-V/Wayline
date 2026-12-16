//! The `context` module: what the map shows around a place that isn't map data. The weather,
//! air quality, and the last step of signing in to Wikimedia for photo uploads.
//!
//! Layer 2. Every answer comes from an outside service through the shared HTTP client, with
//! positions rounded to a 0.05 degree grid first and nothing of the visitor's passed on. See
//! `README.md` beside this file.

mod air;
mod cache;
mod grid;
mod weather;
mod wikimedia;

use std::sync::Arc;

use axum::{
    Router,
    routing::{get, post},
};
use serde::Deserialize;
use wayline_kit::{Module, Readiness, Shared, UpstreamSettings, Validate};
use wayline_model::Source;

pub use air::MAX_POSITIONS;

/// The `[modules.context]` settings.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    /// MET Norway's Locationforecast `compact` address, or a mirror of it.
    pub weather_url: String,
    /// Open-Meteo's Air Quality API address, or a mirror of it.
    pub air_quality_url: String,
    /// Wikimedia's OAuth 2.0 token address.
    pub wikimedia_token_url: String,
    /// The client id of this site's own Wikimedia app, the same one the web app is built with.
    /// The sign-in route answers only for it, and is off while this is empty.
    pub wikimedia_client_id: String,
    /// The most grid points kept in each cache (forecasts, air readings).
    pub cache_entries: usize,
    /// Limits for each outside service.
    pub http: UpstreamSettings,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            weather_url: "https://api.met.no/weatherapi/locationforecast/2.0/compact".to_owned(),
            air_quality_url: "https://air-quality-api.open-meteo.com/v1/air-quality".to_owned(),
            wikimedia_token_url: "https://meta.wikimedia.org/w/rest.php/oauth2/access_token"
                .to_owned(),
            wikimedia_client_id: String::new(),
            cache_entries: 10_000,
            http: UpstreamSettings::default(),
        }
    }
}

impl Validate for Config {
    fn validate(&self) -> Result<(), String> {
        for (key, url) in [
            ("weather_url", &self.weather_url),
            ("air_quality_url", &self.air_quality_url),
            ("wikimedia_token_url", &self.wikimedia_token_url),
        ] {
            if !(url.starts_with("https://") || url.starts_with("http://")) {
                return Err(format!("`{key}` must be an http:// or https:// address"));
            }
        }
        let id = &self.wikimedia_client_id;
        if id.len() > 200 || id.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err(
                "`wikimedia_client_id` must be a client id, with no spaces, of at most 200 characters"
                    .to_owned(),
            );
        }
        if !(16..=1_000_000).contains(&self.cache_entries) {
            return Err("`cache_entries` must be between 16 and 1000000".to_owned());
        }
        self.http.validate()
    }
}

/// The `context` module.
pub struct Context {
    source: Source,
    forecasts: weather::Forecasts,
    readings: air::Readings,
    tokens: wikimedia::Tokens,
}

impl std::fmt::Debug for Context {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Context").finish_non_exhaustive()
    }
}

impl Module for Context {
    const NAME: &'static str = "context";
    type Config = Config;

    async fn build(config: Config, shared: &Shared) -> anyhow::Result<Self> {
        Ok(Self {
            source: shared.source().clone(),
            forecasts: weather::Forecasts::new(
                shared.upstream("weather", &config.http)?,
                config.weather_url,
                config.cache_entries,
            ),
            readings: air::Readings::new(
                shared.upstream("air-quality", &config.http)?,
                config.air_quality_url,
                config.cache_entries,
            ),
            tokens: wikimedia::Tokens::new(
                shared.upstream("wikimedia", &config.http)?,
                config.wikimedia_token_url,
                config.wikimedia_client_id,
            ),
        })
    }

    fn routes(self: &Arc<Self>) -> Router {
        let mut routes = Router::new()
            .route("/weather", get(weather::weather))
            .route("/air-quality", get(air::air_quality));
        // Without the site's own client id there's nothing the sign-in may be finished for.
        if self.tokens.is_set_up() {
            routes = routes.route("/oauth/wikimedia/token", post(wikimedia::token));
        }
        routes.with_state(Arc::clone(self))
    }

    async fn ready(&self) -> Readiness {
        // Nothing is loaded at start; each answer depends on its provider, and a provider that
        // is down gives an upstream-unavailable problem for its own endpoint only.
        Readiness::Ready
    }
}

/// This module's part of the OpenAPI description, merged into the server's.
pub fn openapi() -> utoipa::openapi::OpenApi {
    use utoipa::OpenApi as _;

    #[derive(utoipa::OpenApi)]
    #[openapi(
        paths(weather::weather, air::air_quality, wikimedia::token),
        components(schemas(
            wayline_model::Weather,
            wayline_model::AirQuality,
            wayline_model::AirReading,
            wayline_model::Provider,
            wayline_model::WikimediaToken,
        )),
        tags((name = "context", description = "Weather, air quality and the Wikimedia sign-in")),
    )]
    struct Doc;

    Doc::openapi()
}
