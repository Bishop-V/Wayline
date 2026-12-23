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
};

use crate::{
    osm::OsmServer,
    service::{Refusal, Service, Session},
    store::{AccountStore, SyncStored},
    time::now_ms,
    v1::{problem_from_refusal, require_json, send_json, session_for},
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
    ),
)]
pub(crate) async fn get_sync_key<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    let session = signed_in(&service, &headers).await?;
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| problem_from_refusal(Refusal::went_wrong(500)))?;
    let key = service
        .store()
        .sync_key(session.account_id, &URL_SAFE_NO_PAD.encode(bytes), now_ms())
        .await
        .map_err(|error| problem_from_refusal(error.into()))?;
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
