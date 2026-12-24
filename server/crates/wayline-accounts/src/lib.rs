//! Wayline accounts: a username and password, an OpenStreetMap sign-in, or both on one
//! account, with web sessions kept by an HttpOnly cookie.
//!
//! Layer 2: depends on `wayline-kit` only. This first part moves the Node accounts service
//! as it is: the same SQLite file, password hashes, cookies, limits and answers, served at the
//! web app's `/api/account/*`. See `README.md` beside this file.

mod attempts;
mod config;
mod mangrove;
mod osm;
mod password;
mod picture;
mod review_key;
mod service;
mod store;
mod sync;
mod time;
mod v1;
mod web;

use std::sync::Arc;

use axum::Router;
use wayline_kit::{Module, Readiness, Shared};

pub use config::Config;
pub use mangrove::MangroveIdentities;
use osm::HttpOsmServer;
pub use osm::{BrowserOnly, CodeExchange, OsmFailure, OsmServer, OsmUser};
pub use service::{AccountView, OsmView, Refusal, Service};
pub use store::{
    AccountId, AccountStore, LinkOutcome, OsmLink, Picture, SqliteStore, StoreError, StoreResult,
    StoredAccount, StoredReviewKey, StoredSession,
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
        let identities = (!config.mangrove_url.is_empty())
            .then(|| {
                let upstream = shared.upstream("mangrove-identity", &config.http)?;
                anyhow::Ok(MangroveIdentities::new(upstream, &config.mangrove_url))
            })
            .transpose()?;
        let mut service = Service::new(store, osm, config).await?;
        if let Some(identities) = identities {
            service = service.with_identities(identities);
        }
        Ok(Self {
            service: Arc::new(service),
        })
    }

    fn routes(self: &Arc<Self>) -> Router {
        v1::router(Arc::clone(&self.service))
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

/// The v1 `/account` routes over any store and OpenStreetMap server, for tests and for
/// hosts that bring their own.
pub fn v1_router<S: AccountStore, O: OsmServer>(service: Arc<Service<S, O>>) -> Router {
    v1::router(service)
}

/// This module's part of the OpenAPI description, merged into the server's.
pub fn openapi() -> utoipa::openapi::OpenApi {
    use utoipa::OpenApi as _;

    #[derive(utoipa::OpenApi)]
    #[openapi(
        paths(
            v1::get_account,
            v1::create_account,
            v1::update_account,
            v1::delete_account,
            v1::create_session,
            v1::delete_current_session,
            v1::change_password,
            v1::osm_sign_in,
            v1::unlink_osm,
            v1::set_picture,
            v1::get_picture_image,
            v1::upload_picture,
            v1::get_review_keys,
            v1::add_review_key,
            v1::use_review_key,
            v1::retire_review_key,
            v1::reviewer_pictures,
            v1::reviewer_picture,
            v1::get_devices,
            v1::delete_device,
            sync::get_sync_key,
            sync::get_changes,
            sync::post_changes,
            sync::get_privacy,
            sync::put_privacy,
            sync::post_passkey,
            sync::delete_privacy,
        ),
        components(schemas(
            wayline_model::Account,
            wayline_model::AccountDevice,
            wayline_model::AccountDevices,
            wayline_model::AccountOsm,
            wayline_model::AccountPicture,
            wayline_model::PictureSource,
            wayline_model::AccountState,
            wayline_model::AddReviewKeyRequest,
            wayline_model::ReviewJwk,
            wayline_model::ReviewKey,
            wayline_model::ReviewKeys,
            wayline_model::ReviewerPicture,
            wayline_model::ReviewerPictures,
            wayline_model::ReviewerPicturesRequest,
            wayline_model::ChangePasswordRequest,
            wayline_model::DeleteAccountRequest,
            wayline_model::OsmSignInRequest,
            wayline_model::OsmSignInResponse,
            wayline_model::RegisterAccountRequest,
            wayline_model::SetCredentialsRequest,
            wayline_model::SetPictureRequest,
            wayline_model::SignInRequest,
            wayline_model::SyncChange,
            wayline_model::SyncChangeInput,
            wayline_model::SyncChanges,
            wayline_model::SyncChangesRequest,
            wayline_model::SyncKey,
            wayline_model::SyncKeyHolder,
            wayline_model::SyncKeyReturn,
            wayline_model::SyncPasskey,
            wayline_model::SyncPrivacy,
        )),
        tags((name = "accounts", description = "Wayline accounts, sessions and OpenStreetMap linking")),
    )]
    struct Doc;

    Doc::openapi()
}
