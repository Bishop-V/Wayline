//! The accounts API the web app uses today, at `/api/account/*`: JSON bodies with an `error`
//! field, the `X-Wayline-Accounts` header and the session cookie, as the Node service sent
//! them. The v1 API will sit beside it.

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
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::any,
};
use serde_json::{Map, Value, json};
use wayline_kit::Visitor;

use crate::{
    attempts::visitor_key,
    osm::OsmServer,
    picture::MAX_PICTURE_BYTES,
    service::{Answer, CookieChange, Refusal, SESSION_DAYS, Service},
    store::AccountStore,
};

const COOKIE_NAME: &str = "wayline_session";
/// Request bodies larger than this are refused, as in the Node service.
const BODY_LIMIT: usize = 16_384;

/// The routes at `/api/account/*`.
pub(crate) fn router<S: AccountStore, O: OsmServer>(service: Arc<Service<S, O>>) -> Router {
    Router::new()
        .route("/api/account/{*route}", any(handle::<S, O>))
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

fn send(status: StatusCode, body: &Value, cookie: Option<HeaderValue>) -> Response {
    let mut response = (status, body.to_string()).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert("x-wayline-accounts", HeaderValue::from_static("1"));
    if let Some(cookie) = cookie {
        headers.insert(header::SET_COOKIE, cookie);
    }
    response
}

fn refused(refusal: &Refusal) -> Response {
    let mut body = json!({ "error": refusal.message });
    if refusal.fallback
        && let Some(object) = body.as_object_mut()
    {
        object.insert(String::from("fallback"), Value::Bool(true));
    }
    let status = StatusCode::from_u16(refusal.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    send(status, &body, None)
}

/// Other sites' forms can't send JSON without a preflight, which this API never allows with
/// credentials, so a JSON-only rule keeps them out.
fn from_this_site(headers: &HeaderMap) -> bool {
    let json = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"));
    let cross_site = headers
        .get("sec-fetch-site")
        .is_some_and(|value| value.as_bytes() == b"cross-site");
    json && !cross_site
}

async fn read_body(body: Body) -> Result<Map<String, Value>, Refusal> {
    let bytes = to_bytes(body, BODY_LIMIT).await.map_err(|_| Refusal {
        status: 413,
        message: "That request is too large.".into(),
        fallback: false,
    })?;
    if bytes.is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(Value::Object(object)) => Ok(object),
        Ok(_) => Ok(Map::new()),
        Err(_) => Err(Refusal {
            status: 400,
            message: "That request could not be read.".into(),
            fallback: false,
        }),
    }
}

static MISSING_VISITOR_LOGGED: AtomicBool = AtomicBool::new(false);

async fn handle<S: AccountStore, O: OsmServer>(
    State(service): State<Arc<Service<S, O>>>,
    Path(route): Path<String>,
    visitor: Option<Extension<Visitor>>,
    method: Method,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let visitor = match visitor {
        Some(Extension(visitor)) => visitor_key(*visitor.0.expose()),
        None => {
            // Every visitor then shares one set of limits. That fails safe, but it means the
            // server isn't putting the visitor on requests, so say so once.
            if !MISSING_VISITOR_LOGGED.swap(true, Ordering::Relaxed) {
                tracing::warn!("account requests carry no visitor address; limits are shared");
            }
            IpAddr::V4(Ipv4Addr::UNSPECIFIED)
        }
    };
    match (method.as_str(), route.as_str()) {
        ("GET", "picture/image") => return picture_image(&service, &headers).await,
        ("POST", "picture/upload") => {
            return match upload_picture(&service, &headers, body).await {
                Ok(answer) => send(StatusCode::OK, &answer.body, None),
                Err(refusal) => refused(&refusal),
            };
        }
        _ => {}
    }
    match answer(&service, &route, visitor, &method, &headers, body).await {
        Ok(answer) => send(
            StatusCode::OK,
            &answer.body,
            cookie_header(
                &answer.cookie,
                service.secure_cookies(),
                service.cookie_path(),
            ),
        ),
        Err(refusal) => refused(&refusal),
    }
}

/// The picture types an upload may be sent as. None of them is one a form on another site can
/// send without a preflight, so they keep other sites out as the JSON-only rule does.
pub(crate) fn is_picture_type(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(|value| value.trim().to_ascii_lowercase())
        .is_some_and(|value| {
            matches!(
                value.as_str(),
                "image/png" | "image/jpeg" | "image/webp" | "image/gif"
            )
        })
}

/// The signed-in account's own picture: only to that account, never cached for others.
pub(crate) fn picture_response(image: Vec<u8>, changed_at: i64, headers: &HeaderMap) -> Response {
    image_response(image, changed_at, headers, "private, no-cache")
}

/// A stored picture as PNG, with the cache rule given.
pub(crate) fn image_response(
    image: Vec<u8>,
    changed_at: i64,
    headers: &HeaderMap,
    cache: &'static str,
) -> Response {
    let tag = format!("\"{changed_at}\"");
    let unchanged = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.split(',').any(|candidate| candidate.trim() == tag));
    let mut response = if unchanged {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        (StatusCode::OK, image).into_response()
    };
    let out = response.headers_mut();
    out.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    out.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    out.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    out.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; sandbox"),
    );
    if let Ok(value) = HeaderValue::from_str(&tag) {
        out.insert(header::ETAG, value);
    }
    response
}

async fn picture_image<S: AccountStore, O: OsmServer>(
    service: &Service<S, O>,
    headers: &HeaderMap,
) -> Response {
    let found = async {
        let session = service.session_from(&read_cookies(headers)).await?;
        service.picture_image(session.as_ref()).await
    }
    .await;
    match found {
        Ok(Some((image, changed_at))) => picture_response(image, changed_at, headers),
        Ok(None) => refused(&Refusal {
            status: 404,
            message: "No picture.".into(),
            fallback: false,
        }),
        Err(refusal) => refused(&refusal),
    }
}

async fn upload_picture<S: AccountStore, O: OsmServer>(
    service: &Service<S, O>,
    headers: &HeaderMap,
    body: Body,
) -> Result<Answer, Refusal> {
    let cross_site = headers
        .get("sec-fetch-site")
        .is_some_and(|value| value.as_bytes() == b"cross-site");
    if cross_site || !is_picture_type(headers) {
        return Err(Refusal {
            status: 403,
            message: "That request was refused.".into(),
            fallback: false,
        });
    }
    let bytes = to_bytes(body, MAX_PICTURE_BYTES + 1)
        .await
        .map_err(|_| Refusal::new(413, "Pictures can be up to 5 MB."))?;
    service.sweep().await?;
    let session = service.session_from(&read_cookies(headers)).await?;
    service
        .upload_picture(session.as_ref(), bytes.to_vec())
        .await
}

async fn answer<S: AccountStore, O: OsmServer>(
    service: &Service<S, O>,
    route: &str,
    visitor: IpAddr,
    method: &Method,
    headers: &HeaderMap,
    body: Body,
) -> Result<Answer, Refusal> {
    const ROUTES: [(&str, &str); 14] = [
        ("GET", "me"),
        ("POST", "register"),
        ("POST", "sign-in"),
        ("POST", "sign-out"),
        ("POST", "osm"),
        ("POST", "osm/unlink"),
        ("POST", "credentials"),
        ("POST", "password"),
        ("POST", "picture"),
        ("GET", "review-key"),
        ("POST", "review-key"),
        ("POST", "review-key/use"),
        ("POST", "review-key/retire"),
        ("POST", "delete"),
    ];
    if !ROUTES.contains(&(method.as_str(), route)) {
        return Err(Refusal {
            status: 404,
            message: "Not found.".into(),
            fallback: false,
        });
    }
    service.sweep().await?;
    let body = if *method == Method::GET {
        Map::new()
    } else {
        if !from_this_site(headers) {
            return Err(Refusal {
                status: 403,
                message: "That request was refused.".into(),
                fallback: false,
            });
        }
        read_body(body).await?
    };
    let session = service.session_from(&read_cookies(headers)).await?;
    let session = session.as_ref();
    // Sessions in use slide forward a day at a time.
    let extended = match (route, session) {
        ("me", Some(session)) => service.extend(session).await?,
        _ => CookieChange::Keep,
    };
    let mut answer = match route {
        "me" => service.me(session).await,
        "register" => service.register(session, visitor, &body).await,
        "sign-in" => service.sign_in(session, visitor, &body).await,
        "sign-out" => service.sign_out(session).await,
        "osm" => service.osm(session, &body).await,
        "osm/unlink" => service.unlink(session).await,
        "credentials" => service.credentials(session, &body).await,
        "password" => service.password(session, visitor, &body).await,
        "picture" => service.picture(session, &body).await,
        "review-key" if *method == Method::GET => service.review_keys(session).await,
        "review-key" => service.add_review_key(session, &body).await,
        "review-key/use" => service.use_review_key(session, &body).await,
        "review-key/retire" => service.retire_review_key(session).await,
        _ => service.delete(session, visitor, &body).await,
    }?;
    if answer.cookie == CookieChange::Keep {
        answer.cookie = extended;
    }
    Ok(answer)
}
