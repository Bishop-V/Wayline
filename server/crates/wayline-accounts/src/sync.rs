//! Synced saved places and lists, under `/api/wayline/v1/sync/changes`, and the key devices
//! encrypt them with, under `/api/wayline/v1/account/sync-key`.
//!
//! Devices encrypt every item before it leaves them and name it with an id they derive from the
//! key, so the server keeps only ciphertext it can't place. By default the server also keeps the
//! key, so a new device gets the lists back after sign-in; that means the server's operator could
//! read them, as the accounts design says. The change log is per account: each stored change
//! takes the next point in it, and an item keeps only its newest change.

use std::sync::Arc;

use axum::{
    body::{Body, to_bytes},
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::Response,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use utoipa::IntoParams;
use wayline_kit::ApiProblem;
use wayline_model::{
    Problem, ProblemKind, SyncChange, SyncChanges, SyncChangesRequest, SyncKey, SyncKeyHolder,
    SyncKeyReturn, SyncPasskey, SyncPrivacy,
};

use crate::{
    osm::OsmServer,
    service::{Refusal, Service, Session},
    store::{AccountStore, SyncStored},
    time::now_ms,
    v1::{problem_from_refusal, reject_cross_site, require_json, send_json, session_for},
};

/// The most changes one request may carry.
pub(crate) const MAX_CHANGES: usize = 500;
/// The most items an account may hold. A person with many lists and places stays well under it.
pub(crate) const MAX_ITEMS: i64 = 20_000;
/// The longest encrypted item, in base64url characters: about 12 KB of ciphertext.
pub(crate) const MAX_ITEM_CHARS: usize = 16_384;
/// The largest request body for sending changes.
const BODY_LIMIT: usize = 2 * 1024 * 1024;
/// The most changes one answer carries.
const PAGE: i64 = 500;

async fn signed_in<S: AccountStore, O: OsmServer>(
    service: &Service<S, O>,
    headers: &HeaderMap,
) -> Result<Session, ApiProblem> {
    session_for(service, headers)
        .await
        .map_err(problem_from_refusal)?
        .ok_or_else(|| problem_from_refusal(Refusal::new(401, "Sign in first.")))
}

fn invalid(detail: &'static str) -> ApiProblem {
    ApiProblem(Problem::of(ProblemKind::InvalidRequest).with_detail(detail))
}

fn valid_item(item: &str) -> bool {
    (1..=64).contains(&item.len())
        && item
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn valid_data(data: &str) -> bool {
    !data.is_empty() && data.len() <= MAX_ITEM_CHARS && URL_SAFE_NO_PAD.decode(data).is_ok()
}

/// Read the key synced items are encrypted with
///
/// Gives a signed-in device the account's sync key, making one the first time. Devices encrypt
/// each saved place and list with it (AES-256-GCM) before sending them, and decrypt what they
/// fetch. The server holds the key, so its operator could read synced lists.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/account/sync-key",
    tag = "accounts",
    responses(
        (status = 200, description = "The account's sync key", body = SyncKey),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "Private sync is on, so the server holds no key", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get_sync_key<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    let session = signed_in(&service, &headers).await?;
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| problem_from_refusal(Refusal::went_wrong(500)))?;
    let Some(key) = service
        .store()
        .sync_key(session.account_id, &URL_SAFE_NO_PAD.encode(bytes), now_ms())
        .await
        .map_err(|error| problem_from_refusal(error.into()))?
    else {
        return Err(problem_from_refusal(Refusal::new(
            409,
            "Private sync is on, so this server holds no key. Unlock it with a passkey.",
        )));
    };
    send_json(
        StatusCode::OK,
        &SyncKey {
            key,
            holder: SyncKeyHolder::Server,
        },
        None,
    )
}

/// Where to start reading the change log.
#[derive(Debug, Deserialize, IntoParams)]
pub(crate) struct Since {
    /// The `latest` from the last answer, or 0 for everything.
    #[serde(default)]
    since: i64,
}

/// Read synced changes
///
/// The account's items whose newest change came after `since`, oldest first, each once. A removed
/// item comes with `data` set to `null`. When `more` is true, ask again with `since` set to
/// `latest`.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/sync/changes",
    tag = "accounts",
    params(Since),
    responses(
        (status = 200, description = "The changes after `since`", body = SyncChanges),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get_changes<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    Query(Since { since }): Query<Since>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    let session = signed_in(&service, &headers).await?;
    let (items, newest) = service
        .store()
        .sync_changes(session.account_id, since.max(0), PAGE + 1)
        .await
        .map_err(|error| problem_from_refusal(error.into()))?;
    let more = items.len() > usize::try_from(PAGE).unwrap_or(usize::MAX);
    let changes: Vec<SyncChange> = items
        .into_iter()
        .take(usize::try_from(PAGE).unwrap_or(usize::MAX))
        .map(|item| SyncChange {
            item: item.item,
            seq: item.seq,
            data: item.data,
        })
        .collect();
    let latest = if more {
        changes.last().map_or(since, |change| change.seq)
    } else {
        newest.max(since.max(0))
    };
    send_json(
        StatusCode::OK,
        &SyncChanges {
            changes,
            latest,
            more,
        },
        None,
    )
}

/// Send synced changes
///
/// Stores the changes in order, each at the next point in the account's change log. The newest
/// change to an item wins. Every item must already be encrypted on the device. Answers with the
/// change log from `since`, so the device learns what other devices sent in the same request.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/sync/changes",
    tag = "accounts",
    params(Since),
    request_body = SyncChangesRequest,
    responses(
        (status = 200, description = "The changes after `since`, these included", body = SyncChanges),
        (status = 400, description = "A change could not be read", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "The account would hold too many items", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "Request body too large", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn post_changes<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    since: Query<Since>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    require_json(&headers)?;
    let session = signed_in(&service, &headers).await?;
    let bytes = to_bytes(body, BODY_LIMIT).await.map_err(|_| {
        ApiProblem(Problem::of(ProblemKind::TooLarge).with_detail("That request is too large."))
    })?;
    let request: SyncChangesRequest =
        serde_json::from_slice(&bytes).map_err(|_| invalid("That request could not be read."))?;
    if request.changes.len() > MAX_CHANGES {
        return Err(invalid("Send at most 500 changes at a time."));
    }
    let mut changes = Vec::with_capacity(request.changes.len());
    for change in request.changes {
        if !valid_item(&change.item) {
            return Err(invalid(
                "An item id must be 1 to 64 letters, digits, - or _.",
            ));
        }
        if change.data.as_deref().is_some_and(|data| !valid_data(data)) {
            return Err(invalid(
                "An item must be base64url and at most 16,384 characters.",
            ));
        }
        changes.push((change.item, change.data));
    }
    if !changes.is_empty() {
        let stored = service
            .store()
            .put_sync_changes(session.account_id, &changes, MAX_ITEMS, now_ms())
            .await
            .map_err(|error| problem_from_refusal(error.into()))?;
        if stored == SyncStored::Full {
            return Err(problem_from_refusal(Refusal::new(
                409,
                "This account can sync at most 20,000 saved places and lists.",
            )));
        }
    }
    get_changes(State(service), since, headers).await
}

/// The longest passkey credential id or wrapped key taken, in base64url characters.
const MAX_PASSKEY_CHARS: usize = 1_400;

fn read_passkey(passkey: SyncPasskey) -> Result<(String, String), ApiProblem> {
    let ok = |value: &str| {
        !value.is_empty()
            && value.len() <= MAX_PASSKEY_CHARS
            && URL_SAFE_NO_PAD.decode(value).is_ok()
    };
    if !ok(&passkey.credential_id) || !ok(&passkey.wrapped) {
        return Err(invalid("A passkey's id and wrapped key must be base64url."));
    }
    Ok((passkey.credential_id, passkey.wrapped))
}

async fn read_body<T: serde::de::DeserializeOwned>(
    headers: &HeaderMap,
    body: Body,
) -> Result<T, ApiProblem> {
    require_json(headers)?;
    let bytes = to_bytes(body, 16_384).await.map_err(|_| {
        ApiProblem(Problem::of(ProblemKind::TooLarge).with_detail("That request is too large."))
    })?;
    serde_json::from_slice(&bytes).map_err(|_| invalid("That request could not be read."))
}

async fn privacy_answer<S: AccountStore, O: OsmServer>(
    service: &Service<S, O>,
    session: &Session,
) -> Result<Response, ApiProblem> {
    let (private, passkeys) = service
        .store()
        .sync_privacy(session.account_id)
        .await
        .map_err(|error| problem_from_refusal(error.into()))?;
    let passkeys = passkeys
        .into_iter()
        .map(|(credential_id, wrapped)| SyncPasskey {
            credential_id,
            wrapped,
        })
        .collect();
    send_json(StatusCode::OK, &SyncPrivacy { private, passkeys }, None)
}

/// Read whether private sync is on
///
/// While private sync is on, only the person's devices hold the sync key, and each passkey listed
/// keeps a copy of it that only that passkey can open.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/account/sync-privacy",
    tag = "accounts",
    responses(
        (status = 200, description = "Whether private sync is on, with its passkeys", body = SyncPrivacy),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get_privacy<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    let session = signed_in(&service, &headers).await?;
    privacy_answer(&service, &session).await
}

/// Turn private sync on
///
/// The server forgets its sync key and removes every synced item, as they were encrypted with a key it
/// held. The device that turns it on chose a new key, keeps it encrypted with the passkey given here,
/// and sends its lists again under that key. The server can't open the passkey's copy.
#[utoipa::path(
    put,
    path = "/api/wayline/v1/account/sync-privacy",
    tag = "accounts",
    request_body = SyncPasskey,
    responses(
        (status = 200, description = "Private sync is on", body = SyncPrivacy),
        (status = 400, description = "The passkey could not be read", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn put_privacy<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    reject_cross_site(&headers)?;
    let passkey = read_passkey(read_body(&headers, body).await?)?;
    let session = signed_in(&service, &headers).await?;
    service
        .store()
        .go_private(session.account_id, (&passkey.0, &passkey.1), now_ms())
        .await
        .map_err(|error| problem_from_refusal(error.into()))?;
    privacy_answer(&service, &session).await
}

/// Add a passkey to private sync
///
/// Lets another passkey, such as one in a different passkey manager, unlock private sync. The device
/// already holds the key and sends it encrypted for the new passkey.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/account/sync-privacy/passkeys",
    tag = "accounts",
    request_body = SyncPasskey,
    responses(
        (status = 200, description = "The passkey can unlock private sync", body = SyncPrivacy),
        (status = 400, description = "The passkey could not be read", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "Private sync is off", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn post_passkey<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    reject_cross_site(&headers)?;
    let passkey = read_passkey(read_body(&headers, body).await?)?;
    let session = signed_in(&service, &headers).await?;
    let added = service
        .store()
        .add_sync_passkey(session.account_id, (&passkey.0, &passkey.1), now_ms())
        .await
        .map_err(|error| problem_from_refusal(error.into()))?;
    if !added {
        return Err(problem_from_refusal(Refusal::new(
            409,
            "Private sync is off.",
        )));
    }
    privacy_answer(&service, &session).await
}

/// Turn private sync off
///
/// The device hands the sync key back, so the server holds it again and forgets the passkeys. From then
/// on whoever runs the server could read the synced lists.
#[utoipa::path(
    delete,
    path = "/api/wayline/v1/account/sync-privacy",
    tag = "accounts",
    request_body = SyncKeyReturn,
    responses(
        (status = 200, description = "Private sync is off", body = SyncPrivacy),
        (status = 400, description = "The key could not be read", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn delete_privacy<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    reject_cross_site(&headers)?;
    let request: SyncKeyReturn = read_body(&headers, body).await?;
    let key_ok = URL_SAFE_NO_PAD
        .decode(&request.key)
        .is_ok_and(|bytes| bytes.len() == 32);
    if !key_ok {
        return Err(invalid("The key must be 32 bytes, base64url."));
    }
    let session = signed_in(&service, &headers).await?;
    service
        .store()
        .go_server_held(session.account_id, &request.key, now_ms())
        .await
        .map_err(|error| problem_from_refusal(error.into()))?;
    privacy_answer(&service, &session).await
}
