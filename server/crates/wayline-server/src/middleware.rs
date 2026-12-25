use std::{
    hash::{BuildHasher, RandomState},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use axum::{
    extract::{ConnectInfo, MatchedPath, Request, State},
    http::{
        HeaderMap, HeaderName, HeaderValue, Method,
        header::{CONTENT_LENGTH, CONTENT_TYPE, RETRY_AFTER},
    },
    middleware::Next,
    response::{IntoResponse, Response},
};
use tower_http::cors::{AllowOrigin, CorsLayer};
use wayline_kit::{
    ApiProblem, Decision, PROBLEM_CONTENT_TYPE, Private, ServerSettings, StatusClass, Visitor,
};
use wayline_model::{Problem, ProblemKind};

use crate::{API_BASE, App};

const X_REQUEST_ID: HeaderName = HeaderName::from_static("x-request-id");
const RATE_LIMIT: HeaderName = HeaderName::from_static("ratelimit");
const RATE_LIMIT_POLICY: HeaderName = HeaderName::from_static("ratelimit-policy");

/// Marks an error response whose body is meant as it is, such as the `/readyz` report, so the
/// problem middleware leaves it alone.
#[derive(Debug, Clone, Copy)]
pub(crate) struct KeepBody;

/// The id of one request, in its extensions and in the `x-request-id` response header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestId(pub String);

fn new_request_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    static KEYS: std::sync::OnceLock<RandomState> = std::sync::OnceLock::new();
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let keys = KEYS.get_or_init(RandomState::new);
    format!("{:016x}{:016x}", keys.hash_one(n), keys.hash_one(!n))
}

fn request_id_of(request: &Request) -> Option<String> {
    request
        .extensions()
        .get::<RequestId>()
        .map(|id| id.0.clone())
}

fn problem(kind: ProblemKind, request_id: Option<String>) -> Response {
    let mut problem = Problem::of(kind);
    if let Some(id) = request_id {
        problem = problem.with_request_id(id);
    }
    ApiProblem(problem).into_response()
}

/// Gives every request a fresh id. An id sent by the client is replaced, so logs only ever
/// hold ids the server made.
pub(crate) async fn request_id(mut request: Request, next: Next) -> Response {
    let id = new_request_id();
    request.headers_mut().remove(X_REQUEST_ID);
    request.extensions_mut().insert(RequestId(id.clone()));
    let mut response = next.run(request).await;
    if let Ok(value) = HeaderValue::from_str(&id) {
        response.headers_mut().insert(X_REQUEST_ID, value);
    }
    response
}

fn method_label(method: &Method) -> &'static str {
    match *method {
        Method::GET => "GET",
        Method::HEAD => "HEAD",
        Method::POST => "POST",
        Method::PUT => "PUT",
        Method::PATCH => "PATCH",
        Method::DELETE => "DELETE",
        Method::OPTIONS => "OPTIONS",
        _ => "OTHER",
    }
}

/// Records one log line and the metrics for each request, by route template only: never the
/// path, query, body, headers or visitor address.
pub(crate) async fn observe(State(app): State<Arc<App>>, request: Request, next: Next) -> Response {
    let started = Instant::now();
    let method = method_label(request.method());
    let matched = request.extensions().get::<MatchedPath>().cloned();
    let route = matched.as_ref().map_or("unmatched", MatchedPath::as_str);
    let request_id = request_id_of(&request).unwrap_or_default();
    let response = next.run(request).await;
    let took = started.elapsed();
    let status = response.status().as_u16();
    app.metrics()
        .record(method, route, StatusClass::of(status), took);
    tracing::info!(
        target: "wayline::request",
        request_id = %request_id,
        method,
        route,
        status,
        took_ms = u64::try_from(took.as_millis()).unwrap_or(u64::MAX),
        "request"
    );
    response
}

/// Turns every error response that isn't already a problem into one, so clients only ever
/// see problem bodies. Keeps the status and headers such as `Allow`.
pub(crate) async fn problems(request: Request, next: Next) -> Response {
    let request_id = request_id_of(&request);
    let response = next.run(request).await;
    let status = response.status();
    if !(status.is_client_error() || status.is_server_error()) {
        return response;
    }
    let is_problem = response.headers().get(CONTENT_TYPE).is_some_and(|value| {
        value
            .as_bytes()
            .starts_with(PROBLEM_CONTENT_TYPE.as_bytes())
    });
    if is_problem || response.extensions().get::<KeepBody>().is_some() {
        return response;
    }
    let (mut parts, _body) = response.into_parts();
    let mut body = Problem::of(ProblemKind::for_status(status.as_u16()));
    body.status = status.as_u16();
    if let Some(id) = request_id {
        body = body.with_request_id(id);
    }
    let mut replaced = ApiProblem(body).into_response();
    *replaced.status_mut() = status;
    parts.headers.remove(CONTENT_TYPE);
    parts.headers.remove(CONTENT_LENGTH);
    replaced.headers_mut().extend(parts.headers);
    replaced
}

/// The answer to a request whose handler panicked. The panic message can hold values from the
/// request, so it is dropped here, unlike tower-http's default handler, which logs it. The
/// problem middleware adds the body and the request id.
pub(crate) fn panic_response(_message: Box<dyn std::any::Any + Send + 'static>) -> Response {
    tracing::error!(target: "wayline::request", "a request handler panicked");
    axum::http::StatusCode::INTERNAL_SERVER_ERROR.into_response()
}

/// Gives up on a request that takes longer than `server.request_timeout_ms`.
pub(crate) async fn timeout(State(app): State<Arc<App>>, request: Request, next: Next) -> Response {
    let request_id = request_id_of(&request);
    let limit = Duration::from_millis(app.server().request_timeout_ms);
    match tokio::time::timeout(limit, next.run(request)).await {
        Ok(response) => response,
        Err(_) => problem(ProblemKind::TimedOut, request_id),
    }
}

/// The visitor's address: the connection's, or with `behind_proxy` and a connection from this
/// host, the last address in `X-Forwarded-For`, which the local Caddy adds. Used only as a
/// rate limit key, never logged.
fn visitor_address(request: &Request, behind_proxy: bool) -> IpAddr {
    let Some(peer) = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0.ip())
    else {
        return IpAddr::V4(Ipv4Addr::UNSPECIFIED);
    };
    if behind_proxy && peer.is_loopback() {
        let forwarded = request
            .headers()
            .get_all("x-forwarded-for")
            .iter()
            .next_back()
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.rsplit(',').next())
            .and_then(|value| value.trim().parse().ok());
        if let Some(address) = forwarded {
            return address;
        }
    }
    peer
}

/// Puts the visitor's address in the request's extensions as a [`Visitor`], for the rate limit
/// and for modules with limits of their own.
pub(crate) async fn visitor(
    State(app): State<Arc<App>>,
    mut request: Request,
    next: Next,
) -> Response {
    let address = visitor_address(&request, app.server().behind_proxy);
    request
        .extensions_mut()
        .insert(Visitor(Private::new(address)));
    next.run(request).await
}

fn visitor_of(request: &Request) -> IpAddr {
    request
        .extensions()
        .get::<Visitor>()
        .map_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED), |visitor| {
            *visitor.0.expose()
        })
}

fn rate_limit_headers(
    headers: &mut HeaderMap,
    policy: Option<&HeaderValue>,
    remaining: u32,
    reset_secs: u64,
) {
    if let Some(value) = policy {
        headers.insert(RATE_LIMIT_POLICY, value.clone());
    }
    if let Ok(value) = HeaderValue::from_str(&format!("\"default\";r={remaining};t={reset_secs}")) {
        headers.insert(RATE_LIMIT, value);
    }
}

/// Per-visitor limit on API, account and old geocoder requests, with `RateLimit` and `RateLimit-Policy` headers.
pub(crate) async fn rate_limit(
    State(app): State<Arc<App>>,
    request: Request,
    next: Next,
) -> Response {
    let path = request.uri().path();
    // Accounts' routes and the old geocoder's are outside the API base, for the web app, but
    // count like the rest: the geocoder is asked from all visitors' one shared allowance.
    if !path.starts_with(API_BASE) && !path.starts_with("/api/account/") && path != "/api/geocode" {
        return next.run(request).await;
    }
    let key = visitor_of(&request);
    match app.limiter().check(key) {
        Decision::Allowed {
            limit: _,
            remaining,
            reset_secs,
        } => {
            let mut response = next.run(request).await;
            rate_limit_headers(
                response.headers_mut(),
                app.rate_limit_policy(),
                remaining,
                reset_secs,
            );
            response
        }
        Decision::Limited {
            limit: _,
            retry_after_secs,
        } => {
            let mut response = problem(ProblemKind::RateLimited, request_id_of(&request));
            rate_limit_headers(
                response.headers_mut(),
                app.rate_limit_policy(),
                0,
                retry_after_secs,
            );
            response
                .headers_mut()
                .insert(RETRY_AFTER, HeaderValue::from(retry_after_secs));
            response
        }
    }
}

/// Which other web origins may call the API from a browser.
///
/// Public reads answer any origin with no credentials, so web apps on other sites, and
/// community servers running this same program, work without extra setup. No credentials are
/// ever allowed across origins, so from a browser, endpoints that need a sign-in work only on
/// the site that serves the API. `server.cors.allowed_origins` isn't read here.
pub(crate) fn cors(_server: &ServerSettings) -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::any())
        .allow_methods([Method::GET, Method::POST])
        .allow_headers([CONTENT_TYPE])
        .expose_headers([X_REQUEST_ID, RATE_LIMIT, RATE_LIMIT_POLICY, RETRY_AFTER])
}
