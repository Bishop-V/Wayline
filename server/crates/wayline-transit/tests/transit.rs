#![allow(clippy::unwrap_used, reason = "test fixture assertions")]
//! End-to-end HTTP tests replaying multi-city MOTIS fixtures against the transit endpoints.

use std::sync::{Arc, Mutex};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::Request,
    http::{HeaderMap, StatusCode},
    routing::get,
};
use serde_json::Value;
use tokio::net::TcpListener;
use tower::ServiceExt;
use wayline_kit::{Module, Shared};
use wayline_model::{
    DeparturesResponse, TransitMode, TransitSource, TransitStopResponse, TransitTripResponse,
    TripsResponse,
};
use wayline_transit::{Config, Transit, TransitRoutingMode};

const PLAN_CROSS_TZ: &str = include_str!("fixtures/plan-cross-tz-denver-chicago.json");
const STOPTIMES_LISBON: &str = include_str!("fixtures/stoptimes-lisbon.json");
const TRIP_LONDON_PARIS: &str = include_str!("fixtures/trip-london-paris.json");
/// What MOTIS answers for a stop it knows when nothing leaves soon.
const STOPTIMES_QUIET: &str = r#"{"stopTimes": [], "place": {"name": "Harbour Steps", "stopId": "bergen_9", "lat": 60.39, "lon": 5.32, "tz": "Europe/Oslo"}}"#;

/// What MOTIS answers for a stop search: two stops, and an address a filter must drop.
const GEOCODE_STOPS: &str = r#"[
    {"type": "STOP", "id": "oslo_1", "name": "Harbour Steps", "lat": 59.91, "lon": 10.75, "modes": ["REGIONAL_RAIL", "SUBWAY", "SUBURBAN"], "areas": [{"name": "Oslo"}, {"name": "Norway"}]},
    {"type": "STOP", "id": "lima_7", "name": "Plaza Norte", "lat": -12.0, "lon": -77.05},
    {"type": "ADDRESS", "id": "", "name": "Harbour Street 1", "lat": 59.9, "lon": 10.7}
]"#;

async fn spawn_mock_motis() -> (String, Arc<Mutex<Vec<(String, HeaderMap)>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let seen_clone = Arc::clone(&seen);
    let seen_boards = Arc::clone(&seen);
    let seen_searches = Arc::clone(&seen);

    let app = Router::new()
        .route(
            "/api/v6/plan",
            get(move |headers: HeaderMap, req: Request| {
                let seen = Arc::clone(&seen_clone);
                async move {
                    seen.lock().unwrap().push((req.uri().to_string(), headers));
                    (
                        StatusCode::OK,
                        [(axum::http::header::CONTENT_TYPE, "application/json")],
                        PLAN_CROSS_TZ,
                    )
                }
            }),
        )
        .route(
            "/api/v6/stoptimes",
            get(move |headers: HeaderMap, req: Request| {
                let seen = Arc::clone(&seen_boards);
                async move {
                    let uri = req.uri().to_string();
                    let (status, body) = if uri.contains("missing") {
                        (StatusCode::NOT_FOUND, "{}")
                    } else if uri.contains("quiet") {
                        (StatusCode::OK, STOPTIMES_QUIET)
                    } else {
                        (StatusCode::OK, STOPTIMES_LISBON)
                    };
                    seen.lock().unwrap().push((uri, headers));
                    (
                        status,
                        [(axum::http::header::CONTENT_TYPE, "application/json")],
                        body,
                    )
                }
            }),
        )
        .route(
            "/api/v1/geocode",
            get(move |headers: HeaderMap, req: Request| {
                let seen = Arc::clone(&seen_searches);
                async move {
                    seen.lock().unwrap().push((req.uri().to_string(), headers));
                    (
                        StatusCode::OK,
                        [(axum::http::header::CONTENT_TYPE, "application/json")],
                        GEOCODE_STOPS,
                    )
                }
            }),
        )
        .route(
            "/api/v6/trip",
            get(|| async {
                (
                    StatusCode::OK,
                    [(axum::http::header::CONTENT_TYPE, "application/json")],
                    TRIP_LONDON_PARIS,
                )
            }),
        );

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        axum::serve(listener, app).await.expect("serve");
    });
    (format!("http://{addr}"), seen)
}

#[tokio::test]
async fn replays_multi_city_fixtures() {
    let (motis_url, seen) = spawn_mock_motis().await;
    let config = Config {
        mode: TransitRoutingMode::Local,
        motis_url,
        ..Config::default()
    };
    let module = Arc::new(Transit::build(config, &Shared::new()).await.expect("build"));
    let router = module.routes();

    // 1. POST /trips — Denver -> Chicago crosses America/Denver to America/Chicago.
    let body = serde_json::json!({
        "from": [-104.9995, 39.7525],
        "to": [-87.6324, 41.8819],
        "timing": { "kind": "depart", "time": "2026-12-10T08:00:00-07:00" }
    });
    let res = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/trips")
                .header("content-type", "application/json")
                .header("x-forwarded-for", "203.0.113.99")
                .header("cookie", "session=secret")
                .body(Body::from(serde_json::to_vec(&body).unwrap()))
                .unwrap(),
        )
        .await
        .expect("trips response");
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let trips: TripsResponse = serde_json::from_slice(&bytes).expect("TripsResponse");
    assert_eq!(trips.answered_by, TransitSource::Local);
    assert_eq!(trips.trips.len(), 1);
    assert_eq!(
        trips.trips[0].start_time_zone.as_deref(),
        Some("America/Denver")
    );
    assert_eq!(
        trips.trips[0].end_time_zone.as_deref(),
        Some("America/Chicago")
    );
    assert_eq!(
        trips.trips[0].legs[0].from.time_zone.as_deref(),
        Some("America/Denver")
    );
    assert_eq!(
        trips.trips[0].legs[0].to.time_zone.as_deref(),
        Some("America/Chicago")
    );
    assert_eq!(trips.trips[0].legs[0].kind, Some(TransitMode::Rail));
    // A walk keeps its directions.
    let steps = &trips.trips[0].legs[1].steps;
    assert_eq!(
        (steps[0].direction.as_str(), steps[0].location),
        ("depart", Some([-12.02, 3.85]))
    );
    assert_eq!(steps[0].street_name, None);
    assert_eq!(steps[1].direction, "slightly-left");
    assert_eq!(
        steps[1].street_name.as_deref(),
        Some("West Jackson Boulevard")
    );
    assert_eq!((steps[1].distance_m, steps[1].location), (250.0, None));

    // Verify visitor IP and cookies are never forwarded upstream.
    {
        let recorded = seen.lock().unwrap();
        assert_eq!(recorded.len(), 1);
        assert!(!recorded[0].1.contains_key("x-forwarded-for"));
        assert!(!recorded[0].1.contains_key("cookie"));
    }

    // 2. GET /transit/stops/{id} — Lisbon multimodal station with grouped lines.
    let res = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/transit/stops/carris:stop-1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("stop response");
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let stop: TransitStopResponse = serde_json::from_slice(&bytes).expect("TransitStopResponse");
    assert_eq!(stop.name.as_deref(), Some("Cais do Sodré"));
    assert_eq!(stop.time_zone.as_deref(), Some("Europe/Lisbon"));
    let kinds: Vec<_> = stop.line_groups.iter().map(|g| g.kind).collect();
    assert_eq!(
        kinds,
        vec![TransitMode::Metro, TransitMode::Bus, TransitMode::Ferry]
    );

    // 3. GET /transit/stops/{id}/departures — sorted naturally, platform change preserved.
    let res = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/transit/stops/carris:stop-1/departures")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("departures response");
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let board: DeparturesResponse = serde_json::from_slice(&bytes).expect("DeparturesResponse");
    assert!(board.has_real_time);
    assert_eq!(board.departures.len(), 4);
    let bus_group = board
        .line_groups
        .iter()
        .find(|g| g.kind == TransitMode::Bus)
        .expect("bus group");
    assert_eq!(
        bus_group
            .lines
            .iter()
            .map(|l| l.name.as_str())
            .collect::<Vec<_>>(),
        vec!["2", "10"]
    );
    let ferry = board
        .departures
        .iter()
        .find(|d| d.kind == TransitMode::Ferry)
        .expect("ferry");
    assert_eq!(ferry.platform.as_ref().unwrap().label, "Platform 3");
    assert_eq!(
        ferry.platform.as_ref().unwrap().changed_from.as_deref(),
        Some("Platform 2")
    );

    // 4. GET /transit/trips/{id} — London to Paris crosses Europe/London -> Europe/Paris.
    let res = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/transit/trips/eurostar:9014")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("trip response");
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let trip: TransitTripResponse = serde_json::from_slice(&bytes).expect("TransitTripResponse");
    assert_eq!(trip.start_time_zone.as_deref(), Some("Europe/London"));
    assert_eq!(trip.end_time_zone.as_deref(), Some("Europe/Paris"));
}

async fn transit_router(mode: TransitRoutingMode, motis_url: String) -> Router {
    let config = Config {
        mode,
        motis_url,
        ..Config::default()
    };
    Arc::new(Transit::build(config, &Shared::new()).await.expect("build")).routes()
}

async fn get_json(router: &Router, uri: &str) -> (StatusCode, Value) {
    let answer = router
        .clone()
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .expect("an answer");
    let status = answer.status();
    let bytes = to_bytes(answer.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).expect("JSON"))
}

#[tokio::test]
async fn one_board_covers_several_stops_and_survives_a_missing_one() {
    let (motis_url, seen) = spawn_mock_motis().await;
    let router = transit_router(TransitRoutingMode::Local, motis_url).await;
    let (status, board) = get_json(
        &router,
        "/transit/departures?stop=missing&stop=carris%3A1&stop=carris%3A2",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(seen.lock().unwrap().len(), 3, "each stop is asked");
    let departures = board["departures"].as_array().unwrap();
    assert_eq!(departures.len(), 4, "the same departure is listed once");
    assert_eq!(
        board["stop_ids"],
        serde_json::json!(["missing", "carris:1", "carris:2"])
    );
    assert_eq!(board["time_zone"], "Europe/Lisbon");

    let (status, _) = get_json(&router, "/transit/departures?stop=missing").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_board_around_a_position_asks_for_one_kind_of_service() {
    let (motis_url, seen) = spawn_mock_motis().await;
    let router = transit_router(TransitRoutingMode::Local, motis_url).await;
    let (status, _) = get_json(
        &router,
        "/transit/departures?lat=38.7059&lon=-9.1447&kind=light-rail",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let asked = seen.lock().unwrap()[0].0.clone();
    for part in [
        "center=38.705900%2C-9.144700",
        "radius=100",
        "mode=TRAM",
        "n=24",
        "window=7200",
    ] {
        assert!(asked.contains(part), "{part} in {asked}");
    }
}

#[tokio::test]
async fn refuses_boards_it_cannot_ask_for() {
    let router = transit_router(TransitRoutingMode::Local, "http://127.0.0.1:9".to_owned()).await;
    for query in [
        "",
        "lat=10",
        "lat=95&lon=0",
        "lat=1&lon=1&radius=9000",
        "lat=1&lon=1&kind=TRAM",
        "stop=a&limit=0",
        "stop=a&window=5",
        "stop=a&limit=many",
    ] {
        let (status, _) = get_json(&router, &format!("/transit/departures?{query}")).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{query}");
    }
}

#[tokio::test]
async fn a_quiet_stop_keeps_its_name_and_time_zone() {
    let (motis_url, _) = spawn_mock_motis().await;
    let router = transit_router(TransitRoutingMode::Local, motis_url).await;
    let (status, stop) = get_json(&router, "/transit/stops/quiet").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(stop["name"], "Harbour Steps");
    assert_eq!(stop["time_zone"], "Europe/Oslo");
    assert_eq!(stop["location"], serde_json::json!([5.32, 60.39]));
    assert_eq!(stop["line_groups"], serde_json::json!([]));
}

#[tokio::test]
async fn is_ready_without_a_local_motis_only_when_transitous_plans_the_trips() {
    use wayline_kit::Readiness;
    let (motis_url, _) = spawn_mock_motis().await;
    for (mode, url, ready) in [
        (TransitRoutingMode::Local, motis_url.as_str(), true),
        (TransitRoutingMode::Local, "http://127.0.0.1:9", false),
        (TransitRoutingMode::Transitous, "http://127.0.0.1:9", true),
    ] {
        let config = Config {
            mode,
            motis_url: url.to_owned(),
            ..Config::default()
        };
        let module = Transit::build(config, &Shared::new()).await.expect("build");
        assert_eq!(module.ready().await == Readiness::Ready, ready, "{mode:?}");
    }
}

#[tokio::test]
async fn rejects_invalid_trip_request_with_400_problem() {
    let config = Config::default();
    let module = Arc::new(Transit::build(config, &Shared::new()).await.expect("build"));
    let router = module.routes();
    let body = serde_json::json!({
        "from": [200.0, 0.0],
        "to": [0.0, 0.0]
    });
    let res = router
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/trips")
                .header("content-type", "application/json")
                .body(Body::from(serde_json::to_vec(&body).unwrap()))
                .unwrap(),
        )
        .await
        .expect("response");
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let json: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["type"], "/api/wayline/v1/problems/invalid-request");
}

#[tokio::test]
async fn refuses_modes_that_are_not_transit() {
    let router = transit_router(
        TransitRoutingMode::Transitous,
        "http://127.0.0.1:9".to_owned(),
    )
    .await;
    for mode in ["WALK", "CAR", "BUS,WALK", "bus"] {
        let body =
            serde_json::json!({ "from": [2.35, 48.85], "to": [2.29, 48.86], "modes": [mode] });
        let answer = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/trips")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .expect("an answer");
        assert_eq!(answer.status(), StatusCode::BAD_REQUEST, "{mode}");
    }
}

#[tokio::test]
async fn finds_stops_by_name_on_the_local_engine() {
    let (motis_url, seen) = spawn_mock_motis().await;
    let config = Config {
        mode: TransitRoutingMode::Transitous,
        motis_url,
        transitous_url: "http://127.0.0.1:1".to_owned(),
        contact: "https://example.org".to_owned(),
        ..Config::default()
    };
    let module = Arc::new(Transit::build(config, &Shared::new()).await.expect("build"));
    let router = module.routes();
    let ask = |uri: &str| {
        let request = Request::builder()
            .uri(uri)
            .header("cookie", "session=secret")
            .body(Body::empty())
            .unwrap();
        router.clone().oneshot(request)
    };

    let res = ask("/transit/stops?q=%20harbour%20&lat=59.9&lon=10.7&lang=nb&limit=3")
        .await
        .expect("response");
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers()["cache-control"], "no-store");
    let body: Value =
        serde_json::from_slice(&to_bytes(res.into_body(), 100_000).await.unwrap()).unwrap();
    let stops = body["stops"].as_array().unwrap();
    assert_eq!(stops.len(), 2);
    assert_eq!(stops[0]["id"], "oslo_1");
    assert_eq!(stops[0]["location"], serde_json::json!([10.75, 59.91]));
    assert_eq!(stops[0]["modes"], serde_json::json!(["rail", "metro"]));
    assert_eq!(stops[0]["areas"], serde_json::json!(["Oslo", "Norway"]));
    assert_eq!(stops[1]["modes"], serde_json::json!([]));

    let (uri, headers) = seen.lock().unwrap().last().cloned().unwrap();
    for part in ["text=harbour", "type=STOP", "numResults=3", "language=nb"] {
        assert!(uri.contains(part), "{part} missing from the request");
    }
    assert!(uri.contains("place=59.900000%2C10.700000"));
    assert!(headers.get("cookie").is_none());

    for bad in [
        "/transit/stops",
        "/transit/stops?q=%20",
        "/transit/stops?q=a&lat=59",
        "/transit/stops?q=a&limit=21",
        "/transit/stops?q=a&lang=x%26y",
    ] {
        let res = ask(bad).await.expect("response");
        assert_eq!(res.status(), StatusCode::BAD_REQUEST, "{bad}");
    }
    assert_eq!(seen.lock().unwrap().len(), 1);
}
