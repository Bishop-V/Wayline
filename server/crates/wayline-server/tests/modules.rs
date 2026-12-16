//! The real modules, as `build_modules` wires them: each gets the server's identity, and the
//! server's area unless its own section states one.

use std::sync::Arc;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use tower::ServiceExt;
use wayline_kit::{Metrics, Settings, Shared};
use wayline_server::{App, build_modules, router};

/// An address nothing listens on, so a request that gets past the module's checks fails to
/// reach the engine instead of reaching the network.
fn nowhere() -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = listener.local_addr().expect("address");
    format!("http://{address}")
}

async fn server(settings: &str) -> Router {
    let mut settings = Settings::from_toml(settings).expect("valid test settings");
    let modules = build_modules(&mut settings, &Shared::new(), false)
        .await
        .expect("modules build");
    let app = Arc::new(App::new(
        settings.server,
        modules,
        Arc::new(Metrics::default()),
    ));
    router(app)
}

/// Posts a walking route from Lisbon's Baixa to the destination, and returns the status and
/// the problem type.
async fn route_to(router: &Router, destination: [f64; 2]) -> (StatusCode, String) {
    let body = serde_json::json!({ "mode": "walk", "stops": [[-9.1393, 38.7105], destination] });
    let response = router
        .clone()
        .oneshot(
            Request::post("/api/wayline/v1/routes")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .expect("request"),
        )
        .await
        .expect("answer");
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let problem: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_default();
    (
        status,
        problem["type"].as_str().unwrap_or_default().to_owned(),
    )
}

const LISBON: &str = "[[[-9.5, 38.6], [-8.9, 38.6], [-8.9, 38.9], [-9.5, 38.9], [-9.5, 38.6]]]";
const PORTUGAL: &str = "[[[-9.6, 36.9], [-6.1, 36.9], [-6.1, 42.2], [-9.6, 42.2], [-9.6, 36.9]]]";
const PORTO: [f64; 2] = [-8.611, 41.149];

#[tokio::test]
async fn routing_keeps_to_the_servers_area() {
    let url = nowhere();
    let router = server(&format!(
        "[server.identity]\nid = \"maps.example.org\"\ncoverage = {LISBON}\n\
         [modules.routing]\nenabled = true\nvalhalla_url = \"{url}\"\n"
    ))
    .await;
    let (status, kind) = route_to(&router, PORTO).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(kind, "/api/wayline/v1/problems/outside-coverage");
    // Inside the area, the request gets as far as the engine, which isn't there.
    let (status, kind) = route_to(&router, [-9.1427, 38.7369]).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(kind, "/api/wayline/v1/problems/upstream-unavailable");
}

#[tokio::test]
async fn routing_can_state_its_own_area() {
    let url = nowhere();
    let router = server(&format!(
        "[server.identity]\nid = \"maps.example.org\"\ncoverage = {LISBON}\n\
         [modules.routing]\nenabled = true\nvalhalla_url = \"{url}\"\ncoverage = {PORTUGAL}\n"
    ))
    .await;
    let (status, kind) = route_to(&router, PORTO).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{kind}");
}
