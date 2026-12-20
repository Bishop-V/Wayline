//! Wayline accounts: a username and password, an OpenStreetMap sign-in, or both on one
//! account, with web sessions kept by an HttpOnly cookie.
//!
//! Layer 2: depends on `wayline-kit` only. This first part moves the Node accounts service
//! as it is: the same SQLite file, password hashes, cookies, limits and answers, served at the
//! web app's `/api/account/*`. See `README.md` beside this file.

mod attempts;
mod config;
mod osm;
mod password;
mod service;
mod store;
mod time;
mod web;

use std::sync::Arc;

use axum::Router;
use wayline_kit::{Module, Readiness, Shared};

pub use config::Config;
use osm::HttpOsmServer;
pub use osm::{BrowserOnly, CodeExchange, OsmFailure, OsmServer, OsmUser};
pub use service::{AccountView, OsmView, Refusal, Service};
pub use store::{
    AccountId, AccountStore, LinkOutcome, OsmLink, SqliteStore, StoreError, StoreResult,
    StoredAccount, StoredSession,
};

/// The accounts module.
#[derive(Debug)]
pub struct Accounts {
    service: Arc<Service<SqliteStore, HttpOsmServer>>,
}

impl Accounts {
    /// The web app's `/api/account/*` routes. They sit outside the v1 API, so the server
    /// mounts them with its other compatibility routes.
    pub fn legacy_routes(&self) -> Router {
        web::router(Arc::clone(&self.service))
    }
}

impl Module for Accounts {
    const NAME: &'static str = "accounts";
    type Config = Config;

    async fn build(config: Config, shared: &Shared) -> anyhow::Result<Self> {
        let store = SqliteStore::open(&config.database).await?;
        let osm = HttpOsmServer::new(
            shared.upstream("osm", &config.http)?,
            config.osm_website.clone(),
            config.osm_api.clone(),
        );
        let service = Service::new(store, osm, config).await?;
        Ok(Self {
            service: Arc::new(service),
        })
    }

    fn routes(self: &Arc<Self>) -> Router {
        Router::new()
    }

    async fn ready(&self) -> Readiness {
        match self.service.store().ping().await {
            Ok(()) => Readiness::Ready,
            Err(_) => Readiness::NotReady(String::from("the accounts database can't be read")),
        }
    }
}

/// The `/api/account/*` routes over any store and OpenStreetMap server, for tests and for
/// hosts that bring their own.
pub fn legacy_router<S: AccountStore, O: OsmServer>(service: Arc<Service<S, O>>) -> Router {
    web::router(service)
}
