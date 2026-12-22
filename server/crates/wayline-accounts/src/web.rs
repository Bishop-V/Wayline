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

fn read_cookie(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .find_map(|part| {
            let (key, value) = part.trim().split_once('=')?;
            (key == COOKIE_NAME).then(|| value.to_owned())
        })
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

async fn answer<S: AccountStore, O: OsmServer>(
    service: &Service<S, O>,
    route: &str,
    visitor: IpAddr,
    method: &Method,
    headers: &HeaderMap,
    body: Body,
) -> Result<Answer, Refusal> {
    const ROUTES: [(&str, &str); 10] = [
        ("GET", "me"),
        ("POST", "register"),
        ("POST", "sign-in"),
        ("POST", "sign-out"),
        ("POST", "osm"),
        ("POST", "osm/unlink"),
        ("POST", "credentials"),
        ("POST", "password"),
        ("POST", "picture"),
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
    let session = service.session(read_cookie(headers).as_deref()).await?;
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
        _ => service.delete(session, visitor, &body).await,
    }?;
    if answer.cookie == CookieChange::Keep {
        answer.cookie = extended;
    }
    Ok(answer)
}
