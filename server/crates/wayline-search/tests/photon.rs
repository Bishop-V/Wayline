//! `/api/geocode` against a fake Photon on this machine, so no test reaches the network.

use std::{
    net::SocketAddr,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::{RawQuery, State},
    http::{HeaderMap, Request, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use tower::ServiceExt;
use wayline_kit::{Module, Shared, USER_AGENT};
use wayline_search::{Config, Search};

const ANSWER: &str =
    r#"{"type":"FeatureCollection","features":[{"properties":{"name":"Riverton"}}]}"#;

#[derive(Default)]
struct Seen {
    queries: Vec<String>,
    headers: Vec<HeaderMap>,
    times: Vec<Instant>,
}

type Shared_ = Arc<Mutex<Seen>>;

async fn photon(
    State(seen): State<Shared_>,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
) -> Response {
    let query = query.unwrap_or_default();
    {
        let mut seen = seen.lock().unwrap_or_else(PoisonError::into_inner);
        seen.queries.push(query.clone());
        seen.headers.push(headers);
        seen.times.push(Instant::now());
    }
    if query.contains("slow") {
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    if query.contains("broken") {
        return StatusCode::BAD_GATEWAY.into_response();
    }
    if query.contains("crowded") {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    if query.contains("html") {
        return ([(header::CONTENT_TYPE, "text/html")], "<p>hello</p>").into_response();
    }
    ([(header::CONTENT_TYPE, "application/json")], ANSWER).into_response()
}

async fn fake_photon() -> (SocketAddr, Shared_) {
    let seen = Shared_::default();
    let app = Router::new()
        .route("/api/", get(photon))
        .with_state(Arc::clone(&seen));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move { axum::serve(listener, app).await.expect("serve") });
    (address, seen)
}

async fn module(config: Config) -> Router {
    let search = Arc::new(Search::build(config, &Shared::new()).await.expect("build"));
    search.legacy_routes()
}

fn config(address: SocketAddr, spacing_ms: u64) -> Config {
    Config {
        photon_url: format!("http://{address}/api/"),
        photon_spacing_ms: Some(spacing_ms),
        ..Config::default()
    }
}

/// A request as a visitor's browser would send it, with headers that must never be passed on.
fn visitor(uri: &str) -> Request<Body> {
    Request::builder()
        .uri(uri)
        .header(header::COOKIE, "visitor=secret")
        .header(header::REFERER, "https://maps.example.org/")
        .header("x-forwarded-for", "203.0.113.7")
        .header(header::USER_AGENT, "Visitor Browser")
        .body(Body::empty())
        .expect("request")
}

async fn call(router: &Router, uri: &str) -> (StatusCode, HeaderMap, String) {
    let response = router.clone().oneshot(visitor(uri)).await.expect("answer");
    let status = response.status();
    let headers = response.headers().clone();
    let body = to_bytes(response.into_body(), 1 << 20).await.expect("body");
    (status, headers, String::from_utf8_lossy(&body).into_owned())
}

fn seen(seen: &Shared_) -> std::sync::MutexGuard<'_, Seen> {
    seen.lock().unwrap_or_else(PoisonError::into_inner)
}

#[tokio::test]
async fn passes_on_a_tidied_search_and_keeps_the_answer() {
    let (address, photon) = fake_photon().await;
    let router = module(config(address, 0)).await;

    let uri = "/api/geocode?q=%20Riverton%20%20Park&lat=10.04&lon=20.04&zoom=12.6&limit=3";
    let (status, headers, body) = call(&router, uri).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, ANSWER, "Photon's answer goes back as it came");
    assert_eq!(
        headers[header::CONTENT_TYPE],
        "application/json; charset=utf-8"
    );
    assert_eq!(headers[header::CACHE_CONTROL], "public, max-age=3600");
    {
        let seen = seen(&photon);
        assert_eq!(
            seen.queries,
            ["q=Riverton+Park&lang=en&lat=10.0&lon=20.0&zoom=13&limit=3"]
        );
        let sent = &seen.headers[0];
        assert_eq!(sent[header::USER_AGENT], USER_AGENT);
        for name in [
            "cookie",
            "referer",
            "x-forwarded-for",
            "forwarded",
            "x-real-ip",
        ] {
            assert!(sent.get(name).is_none(), "{name} was passed on");
        }
    }

    // The same search again, even typed a little differently, comes from the cache.
    let (status, _, body) = call(
        &router,
        "/api/geocode?q=Riverton+Park&lat=10&lon=20&zoom=13&limit=3",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, ANSWER);
    assert_eq!(seen(&photon).queries.len(), 1);
}

#[tokio::test]
async fn refuses_what_isnt_a_search() {
    let (address, photon) = fake_photon().await;
    let router = module(config(address, 0)).await;
    for uri in [
        "/api/geocode",
        "/api/geocode?q=%20%20",
        &format!("/api/geocode?q={}", "a".repeat(201)),
    ] {
        let (status, _, body) = call(&router, uri).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}");
        assert!(body.is_empty());
    }
    assert!(seen(&photon).queries.is_empty());
}

#[tokio::test]
async fn failures_are_passed_on_by_status_and_never_kept() {
    let (address, photon) = fake_photon().await;
    let router = module(config(address, 0)).await;

    for (query, expected) in [
        ("broken", StatusCode::SERVICE_UNAVAILABLE),
        ("crowded", StatusCode::TOO_MANY_REQUESTS),
        ("html", StatusCode::SERVICE_UNAVAILABLE),
    ] {
        let uri = format!("/api/geocode?q={query}");
        let (status, headers, body) = call(&router, &uri).await;
        assert_eq!(status, expected, "{query}");
        assert_eq!(headers[header::CACHE_CONTROL], "no-store");
        assert!(body.is_empty());
    }
    let (status, _, _) = call(&router, "/api/geocode?q=broken").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        seen(&photon).queries.len(),
        4,
        "the failure was asked again"
    );
}

#[tokio::test]
async fn the_same_search_at_once_goes_to_photon_once() {
    let (address, photon) = fake_photon().await;
    let router = module(config(address, 0)).await;
    let (first, second) = tokio::join!(
        call(&router, "/api/geocode?q=slow"),
        call(&router, "/api/geocode?q=slow")
    );
    assert_eq!(first.0, StatusCode::OK);
    assert_eq!(second.0, StatusCode::OK);
    assert_eq!(seen(&photon).queries.len(), 1);
}

#[tokio::test]
async fn calls_are_spaced_and_a_long_queue_is_turned_away() {
    let (address, photon) = fake_photon().await;
    let router = module(Config {
        photon_max_waiting: 1,
        ..config(address, 300)
    })
    .await;

    let started = Instant::now();
    assert_eq!(call(&router, "/api/geocode?q=one").await.0, StatusCode::OK);
    // The second search waits its turn; a third while it waits is one too many.
    let waiting = {
        let router = router.clone();
        tokio::spawn(async move { call(&router, "/api/geocode?q=two").await })
    };
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(
        call(&router, "/api/geocode?q=three").await.0,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(waiting.await.expect("the second search").0, StatusCode::OK);

    let seen = seen(&photon);
    assert_eq!(seen.queries.len(), 2);
    // Timed from before the first search: the first arrival can be late (it opens the
    // connection), which would make the gap between arrivals look short.
    let waited = seen.times[1].duration_since(started);
    assert!(waited >= Duration::from_millis(300), "{waited:?}");
}

#[tokio::test]
async fn the_public_server_is_spaced_and_an_empty_address_turns_the_fallback_off() {
    assert_eq!(Config::default().photon_url, wayline_search::PUBLIC_PHOTON);
    let router = module(Config {
        photon_url: String::new(),
        ..Config::default()
    })
    .await;
    assert_eq!(
        call(&router, "/api/geocode?q=anything").await.0,
        StatusCode::NOT_FOUND
    );
}
