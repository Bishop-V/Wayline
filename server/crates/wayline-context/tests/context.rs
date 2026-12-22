//! The context module's endpoints against a fake provider on this machine that answers with
//! recorded provider answers from `fixtures/`, so no test reaches the network.

use std::{
    net::SocketAddr,
    sync::{Arc, Mutex, PoisonError},
};

use axum::{
    Router,
    body::{Body, Bytes, to_bytes},
    extract::{RawQuery, State},
    http::{HeaderMap, Request, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::Value;
use tower::ServiceExt;
use wayline_context::{Config, Context};
use wayline_kit::{Module, Shared, USER_AGENT};
use wayline_model::Source;

const SYDNEY: &str = include_str!("fixtures/locationforecast-sydney.json");
const FAR_NORTH: &str = include_str!("fixtures/locationforecast-far-north.json");
const AIR_TWO: &str = include_str!("fixtures/air-quality-two.json");
const AIR_ONE: &str = include_str!("fixtures/air-quality-one.json");
const TOKEN: &str = include_str!("fixtures/wikimedia-token.json");

/// What the fake provider saw.
#[derive(Default)]
struct Seen {
    calls: usize,
    queries: Vec<String>,
    headers: Vec<HeaderMap>,
    bodies: Vec<String>,
    /// Status for the token endpoint to answer with.
    token_status: Option<StatusCode>,
}

type Seen_ = Arc<Mutex<Seen>>;

fn record(seen: &Seen_, query: Option<String>, headers: HeaderMap, body: String) {
    let mut seen = seen.lock().unwrap_or_else(PoisonError::into_inner);
    seen.calls += 1;
    seen.queries.push(query.unwrap_or_default());
    seen.headers.push(headers);
    seen.bodies.push(body);
}

async fn forecast(
    State(seen): State<Seen_>,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
) -> Response {
    let body = if query.as_deref().is_some_and(|q| q.contains("lat=64.15")) {
        FAR_NORTH
    } else {
        SYDNEY
    };
    record(&seen, query, headers, String::new());
    // A provider takes a moment, so visitors arriving together all miss the cache.
    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    let expires = httpdate::fmt_http_date(
        std::time::SystemTime::now() + std::time::Duration::from_secs(1800),
    );
    (
        [
            (header::CONTENT_TYPE, "application/json".to_owned()),
            (header::EXPIRES, expires),
        ],
        body,
    )
        .into_response()
}

async fn air(State(seen): State<Seen_>, RawQuery(query): RawQuery, headers: HeaderMap) -> Response {
    // Several latitudes (separated by an encoded comma) get a list; one gets an object.
    let several = query
        .as_deref()
        .and_then(|q| q.split('&').next())
        .is_some_and(|latitudes| latitudes.contains("%2C"));
    let body = if several { AIR_TWO } else { AIR_ONE };
    record(&seen, query, headers, String::new());
    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    ([(header::CONTENT_TYPE, "application/json")], body).into_response()
}

async fn token(State(seen): State<Seen_>, headers: HeaderMap, body: Bytes) -> Response {
    let status = seen
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .token_status;
    record(
        &seen,
        None,
        headers,
        String::from_utf8_lossy(&body).into_owned(),
    );
    match status {
        Some(status) => (
            status,
            [(header::CONTENT_TYPE, "application/json")],
            r#"{"error":"invalid_grant"}"#,
        )
            .into_response(),
        None => (
            [
                (header::CONTENT_TYPE, "application/json"),
                (header::SET_COOKIE, "session=provider-cookie; Path=/"),
            ],
            TOKEN,
        )
            .into_response(),
    }
}

async fn fake_provider() -> (SocketAddr, Seen_) {
    let seen = Seen_::default();
    let app = Router::new()
        .route("/forecast", get(forecast))
        .route("/air", get(air))
        .route("/token", post(token))
        .route("/down", get(|| async { StatusCode::BAD_GATEWAY }))
        .with_state(Arc::clone(&seen));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move { axum::serve(listener, app).await.expect("serve") });
    (address, seen)
}

async fn module(address: SocketAddr) -> Router {
    module_with_client(address, "app").await
}

async fn module_with_client(address: SocketAddr, client_id: &str) -> Router {
    let config = Config {
        weather_url: format!("http://{address}/forecast"),
        air_quality_url: format!("http://{address}/air"),
        wikimedia_token_url: format!("http://{address}/token"),
        wikimedia_client_id: client_id.to_owned(),
        ..Config::default()
    };
    let shared = Shared::new().with_source(Source {
        server: "maps.example.org".to_owned(),
        name: "Example Maps".to_owned(),
    });
    let context = Arc::new(Context::build(config, &shared).await.expect("build"));
    context.routes()
}

/// A request as a visitor's browser would send it, with headers that must never be passed on.
fn visitor(method: &str, uri: &str, body: Body) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header(header::COOKIE, "visitor=secret")
        .header(header::REFERER, "https://maps.example.org/place/123")
        .header("x-forwarded-for", "203.0.113.7")
        .header(header::USER_AGENT, "Visitor Browser")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(body)
        .expect("request")
}

async fn call(router: &Router, request: Request<Body>) -> (StatusCode, HeaderMap, Value) {
    let response = router.clone().oneshot(request).await.expect("answer");
    let status = response.status();
    let headers = response.headers().clone();
    let body = to_bytes(response.into_body(), 1 << 20).await.expect("body");
    (
        status,
        headers,
        serde_json::from_slice(&body).unwrap_or(Value::Null),
    )
}

fn assert_nothing_of_the_visitor(headers: &HeaderMap) {
    assert_eq!(
        headers.get(header::USER_AGENT).map(|v| v.as_bytes()),
        Some(USER_AGENT.as_bytes())
    );
    for name in [
        "cookie",
        "referer",
        "x-forwarded-for",
        "forwarded",
        "x-real-ip",
        "origin",
        "authorization",
    ] {
        assert!(headers.get(name).is_none(), "{name} was passed on");
    }
}

#[tokio::test]
async fn weather_rounds_the_position_and_reads_the_next_hour() {
    let (address, seen) = fake_provider().await;
    let router = module(address).await;

    let (status, headers, body) = call(
        &router,
        visitor("GET", "/weather?lat=-33.8688&lon=151.2093", Body::empty()),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["source"]["server"], "maps.example.org");
    assert_eq!(body["provider"]["name"], "MET Norway");
    assert_eq!(body["provider"]["licence"], "CC-BY-4.0");
    assert_eq!(body["lat"], -33.85);
    assert_eq!(body["lon"], 151.2);
    assert_eq!(body["temperature_c"], 21.6);
    assert_eq!(body["symbol"], "clearsky_night");
    assert_eq!(body["time"], "2026-12-16T18:00:00Z");
    let cache = headers
        .get(header::CACHE_CONTROL)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let max_age: u64 = cache
        .trim_start_matches("public, max-age=")
        .parse()
        .expect("max-age");
    assert!(
        (1700..=1800).contains(&max_age),
        "cached until the provider's expiry: {cache}"
    );

    {
        let seen_now = seen.lock().unwrap_or_else(PoisonError::into_inner);
        assert_eq!(
            seen_now.queries,
            ["lat=-33.85&lon=151.20"],
            "only the rounded position goes out"
        );
        assert_nothing_of_the_visitor(&seen_now.headers[0]);
    }

    // A place a few hundred metres away shares the grid point, and the cache answers.
    let (status, _, _) = call(
        &router,
        visitor("GET", "/weather?lat=-33.86&lon=151.21", Body::empty()),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(seen.lock().unwrap_or_else(PoisonError::into_inner).calls, 1);
}

#[tokio::test]
async fn visitors_arriving_together_share_one_call_to_the_provider() {
    let (address, seen) = fake_provider().await;
    let router = module(address).await;
    let mut visits = Vec::new();
    for _ in 0..20 {
        let weather = router.clone();
        visits.push(tokio::spawn(async move {
            call(
                &weather,
                visitor("GET", "/weather?lat=-33.8688&lon=151.2093", Body::empty()),
            )
            .await
            .0
        }));
        let air = router.clone();
        visits.push(tokio::spawn(async move {
            call(
                &air,
                visitor("GET", "/air-quality?lat=52.52&lon=13.405", Body::empty()),
            )
            .await
            .0
        }));
    }
    for visit in visits {
        assert_eq!(visit.await.expect("the visit ends"), StatusCode::OK);
    }
    // One forecast and one air quality reading, for 40 visitors.
    assert_eq!(seen.lock().unwrap_or_else(PoisonError::into_inner).calls, 2);
}

#[tokio::test]
async fn weather_falls_back_to_the_six_hour_symbol() {
    let (address, _seen) = fake_provider().await;
    let router = module(address).await;
    let (status, _, body) = call(
        &router,
        visitor("GET", "/weather?lat=64.1466&lon=-21.9426", Body::empty()),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["temperature_c"], -4.3);
    assert_eq!(body["symbol"], "lightsnow");
}

#[tokio::test]
async fn weather_refuses_positions_that_are_not_on_earth() {
    let (address, seen) = fake_provider().await;
    let router = module(address).await;
    for uri in [
        "/weather?lat=91&lon=0",
        "/weather?lat=10",
        "/weather?lat=abc&lon=1",
        "/weather?lat=NaN&lon=1",
    ] {
        let (status, headers, body) = call(&router, visitor("GET", uri, Body::empty())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}");
        assert_eq!(
            headers.get(header::CONTENT_TYPE).map(|v| v.as_bytes()),
            Some(&b"application/problem+json"[..])
        );
        assert!(
            body["type"]
                .as_str()
                .unwrap_or("")
                .ends_with("/invalid-request")
        );
    }
    assert_eq!(seen.lock().unwrap_or_else(PoisonError::into_inner).calls, 0);
}

#[tokio::test]
async fn air_quality_asks_once_for_every_new_grid_point() {
    let (address, seen) = fake_provider().await;
    let router = module(address).await;

    // Sydney, Berlin, and Sydney again a few hundred metres away.
    let (status, _, body) = call(
        &router,
        visitor(
            "GET",
            "/air-quality?lat=-33.8688,52.52,-33.86&lon=151.2093,13.405,151.21",
            Body::empty(),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["provider"]["name"], "Open-Meteo");
    let readings = body["readings"].as_array().expect("readings");
    assert_eq!(readings.len(), 3, "one reading for each position asked for");
    assert_eq!(
        (
            readings[0]["lat"].clone(),
            readings[0]["european_aqi"].clone(),
            readings[0]["us_aqi"].clone()
        ),
        (Value::from(-33.85), Value::from(17), Value::from(32))
    );
    assert_eq!(readings[1]["european_aqi"], 43);
    assert!(
        readings[1].get("us_aqi").is_none(),
        "a missing index is left out"
    );
    assert_eq!(readings[2], readings[0]);

    {
        let seen_now = seen.lock().unwrap_or_else(PoisonError::into_inner);
        assert_eq!(seen_now.calls, 1);
        assert_eq!(
            seen_now.queries[0],
            "latitude=-33.85%2C52.50&longitude=151.20%2C13.40&current=european_aqi%2Cus_aqi"
        );
        assert_nothing_of_the_visitor(&seen_now.headers[0]);
    }

    // Both points are cached now; one new point is asked for alone.
    let (status, _, body) = call(
        &router,
        visitor(
            "GET",
            "/air-quality?lat=52.52,-1.2921&lon=13.405,36.8219",
            Body::empty(),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["readings"][1]["european_aqi"], 39);
    assert_eq!(body["readings"][1]["us_aqi"], 81);
    let seen_now = seen.lock().unwrap_or_else(PoisonError::into_inner);
    assert_eq!(seen_now.calls, 2);
    assert_eq!(
        seen_now.queries[1],
        "latitude=-1.30&longitude=36.80&current=european_aqi%2Cus_aqi"
    );
}

#[tokio::test]
async fn air_quality_refuses_lists_that_do_not_match_or_are_too_long() {
    let (address, seen) = fake_provider().await;
    let router = module(address).await;
    let many = vec!["1"; 65].join(",");
    for uri in [
        "/air-quality?lat=1,2&lon=1".to_owned(),
        "/air-quality?lat=1".to_owned(),
        "/air-quality?lat=1,x&lon=1,2".to_owned(),
        format!("/air-quality?lat={many}&lon={many}"),
    ] {
        let (status, _, _) = call(&router, visitor("GET", &uri, Body::empty())).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}");
    }
    assert_eq!(seen.lock().unwrap_or_else(PoisonError::into_inner).calls, 0);
}

#[tokio::test]
async fn wikimedia_token_passes_the_form_on_and_answers_with_the_token_only() {
    let (address, seen) = fake_provider().await;
    let router = module(address).await;
    let form = "grant_type=authorization_code&code=the-code&client_id=app&redirect_uri=https%3A%2F%2Fmaps.example.org%2F&code_verifier=the-verifier";
    let (status, headers, body) = call(
        &router,
        visitor("POST", "/oauth/wikimedia/token", Body::from(form)),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["access_token"], "test-access-token");
    assert_eq!(body["token_type"], "Bearer");
    assert_eq!(body["expires_in"], 14400);
    assert_eq!(body["refresh_token"], "test-refresh-token");
    assert_eq!(
        headers.get(header::CACHE_CONTROL).map(|v| v.as_bytes()),
        Some(&b"no-store"[..])
    );
    assert!(
        headers.get(header::SET_COOKIE).is_none(),
        "the provider's cookie isn't passed back"
    );

    let seen_now = seen.lock().unwrap_or_else(PoisonError::into_inner);
    assert_eq!(
        seen_now.bodies[0],
        "grant_type=authorization_code&client_id=app&code=the-code&redirect_uri=https%3A%2F%2Fmaps.example.org%2F&code_verifier=the-verifier"
    );
    assert_nothing_of_the_visitor(&seen_now.headers[0]);
}

#[tokio::test]
async fn wikimedia_token_refuses_bad_forms_and_reports_a_refused_code() {
    let (address, seen) = fake_provider().await;
    let router = module(address).await;
    for form in [
        "grant_type=password&client_id=app&username=a",
        "grant_type=authorization_code&client_id=app&code=c",
    ] {
        let (status, _, _) = call(
            &router,
            visitor("POST", "/oauth/wikimedia/token", Body::from(form)),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{form}");
    }
    assert_eq!(seen.lock().unwrap_or_else(PoisonError::into_inner).calls, 0);

    seen.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .token_status = Some(StatusCode::BAD_REQUEST);
    let (status, _, body) = call(
        &router,
        visitor(
            "POST",
            "/oauth/wikimedia/token",
            Body::from("grant_type=refresh_token&client_id=app&refresh_token=old"),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        body["type"]
            .as_str()
            .unwrap_or("")
            .ends_with("/invalid-request")
    );
    assert!(
        !body.to_string().contains("invalid_grant"),
        "Wikimedia's own error text isn't passed on"
    );
}

#[tokio::test]
async fn a_provider_that_is_down_gives_upstream_unavailable() {
    let (address, _seen) = fake_provider().await;
    let config = Config {
        weather_url: format!("http://{address}/down"),
        ..Config::default()
    };
    let context = Arc::new(Context::build(config, &Shared::new()).await.expect("build"));
    let (status, _, body) = call(
        &context.routes(),
        visitor("GET", "/weather?lat=0&lon=0", Body::empty()),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(
        body["type"]
            .as_str()
            .unwrap_or("")
            .ends_with("/upstream-unavailable")
    );
    assert!(
        !body.to_string().contains("127.0.0.1"),
        "the provider's address isn't shown"
    );
}

#[tokio::test]
async fn wikimedia_token_answers_only_for_the_sites_own_app() {
    let (address, seen) = fake_provider().await;
    let form = "grant_type=authorization_code&code=the-code&client_id=someone-else&redirect_uri=https%3A%2F%2Felsewhere.example%2F&code_verifier=the-verifier";

    let router = module(address).await;
    let (status, _, body) = call(
        &router,
        visitor("POST", "/oauth/wikimedia/token", Body::from(form)),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert!(
        body["detail"]
            .as_str()
            .unwrap_or("")
            .contains("this site's own app")
    );

    // A server that hasn't set its app doesn't offer the route at all.
    let router = module_with_client(address, "").await;
    let (status, _, _) = call(
        &router,
        visitor("POST", "/oauth/wikimedia/token", Body::from(form)),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    assert_eq!(
        seen.lock().unwrap_or_else(PoisonError::into_inner).calls,
        0,
        "Wikimedia isn't asked for another app"
    );
}

#[test]
fn a_client_id_with_spaces_is_refused() {
    use wayline_kit::Validate;
    let config = Config {
        wikimedia_client_id: "two words".to_owned(),
        ..Config::default()
    };
    assert!(config.validate().is_err());
    assert!(Config::default().validate().is_ok());
}
