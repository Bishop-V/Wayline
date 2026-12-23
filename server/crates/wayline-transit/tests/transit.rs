#![allow(clippy::unwrap_used, reason = "test fixture assertions")]
//! End-to-end HTTP tests replaying multi-city MOTIS fixtures against the five transit endpoints.

use std::sync::{Arc, Mutex};

use axum::{
    Json, Router,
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
    DeparturesResponse, TransitAlertsResponse, TransitMode, TransitSource, TransitStopResponse,
    TransitTripResponse, TripsResponse,
};
use wayline_transit::{Config, Transit, TransitRoutingMode};

const PLAN_CROSS_TZ: &str = include_str!("fixtures/plan-cross-tz-denver-chicago.json");
const STOPTIMES_LISBON: &str = include_str!("fixtures/stoptimes-lisbon.json");
const TRIP_LONDON_PARIS: &str = include_str!("fixtures/trip-london-paris.json");
const ALERTS_SAMPLE: &str = include_str!("fixtures/alerts-sample.json");

async fn spawn_mock_motis() -> (String, Arc<Mutex<Vec<(String, HeaderMap)>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let seen_clone = Arc::clone(&seen);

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
            get(|| async {
                (
                    StatusCode::OK,
                    [(axum::http::header::CONTENT_TYPE, "application/json")],
                    STOPTIMES_LISBON,
                )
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
        )
        .route(
            "/api/transit-alerts",
            get(|| async {
                (
                    StatusCode::OK,
                    [(axum::http::header::CONTENT_TYPE, "application/json")],
                    ALERTS_SAMPLE,
                )
            }),
        )
        .route(
            "/api/v1/geocode",
            get(|| async { Json(serde_json::json!([])) }),
        );

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        axum::serve(listener, app).await.expect("serve");
    });
    (format!("http://{addr}"), seen)
}

#[tokio::test]
async fn replays_multi_city_fixtures_across_all_five_endpoints() {
    let (motis_url, seen) = spawn_mock_motis().await;
    let config = Config {
        mode: TransitRoutingMode::Local,
        motis_url: motis_url.clone(),
        alerts_url: Some(format!("{motis_url}/api/transit-alerts")),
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

    // 5. GET /transit/alerts — active alert returned, expired alert filtered out.
    let res = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/transit/alerts?stop_id=stop-1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .expect("alerts response");
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
    let alerts: TransitAlertsResponse =
        serde_json::from_slice(&bytes).expect("TransitAlertsResponse");
    assert_eq!(alerts.alerts.len(), 1);
    assert_eq!(alerts.alerts[0].title, "Minor delays on Green Line");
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
