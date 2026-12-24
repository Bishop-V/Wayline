//! The versioned accounts API under `/api/wayline/v1/account`.
//!
//! Shares the same [`Service`], store, scrypt hashes, limits and cookie name as the legacy
//! `/api/account/*` routes, while using `snake_case` types from `wayline-model`, RFC 9457
//! problem responses, and the configured public path on cookies so endpoints under both
//! `/account` and `/account/sessions` receive the session cookie.

use std::{
    net::{IpAddr, Ipv4Addr},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

use axum::{
    Extension, Router,
    body::{Body, to_bytes},
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
use wayline_kit::{ApiProblem, Visitor};
use wayline_model::{
    Account, AccountDevice, AccountDevices, AccountOsm, AccountPicture, AccountState,
    AddReviewKeyRequest, ChangePasswordRequest, DeleteAccountRequest, OsmSignInRequest,
    OsmSignInResponse, PictureSource, Problem, ProblemKind, RegisterAccountRequest, ReviewKeys,
    ReviewerPicture, ReviewerPictures, ReviewerPicturesRequest, SetCredentialsRequest,
    SetPictureRequest, SignInRequest,
};

use crate::{
    attempts::visitor_key,
    osm::OsmServer,
    service::{CookieChange, DEVICE_ID_LENGTH, Refusal, SESSION_DAYS, Service, Session},
    store::AccountStore,
};

const COOKIE_NAME: &str = "wayline_session";
/// Request bodies larger than this are refused, matching the legacy routes.
const BODY_LIMIT: usize = 16_384;

static MISSING_VISITOR_LOGGED: AtomicBool = AtomicBool::new(false);

/// The v1 routes mounted under `/api/wayline/v1`.
pub(crate) fn router<S: AccountStore, O: OsmServer>(service: Arc<Service<S, O>>) -> Router {
    Router::new()
        .route(
            "/account",
            get(get_account::<S, O>)
                .post(create_account::<S, O>)
                .patch(update_account::<S, O>)
                .delete(delete_account::<S, O>),
        )
        .route("/account/sessions", post(create_session::<S, O>))
        .route(
            "/account/sessions/current",
            delete(delete_current_session::<S, O>),
        )
        .route("/account/password", post(change_password::<S, O>))
        .route("/account/picture", put(set_picture::<S, O>))
        .route(
            "/account/picture/image",
            get(get_picture_image::<S, O>).put(upload_picture::<S, O>),
        )
        .route(
            "/account/review-key",
            get(get_review_keys::<S, O>)
                .post(add_review_key::<S, O>)
                .put(use_review_key::<S, O>)
                .delete(retire_review_key::<S, O>),
        )
        .route("/reviewers/pictures", post(reviewer_pictures::<S, O>))
        .route("/reviewers/picture", get(reviewer_picture::<S, O>))
        .route(
            "/account/osm",
            post(osm_sign_in::<S, O>).delete(unlink_osm::<S, O>),
        )
        .route("/account/devices", get(get_devices::<S, O>))
        .route("/account/devices/{id}", delete(delete_device::<S, O>))
        .route("/account/sync-key", get(crate::sync::get_sync_key::<S, O>))
        .route(
            "/account/sync-privacy",
            get(crate::sync::get_privacy::<S, O>)
                .put(crate::sync::put_privacy::<S, O>)
                .delete(crate::sync::delete_privacy::<S, O>),
        )
        .route(
            "/account/sync-privacy/passkeys",
            post(crate::sync::post_passkey::<S, O>),
        )
        .route(
            "/sync/changes",
            get(crate::sync::get_changes::<S, O>).post(crate::sync::post_changes::<S, O>),
        )
        .with_state(service)
}

/// Every session cookie the browser sent. A browser can send more than one with this name, each set for a
/// different path (an older server set it on a narrower path), longest path first, so the first isn't always
/// the live one.
fn read_cookies(headers: &HeaderMap) -> Vec<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|part| {
            let (key, value) = part.trim().split_once('=')?;
            (key == COOKIE_NAME).then(|| value.to_owned())
        })
        .take(4)
        .collect()
}

/// The request's session: a device's token sent as `Authorization: Bearer`, or else the browser's
/// session cookie. A request with a token that doesn't work is signed out; it doesn't fall back to
/// a cookie.
pub(crate) async fn session_for<S: AccountStore, O: OsmServer>(
    service: &Service<S, O>,
    headers: &HeaderMap,
) -> Result<Option<Session>, Refusal> {
    if let Some(value) = headers.get(header::AUTHORIZATION) {
        let token = value
            .to_str()
            .ok()
            .and_then(|value| value.strip_prefix("Bearer "))
            .map(str::trim)
            .unwrap_or_default();
        return service.device_session(token).await;
    }
    service.session_from(&read_cookies(headers)).await
}

/// A device name from a sign-in request: trimmed, 1 to 64 characters, none of them control
/// characters.
fn device_name(name: Option<&str>) -> Result<Option<String>, ApiProblem> {
    let Some(name) = name else { return Ok(None) };
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 || name.chars().any(char::is_control) {
        return Err(ApiProblem(
            Problem::of(ProblemKind::InvalidRequest)
                .with_detail("Give the device a name of 1 to 64 characters."),
        ));
    }
    Ok(Some(name.to_owned()))
}

fn cookie_header(change: &CookieChange, secure: bool, cookie_path: &str) -> Option<HeaderValue> {
    let (token, max_age) = match change {
        CookieChange::Keep => return None,
        CookieChange::Set(token) => (token.as_str(), SESSION_DAYS * 86_400),
        CookieChange::Clear => ("", 0),
    };
    let mut cookie = format!(
        "{COOKIE_NAME}={token}; Path={cookie_path}; Max-Age={max_age}; HttpOnly; SameSite=Lax"
    );
    if secure {
        cookie.push_str("; Secure");
    }
    HeaderValue::from_str(&cookie).ok()
}

fn visitor_of(visitor: Option<Extension<Visitor>>) -> IpAddr {
    match visitor {
        Some(Extension(visitor)) => visitor_key(*visitor.0.expose()),
        None => {
            if !MISSING_VISITOR_LOGGED.swap(true, Ordering::Relaxed) {
                tracing::warn!("account requests carry no visitor address; limits are shared");
            }
            IpAddr::V4(Ipv4Addr::UNSPECIFIED)
        }
    }
}

pub(crate) fn problem_from_refusal(refusal: Refusal) -> ApiProblem {
    let kind = match refusal.status {
        400 => ProblemKind::InvalidRequest,
        401 => ProblemKind::Unauthorized,
        403 => ProblemKind::Forbidden,
        404 => ProblemKind::NotFound,
        409 => ProblemKind::Conflict,
        413 => ProblemKind::TooLarge,
        429 => ProblemKind::RateLimited,
        502 => ProblemKind::UpstreamUnavailable,
        _ => return ApiProblem(Problem::of(ProblemKind::Internal)),
    };
    ApiProblem(Problem::of(kind).with_detail(refusal.message.into_owned()))
}

pub(crate) fn reject_cross_site(headers: &HeaderMap) -> Result<(), ApiProblem> {
    let cross_site = headers
        .get("sec-fetch-site")
        .is_some_and(|value| value.as_bytes() == b"cross-site");
    if cross_site {
        return Err(ApiProblem(
            Problem::of(ProblemKind::Forbidden).with_detail("That request was refused."),
        ));
    }
    Ok(())
}

fn is_json_content_type(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"))
}

pub(crate) fn require_json(headers: &HeaderMap) -> Result<(), ApiProblem> {
    reject_cross_site(headers)?;
    if !is_json_content_type(headers) {
        return Err(ApiProblem(
            Problem::of(ProblemKind::Forbidden).with_detail("That request was refused."),
        ));
    }
    Ok(())
}

async fn read_json<T: DeserializeOwned>(headers: &HeaderMap, body: Body) -> Result<T, ApiProblem> {
    require_json(headers)?;
    let bytes = to_bytes(body, BODY_LIMIT).await.map_err(|_| {
        ApiProblem(Problem::of(ProblemKind::TooLarge).with_detail("That request is too large."))
    })?;
    serde_json::from_slice(&bytes).map_err(|_| {
        ApiProblem(
            Problem::of(ProblemKind::InvalidRequest).with_detail("That request could not be read."),
        )
    })
}

async fn read_optional_json<T: DeserializeOwned + Default>(
    headers: &HeaderMap,
    body: Body,
) -> Result<T, ApiProblem> {
    reject_cross_site(headers)?;
    let bytes = to_bytes(body, BODY_LIMIT).await.map_err(|_| {
        ApiProblem(Problem::of(ProblemKind::TooLarge).with_detail("That request is too large."))
    })?;
    if bytes.is_empty() {
        return Ok(T::default());
    }
    if !is_json_content_type(headers) {
        return Err(ApiProblem(
            Problem::of(ProblemKind::Forbidden).with_detail("That request was refused."),
        ));
    }
    serde_json::from_slice(&bytes).map_err(|_| {
        ApiProblem(
            Problem::of(ProblemKind::InvalidRequest).with_detail("That request could not be read."),
        )
    })
}

pub(crate) fn send_json<T: serde::Serialize>(
    status: StatusCode,
    value: &T,
    cookie: Option<HeaderValue>,
) -> Result<Response, ApiProblem> {
    let body =
        serde_json::to_string(value).map_err(|_| ApiProblem(Problem::of(ProblemKind::Internal)))?;
    let mut response = (status, body).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Some(cookie) = cookie {
        headers.insert(header::SET_COOKIE, cookie);
    }
    Ok(response)
}

fn map_account_osm(value: &Value) -> Option<AccountOsm> {
    let id = value.get("id")?.as_i64()?;
    let name = value.get("name")?.as_str()?.to_owned();
    Some(AccountOsm { id, name })
}

fn map_account(value: &Value) -> Option<Account> {
    if value.is_null() {
        return None;
    }
    let id = value.get("id")?.as_i64()?;
    let username = value
        .get("username")
        .and_then(|v| v.as_str())
        .map(str::to_owned);
    let has_password = value.get("hasPassword")?.as_bool()?;
    let osm = value.get("osm").and_then(map_account_osm);
    let created_at = value.get("createdAt")?.as_str()?.to_owned();
    let picture_source = match value.get("picture").and_then(Value::as_str) {
        Some("osm") => PictureSource::Osm,
        Some("upload") => PictureSource::Upload,
        _ => PictureSource::Letter,
    };
    let picture = if picture_source == PictureSource::Osm {
        AccountPicture::Osm
    } else {
        AccountPicture::Letter
    };
    let picture_version = value.get("pictureVersion").and_then(Value::as_i64);
    Some(Account {
        id,
        username,
        has_password,
        osm,
        created_at,
        picture,
        picture_source,
        picture_version,
    })
}

fn map_account_state(body: &Value) -> Result<AccountState, ApiProblem> {
    let field = body
        .get("account")
        .ok_or_else(|| ApiProblem(Problem::of(ProblemKind::Internal)))?;
    let account = if field.is_null() {
        None
    } else {
        Some(map_account(field).ok_or_else(|| ApiProblem(Problem::of(ProblemKind::Internal)))?)
    };
    Ok(AccountState::of(account))
}

fn map_osm_response(body: &Value) -> Result<OsmSignInResponse, ApiProblem> {
    let token = body
        .get("token")
        .and_then(|v| v.as_str())
        .map(str::to_owned)
        .ok_or_else(|| ApiProblem(Problem::of(ProblemKind::Internal)))?;
    let user = body
        .get("user")
        .and_then(map_account_osm)
        .ok_or_else(|| ApiProblem(Problem::of(ProblemKind::Internal)))?;
    let account = match body.get("account") {
        Some(v) if !v.is_null() => {
            Some(map_account(v).ok_or_else(|| ApiProblem(Problem::of(ProblemKind::Internal)))?)
        }
        _ => None,
    };
    let link_error = body
        .get("linkError")
        .and_then(|v| v.as_str())
        .map(str::to_owned);
    Ok(OsmSignInResponse {
        token,
        user,
        account,
        link_error,
        device_token: None,
    })
}

fn json_map(pairs: impl IntoIterator<Item = (&'static str, Value)>) -> Map<String, Value> {
    pairs.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()
}

/// Read the current account
///
/// Returns the signed-in account, or `{"account": null}` when signed out. Never cached.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/account",
    tag = "accounts",
    responses(
        (status = 200, description = "The current account, or null", body = AccountState),
        (status = 500, description = "Internal server error", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get_account<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let extended = match session.as_ref() {
        Some(session) => service
            .extend(session)
            .await
            .map_err(problem_from_refusal)?,
        None => CookieChange::Keep,
    };
    let answer = service
        .me(session.as_ref())
        .await
        .map_err(problem_from_refusal)?;
    let state = map_account_state(&answer.body)?;
    send_json(
        StatusCode::OK,
        &state,
        cookie_header(&extended, service.secure_cookies(), service.cookie_path()),
    )
}

/// Create a username-and-password account
///
/// Creates a new Wayline account and sets the session cookie.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/account",
    tag = "accounts",
    request_body = RegisterAccountRequest,
    responses(
        (status = 201, description = "The new account", body = AccountState),
        (status = 400, description = "Invalid username or password", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "Already signed in or username taken", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "Request body too large", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "Too many new accounts from this address", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn create_account<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    visitor: Option<Extension<Visitor>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    let visitor = visitor_of(visitor);
    let req: RegisterAccountRequest = read_json(&headers, body).await?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let fields = json_map([
        ("username", Value::String(req.username)),
        ("password", Value::String(req.password)),
    ]);
    let answer = service
        .register(session.as_ref(), visitor, &fields)
        .await
        .map_err(problem_from_refusal)?;
    let state = map_account_state(&answer.body)?;
    send_json(
        StatusCode::CREATED,
        &state,
        cookie_header(
            &answer.cookie,
            service.secure_cookies(),
            service.cookie_path(),
        ),
    )
}

/// Add a username and password to an OpenStreetMap-only account
///
/// Turns the signed-in OpenStreetMap-only account into a full account while keeping
/// OpenStreetMap linked.
#[utoipa::path(
    patch,
    path = "/api/wayline/v1/account",
    tag = "accounts",
    request_body = SetCredentialsRequest,
    responses(
        (status = 200, description = "The updated account", body = AccountState),
        (status = 400, description = "Invalid username or password", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "Account already has a username or username is taken", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "Request body too large", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn update_account<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    let req: SetCredentialsRequest = read_json(&headers, body).await?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let fields = json_map([
        ("username", Value::String(req.username)),
        ("password", Value::String(req.password)),
    ]);
    let answer = service
        .credentials(session.as_ref(), &fields)
        .await
        .map_err(problem_from_refusal)?;
    let state = map_account_state(&answer.body)?;
    send_json(
        StatusCode::OK,
        &state,
        cookie_header(
            &answer.cookie,
            service.secure_cookies(),
            service.cookie_path(),
        ),
    )
}

/// Delete the signed-in account
///
/// Removes the account, any linked OpenStreetMap identity and all sessions, and clears the
/// session cookie. Accounts with a password must send it in the JSON body; OpenStreetMap-only
/// accounts may send an empty body.
#[utoipa::path(
    delete,
    path = "/api/wayline/v1/account",
    tag = "accounts",
    request_body(
        content = Option<DeleteAccountRequest>,
        description = "Current password for password accounts; optional for OpenStreetMap-only accounts",
    ),
    responses(
        (status = 200, description = "Account deleted", body = AccountState),
        (status = 400, description = "Malformed JSON body", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Wrong password or cross-site request", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "Request body too large", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "Too many attempts", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn delete_account<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    visitor: Option<Extension<Visitor>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    let visitor = visitor_of(visitor);
    let req: DeleteAccountRequest = read_optional_json(&headers, body).await?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let fields = json_map([("password", Value::String(req.password.unwrap_or_default()))]);
    let answer = service
        .delete(session.as_ref(), visitor, &fields)
        .await
        .map_err(problem_from_refusal)?;
    let state = map_account_state(&answer.body)?;
    send_json(
        StatusCode::OK,
        &state,
        cookie_header(
            &answer.cookie,
            service.secure_cookies(),
            service.cookie_path(),
        ),
    )
}

/// Sign in with a username and password
///
/// Starts a new browser session and sets the HttpOnly session cookie.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/account/sessions",
    tag = "accounts",
    request_body = SignInRequest,
    responses(
        (status = 200, description = "Signed in", body = AccountState),
        (status = 400, description = "Malformed JSON body", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Username and password do not match", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "Request body too large", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "Too many sign-in attempts", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn create_session<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    visitor: Option<Extension<Visitor>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    let visitor = visitor_of(visitor);
    let req: SignInRequest = read_json(&headers, body).await?;
    let device = device_name(req.device_name.as_deref())?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let fields = json_map([
        ("username", Value::String(req.username)),
        ("password", Value::String(req.password)),
    ]);
    let answer = service
        .sign_in(session.as_ref(), visitor, &fields)
        .await
        .map_err(problem_from_refusal)?;
    let mut state = map_account_state(&answer.body)?;
    if let Some(name) = device {
        state.device_token = Some(
            service
                .make_device(&answer.cookie, &name)
                .await
                .map_err(problem_from_refusal)?,
        );
        return send_json(StatusCode::OK, &state, None);
    }
    send_json(
        StatusCode::OK,
        &state,
        cookie_header(
            &answer.cookie,
            service.secure_cookies(),
            service.cookie_path(),
        ),
    )
}

/// Sign out of the current browser session
///
/// Ends the current session on the server and clears the session cookie.
#[utoipa::path(
    delete,
    path = "/api/wayline/v1/account/sessions/current",
    tag = "accounts",
    responses(
        (status = 200, description = "Signed out", body = AccountState),
        (status = 403, description = "Cross-site request refused", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn delete_current_session<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    reject_cross_site(&headers)?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let answer = service
        .sign_out(session.as_ref())
        .await
        .map_err(problem_from_refusal)?;
    let state = map_account_state(&answer.body)?;
    send_json(
        StatusCode::OK,
        &state,
        cookie_header(
            &answer.cookie,
            service.secure_cookies(),
            service.cookie_path(),
        ),
    )
}

/// Change the account password
///
/// Updates the password and signs out the account's other browser sessions.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/account/password",
    tag = "accounts",
    request_body = ChangePasswordRequest,
    responses(
        (status = 200, description = "Password updated", body = AccountState),
        (status = 400, description = "Account has no password yet or invalid new password", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Wrong current password or request refused", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "Request body too large", body = Problem, content_type = "application/problem+json"),
        (status = 429, description = "Too many attempts", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn change_password<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    visitor: Option<Extension<Visitor>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    let visitor = visitor_of(visitor);
    let req: ChangePasswordRequest = read_json(&headers, body).await?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let fields = json_map([
        ("current", Value::String(req.current)),
        ("password", Value::String(req.password)),
    ]);
    let answer = service
        .password(session.as_ref(), visitor, &fields)
        .await
        .map_err(problem_from_refusal)?;
    let state = map_account_state(&answer.body)?;
    send_json(
        StatusCode::OK,
        &state,
        cookie_header(
            &answer.cookie,
            service.secure_cookies(),
            service.cookie_path(),
        ),
    )
}

/// Finish an OpenStreetMap sign-in or link OpenStreetMap
///
/// Exchanges the PKCE authorization code with OpenStreetMap, returns the OpenStreetMap access
/// token for editing (never stored on the server), and signs in or links the Wayline account.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/account/osm",
    tag = "accounts",
    request_body = OsmSignInRequest,
    responses(
        (status = 200, description = "OpenStreetMap sign-in completed", body = OsmSignInResponse),
        (status = 400, description = "Invalid sign-in request or unsupported OpenStreetMap server", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "Request body too large", body = Problem, content_type = "application/problem+json"),
        (status = 503, description = "OpenStreetMap could not complete the sign-in", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn osm_sign_in<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    let req: OsmSignInRequest = read_json(&headers, body).await?;
    let device = device_name(req.device_name.as_deref())?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let fields = json_map([
        ("server", Value::String(req.server)),
        ("code", Value::String(req.code)),
        ("verifier", Value::String(req.verifier)),
        ("redirectUri", Value::String(req.redirect_uri)),
        ("link", Value::Bool(req.link)),
    ]);
    let answer = service
        .osm(session.as_ref(), &fields)
        .await
        .map_err(problem_from_refusal)?;
    let mut response = map_osm_response(&answer.body)?;
    // A sign-in that started a session gives the device its token instead of a cookie. Linking
    // to an account that is already signed in starts none.
    if let (Some(name), CookieChange::Set(_)) = (device, &answer.cookie) {
        response.device_token = Some(
            service
                .make_device(&answer.cookie, &name)
                .await
                .map_err(problem_from_refusal)?,
        );
        return send_json(StatusCode::OK, &response, None);
    }
    send_json(
        StatusCode::OK,
        &response,
        cookie_header(
            &answer.cookie,
            service.secure_cookies(),
            service.cookie_path(),
        ),
    )
}

/// Unlink OpenStreetMap from the signed-in account
///
/// Requires the account to have a password so the owner can still sign in afterwards.
#[utoipa::path(
    delete,
    path = "/api/wayline/v1/account/osm",
    tag = "accounts",
    responses(
        (status = 200, description = "OpenStreetMap unlinked", body = AccountState),
        (status = 400, description = "Account has no password set", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Cross-site request refused", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn unlink_osm<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    reject_cross_site(&headers)?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let answer = service
        .unlink(session.as_ref())
        .await
        .map_err(problem_from_refusal)?;
    let state = map_account_state(&answer.body)?;
    send_json(
        StatusCode::OK,
        &state,
        cookie_header(
            &answer.cookie,
            service.secure_cookies(),
            service.cookie_path(),
        ),
    )
}

/// Choose the account's picture
///
/// Sets which picture the signed-in account shows: its letter, or a copy of the picture on its
/// linked OpenStreetMap profile, which the server fetches now. The letter keeps no picture, and
/// the account is shown to nobody but its owner. Uploads go to `PUT /account/picture/image`.
#[utoipa::path(
    put,
    path = "/api/wayline/v1/account/picture",
    tag = "accounts",
    request_body = SetPictureRequest,
    responses(
        (status = 200, description = "Picture chosen", body = AccountState),
        (status = 400, description = "Malformed body, `osm` without a linked OpenStreetMap account with no picture there, or a picture that can't be read", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "Request body too large", body = Problem, content_type = "application/problem+json"),
        (status = 502, description = "OpenStreetMap couldn't send the picture", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn set_picture<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    let req: SetPictureRequest = read_json(&headers, body).await?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let picture = match req.picture {
        AccountPicture::Letter => "letter",
        AccountPicture::Osm => "osm",
    };
    let fields = json_map([("picture", Value::String(picture.to_owned()))]);
    let answer = service
        .picture(session.as_ref(), &fields)
        .await
        .map_err(problem_from_refusal)?;
    let state = map_account_state(&answer.body)?;
    send_json(
        StatusCode::OK,
        &state,
        cookie_header(
            &answer.cookie,
            service.secure_cookies(),
            service.cookie_path(),
        ),
    )
}

/// Read the account's picture
///
/// The signed-in account's own picture, as the server's PNG copy. Nobody else's picture can be
/// read. `404` when the account shows its letter.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/account/picture/image",
    tag = "accounts",
    responses(
        (status = 200, description = "The picture", content_type = "image/png", body = Vec<u8>),
        (status = 304, description = "Unchanged since the `ETag` sent in `If-None-Match`"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "The account shows its letter", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get_picture_image<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    match service
        .picture_image(session.as_ref())
        .await
        .map_err(problem_from_refusal)?
    {
        Some((image, changed_at)) => Ok(crate::web::picture_response(image, changed_at, &headers)),
        None => Err(ApiProblem(Problem::of(ProblemKind::NotFound))),
    }
}

/// Upload a picture for the account
///
/// The body is the picture itself, sent as `image/png`, `image/jpeg`, `image/webp` or
/// `image/gif`, up to 5 MB. The server keeps only its own copy: turned upright, cropped square,
/// at most 256 pixels, as PNG, with none of the original's metadata.
#[utoipa::path(
    put,
    path = "/api/wayline/v1/account/picture/image",
    tag = "accounts",
    request_body(content = Vec<u8>, content_type = "image/png", description = "The picture: PNG, JPEG, WebP or GIF"),
    responses(
        (status = 200, description = "Picture stored", body = AccountState),
        (status = 400, description = "Not a picture that can be read", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be a picture type, from this site)", body = Problem, content_type = "application/problem+json"),
        (status = 413, description = "Larger than 5 MB", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn upload_picture<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    reject_cross_site(&headers)?;
    if !crate::web::is_picture_type(&headers) {
        return Err(ApiProblem(
            Problem::of(ProblemKind::Forbidden).with_detail("That request was refused."),
        ));
    }
    let bytes = to_bytes(body, crate::picture::MAX_PICTURE_BYTES + 1)
        .await
        .map_err(|_| {
            ApiProblem(
                Problem::of(ProblemKind::TooLarge).with_detail("Pictures can be up to 5 MB."),
            )
        })?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let answer = service
        .upload_picture(session.as_ref(), bytes.to_vec())
        .await
        .map_err(problem_from_refusal)?;
    let state = map_account_state(&answer.body)?;
    send_json(StatusCode::OK, &state, None)
}

/// The review keys in a service answer, in the v1 form.
fn map_review_keys(body: &Value) -> Result<ReviewKeys, ApiProblem> {
    let internal = || ApiProblem(Problem::of(ProblemKind::Internal));
    let key = |value: &Value| -> Result<wayline_model::ReviewKey, ApiProblem> {
        Ok(wayline_model::ReviewKey {
            key: serde_json::from_value(value["key"].clone()).map_err(|_| internal())?,
            public_key: value["publicKey"].as_str().ok_or_else(internal)?.to_owned(),
            added_at: value["addedAt"].as_str().ok_or_else(internal)?.to_owned(),
        })
    };
    Ok(ReviewKeys {
        current: match &body["current"] {
            Value::Null => None,
            value => Some(key(value)?),
        },
        old: body["old"]
            .as_array()
            .ok_or_else(internal)?
            .iter()
            .map(key)
            .collect::<Result<_, _>>()?,
    })
}

/// Read the account's review keys
///
/// The signed-in account's Mangrove review keys, for its own devices to sign reviews with.
/// Devices sign reviews themselves and send them straight to Mangrove; the server keeps the
/// keys but never signs with them, and gives them to nobody but the account's signed-in
/// devices. Never cached.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/account/review-key",
    tag = "accounts",
    responses(
        (status = 200, description = "The account's review keys", body = ReviewKeys),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get_review_keys<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let answer = service
        .review_keys(session.as_ref())
        .await
        .map_err(problem_from_refusal)?;
    send_json(StatusCode::OK, &map_review_keys(&answer.body)?, None)
}

/// Give the account its first review key
///
/// Sends a key the device just made, the first time the account writes a review. An account
/// that already has a key keeps it, and the answer carries that one, so two devices writing a
/// first review at once end up as the same reviewer. The key has to be a whole P-256 key pair:
/// holding its private half is what lets an account claim the reviewer, and only one account on
/// a server can.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/account/review-key",
    tag = "accounts",
    request_body = AddReviewKeyRequest,
    responses(
        (status = 200, description = "The account's review keys, with the one that signs new reviews", body = ReviewKeys),
        (status = 400, description = "Not a whole P-256 key pair", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "Another account on this server holds that reviewer", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn add_review_key<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    let req: AddReviewKeyRequest = read_json(&headers, body).await?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let key = serde_json::to_value(&req.key)
        .map_err(|_| ApiProblem(Problem::of(ProblemKind::Internal)))?;
    let answer = service
        .add_review_key(session.as_ref(), &json_map([("key", key)]))
        .await
        .map_err(problem_from_refusal)?;
    send_json(StatusCode::OK, &map_review_keys(&answer.body)?, None)
}

/// Use a Mangrove reviewer the person already has
///
/// Makes a key the person brings, from a Mangrove key file or MapComplete, the one that signs the
/// account's new reviews. The key it had before is kept, so its reviews can still be edited or
/// deleted, but they no longer count as this account's. The key has to be a whole P-256 key
/// pair, and only one account on a server can hold it.
#[utoipa::path(
    put,
    path = "/api/wayline/v1/account/review-key",
    tag = "accounts",
    request_body = AddReviewKeyRequest,
    responses(
        (status = 200, description = "The account's review keys, with this one signing new reviews", body = ReviewKeys),
        (status = 400, description = "Not a whole P-256 key pair", body = Problem, content_type = "application/problem+json"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
        (status = 409, description = "Another account on this server holds that reviewer", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn use_review_key<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    let req: AddReviewKeyRequest = read_json(&headers, body).await?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let key = serde_json::to_value(&req.key)
        .map_err(|_| ApiProblem(Problem::of(ProblemKind::Internal)))?;
    let answer = service
        .use_review_key(session.as_ref(), &json_map([("key", key)]))
        .await
        .map_err(problem_from_refusal)?;
    send_json(StatusCode::OK, &map_review_keys(&answer.body)?, None)
}

/// Stop using the current review key
///
/// The current key stops signing the account's new reviews. It is kept, so its reviews can
/// still be edited or deleted, and the account's next review makes a new key.
#[utoipa::path(
    delete,
    path = "/api/wayline/v1/account/review-key",
    tag = "accounts",
    responses(
        (status = 200, description = "The account's review keys, with none signing new reviews", body = ReviewKeys),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (from another site)", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn retire_review_key<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    reject_cross_site(&headers)?;
    service.sweep().await.map_err(problem_from_refusal)?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let answer = service
        .retire_review_key(session.as_ref())
        .await
        .map_err(problem_from_refusal)?;
    send_json(StatusCode::OK, &map_review_keys(&answer.body)?, None)
}

/// Which reviewers show a picture
///
/// Of the reviewers asked about, named by their public keys as reviews carry them, the ones that
/// are accounts on this server showing a picture: writing with their current review key, or with
/// a key Mangrove binds to the same identity as that key. An account's picture shows with its
/// reviews only once it has a review key, which the app tells people when they write a review,
/// bring a reviewer or link a Mangrove account. A signed-in request also learns which of the
/// reviewers are its own by way of that identity. When Mangrove can't be asked, only current
/// keys count.
#[utoipa::path(
    post,
    path = "/api/wayline/v1/reviewers/pictures",
    tag = "accounts",
    request_body = ReviewerPicturesRequest,
    responses(
        (status = 200, description = "The reviewers that show a picture", body = ReviewerPictures),
        (status = 400, description = "Malformed body, or more than 50 reviewers", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Request refused (must be JSON from this site)", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn reviewer_pictures<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, ApiProblem> {
    let req: ReviewerPicturesRequest = read_json(&headers, body).await?;
    let session = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?;
    let (found, own) = service
        .reviewer_pictures(session.as_ref(), &req.kids)
        .await
        .map_err(problem_from_refusal)?;
    let answer = ReviewerPictures {
        pictures: found
            .into_iter()
            .map(|(kid, version)| ReviewerPicture { kid, version })
            .collect(),
        own,
    };
    send_json(StatusCode::OK, &answer, None)
}

/// The reviewer a picture is asked for.
#[derive(serde::Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub(crate) struct ReviewerQuery {
    /// The reviewer's public key, as reviews name it (`kid`).
    kid: String,
}

/// A reviewer's picture
///
/// The picture shown with the reviews of the account on this server whose current review key
/// this is, or is linked to on Mangrove, as PNG. `404` for any other reviewer.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/reviewers/picture",
    tag = "accounts",
    params(ReviewerQuery),
    responses(
        (status = 200, description = "The picture", content_type = "image/png", body = Vec<u8>),
        (status = 304, description = "Unchanged since the `ETag` sent in `If-None-Match`"),
        (status = 404, description = "No picture for this reviewer", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn reviewer_picture<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    axum::extract::Query(query): axum::extract::Query<ReviewerQuery>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    match service
        .reviewer_picture(&query.kid)
        .await
        .map_err(problem_from_refusal)?
    {
        // Kept a few minutes, so a picture that stops showing leaves caches soon after.
        Some((image, changed_at)) => Ok(crate::web::image_response(
            image,
            changed_at,
            &headers,
            "public, max-age=300",
        )),
        None => Err(ApiProblem(Problem::of(ProblemKind::NotFound))),
    }
}

/// List the account's signed-in devices
///
/// The phones and other devices signed in with their own tokens, newest first. Browsers signed in
/// with a cookie aren't listed.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/account/devices",
    tag = "accounts",
    responses(
        (status = 200, description = "The account's devices", body = AccountDevices),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn get_devices<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    let Some(session) = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?
    else {
        return Err(problem_from_refusal(Refusal::new(401, "Sign in first.")));
    };
    let devices = service
        .devices(&session)
        .await
        .map_err(problem_from_refusal)?
        .into_iter()
        .map(|device| AccountDevice {
            id: device.hash.chars().take(DEVICE_ID_LENGTH).collect(),
            current: device.hash == session.hash,
            name: device.name,
            signed_in_at: crate::time::iso(device.created_at),
            expires_at: crate::time::iso(device.expires_at),
        })
        .collect();
    send_json(StatusCode::OK, &AccountDevices { devices }, None)
}

/// Sign a device out
///
/// Ends one of the account's device tokens at once, from any of its signed-in browsers or devices.
#[utoipa::path(
    delete,
    path = "/api/wayline/v1/account/devices/{id}",
    tag = "accounts",
    params(("id" = String, Path, description = "The device's id, from the list of devices")),
    responses(
        (status = 204, description = "The device is signed out"),
        (status = 401, description = "Sign-in needed", body = Problem, content_type = "application/problem+json"),
        (status = 403, description = "Cross-site request refused", body = Problem, content_type = "application/problem+json"),
        (status = 404, description = "The account has no such device", body = Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn delete_device<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiProblem> {
    reject_cross_site(&headers)?;
    let Some(session) = session_for(&service, &headers)
        .await
        .map_err(problem_from_refusal)?
    else {
        return Err(problem_from_refusal(Refusal::new(401, "Sign in first.")));
    };
    if !service
        .end_device(&session, &id)
        .await
        .map_err(problem_from_refusal)?
    {
        return Err(problem_from_refusal(Refusal::new(
            404,
            "That device isn’t signed in to this account.",
        )));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}
