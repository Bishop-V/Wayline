//! How the server behaves for every module: routes, errors, limits and headers.

mod common;

use std::net::{IpAddr, SocketAddr};

use axum::{
    body::Body,
    extract::ConnectInfo,
    http::{Request, StatusCode, header},
};
use common::{get_path, json, send, server};

const PROBLEM: &str = "application/problem+json";

fn content_type(response: &axum::response::Response) -> &str {
    response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
}

async fn get_path_from(
    router: &axum::Router,
    path: &str,
    address: IpAddr,
) -> axum::response::Response {
    let mut request = Request::get(path)
        .body(Body::empty())
        .expect("a valid request");
    request
        .extensions_mut()
        .insert(ConnectInfo(SocketAddr::new(address, 40_000)));
    send(router, request).await
}

#[tokio::test]
async fn health_and_module_routes_answer() {
    let (router, _) = server("[modules.probe]\n").await;
    assert_eq!(get_path(&router, "/healthz").await.status(), StatusCode::OK);
    let response = get_path(&router, "/api/wayline/v1/probe/abc").await;
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.headers().contains_key("x-request-id"));
}

#[tokio::test]
async fn readyz_reports_modules_that_are_not_ready() {
    let (router, _) = server("[modules.probe]\nready = true\n").await;
    assert_eq!(get_path(&router, "/readyz").await.status(), StatusCode::OK);

    let (router, _) = server("[modules.probe]\nready = false\n").await;
    let response = get_path(&router, "/readyz").await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    let body = json(response).await;
    assert_eq!(body["ready"], false);
    assert_eq!(body["not_ready"][0]["module"], "probe");
    assert_eq!(body["not_ready"][0]["reason"], "still loading");
}

#[tokio::test]
async fn meta_lists_modules_and_limits() {
    let (router, _) =
        server("[server.rate_limit]\nrequests_per_minute = 42\n[modules.probe]\n").await;
    let response = get_path(&router, "/api/wayline/v1/meta").await;
    assert_eq!(response.status(), StatusCode::OK);
    let body = json(response).await;
    assert_eq!(body["modules"], serde_json::json!(["probe"]));
    assert_eq!(body["api_versions"], serde_json::json!(["v1"]));
    assert_eq!(body["limits"]["requests_per_minute"], 42);
}

#[tokio::test]
async fn unknown_paths_are_problems_with_the_request_id() {
    let (router, _) = server("").await;
    for path in ["/nothing-here", "/api/wayline/v1/nothing-here"] {
        let response = get_path(&router, path).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        assert_eq!(content_type(&response), PROBLEM);
        let id = response
            .headers()
            .get("x-request-id")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
            .expect("a request id header");
        let body = json(response).await;
        assert_eq!(body["type"], "/api/wayline/v1/problems/not-found");
        assert_eq!(body["request_id"], id.as_str());
    }
}

#[tokio::test]
async fn the_clients_request_id_is_replaced() {
    let (router, _) = server("").await;
    let response = send(
        &router,
        Request::get("/healthz")
            .header("x-request-id", "chosen-by-client")
            .body(Body::empty())
            .expect("a valid request"),
    )
    .await;
    let id = response.headers().get("x-request-id").expect("an id");
    assert_ne!(id, "chosen-by-client");
}

#[tokio::test]
async fn wrong_methods_are_problems_and_keep_allow() {
    let (router, _) = server("[modules.probe]\n").await;
    let response = send(
        &router,
        Request::delete("/api/wayline/v1/meta")
            .body(Body::empty())
            .expect("a valid request"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert!(response.headers().contains_key(header::ALLOW));
    assert_eq!(content_type(&response), PROBLEM);
    assert_eq!(
        json(response).await["type"],
        "/api/wayline/v1/problems/method-not-allowed"
    );
}

#[tokio::test]
async fn large_bodies_are_refused() {
    let (router, _) = server("[server]\nbody_limit_bytes = 1024\n[modules.probe]\n").await;
    let response = send(
        &router,
        Request::post("/api/wayline/v1/probe/echo")
            .header(header::CONTENT_LENGTH, "2048")
            .body(Body::from(vec![b'x'; 2048]))
            .expect("a valid request"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(
        json(response).await["type"],
        "/api/wayline/v1/problems/too-large"
    );
}

#[tokio::test]
async fn panics_become_internal_problems() {
    let (router, metrics) = server("[modules.probe]\n").await;
    let response = get_path(&router, "/api/wayline/v1/probe/panic").await;
    assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    let body = json(response).await;
    assert_eq!(body["type"], "/api/wayline/v1/problems/internal");
    assert!(body["request_id"].is_string());
    assert!(metrics.render().contains("status=\"5xx\"} 1"));
    // The server still answers afterwards.
    assert_eq!(get_path(&router, "/healthz").await.status(), StatusCode::OK);
}

#[tokio::test]
async fn slow_requests_time_out() {
    let (router, _) = server("[server]\nrequest_timeout_ms = 50\n[modules.probe]\n").await;
    let response = get_path(&router, "/api/wayline/v1/probe/slow").await;
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        json(response).await["type"],
        "/api/wayline/v1/problems/timed-out"
    );
}

#[tokio::test]
async fn api_requests_are_rate_limited_with_headers() {
    let (router, _) =
        server("[server.rate_limit]\nrequests_per_minute = 2\n[modules.probe]\n").await;
    let first = get_path(&router, "/api/wayline/v1/probe/a").await;
    assert_eq!(first.status(), StatusCode::OK);
    assert_eq!(
        first.headers().get("ratelimit-policy").expect("a policy"),
        "\"default\";q=2;w=60"
    );
    let remaining = first.headers().get("ratelimit").expect("a limit header");
    assert!(
        remaining
            .to_str()
            .expect("text")
            .starts_with("\"default\";r=1;t=")
    );

    assert_eq!(
        get_path(&router, "/api/wayline/v1/probe/b").await.status(),
        StatusCode::OK
    );
    let limited = get_path(&router, "/api/wayline/v1/probe/c").await;
    assert_eq!(limited.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(limited.headers().contains_key(header::RETRY_AFTER));
    assert_eq!(
        json(limited).await["type"],
        "/api/wayline/v1/problems/rate-limited"
    );

    // Health checks are never limited.
    assert_eq!(get_path(&router, "/healthz").await.status(), StatusCode::OK);
}

#[tokio::test]
async fn the_old_geocoder_path_counts_toward_the_limit() {
    let (router, _) = server("[server.rate_limit]\nrequests_per_minute = 1\n").await;
    let first = get_path(&router, "/api/geocode?q=anything").await;
    assert!(first.headers().contains_key("ratelimit"));
    assert_eq!(
        get_path(&router, "/api/geocode?q=anything").await.status(),
        StatusCode::TOO_MANY_REQUESTS
    );
}

#[tokio::test]
async fn api_rate_limits_ipv6_visitors_by_their_network() {
    let (router, _) =
        server("[server.rate_limit]\nrequests_per_minute = 1\n[modules.probe]\n").await;
    let request = "/api/wayline/v1/probe/visitor";

    assert_eq!(
        get_path_from(
            &router,
            request,
            "2001:db8:1:2:aaaa::1".parse().expect("an IPv6 address")
        )
        .await
        .status(),
        StatusCode::OK
    );
    assert_eq!(
        get_path_from(
            &router,
            request,
            "2001:db8:1:2:bbbb::9".parse().expect("an IPv6 address")
        )
        .await
        .status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(
        get_path_from(
            &router,
            request,
            "2001:db8:1:3::1".parse().expect("an IPv6 address")
        )
        .await
        .status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn public_reads_answer_any_origin_without_credentials() {
    let (router, _) = server("").await;
    let response = send(
        &router,
        Request::get("/api/wayline/v1/meta")
            .header(header::ORIGIN, "https://campus.example.edu")
            .body(Body::empty())
            .expect("a valid request"),
    )
    .await;
    assert_eq!(
        response
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .expect("an allowed origin"),
        "*"
    );
    assert!(
        !response
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
    );
}

#[tokio::test]
async fn the_server_document_is_served_in_both_places() {
    let (router, _) = server(
        "[server.identity]\nid = \"campus.example.edu\"\nname = \"Example campus\"\n\
         operator = \"Example University\"\ncontact = \"maps@example.edu\"\nkind = \"overlay\"\n\
         coverage = [[[-1.0, 50.0], [-0.9, 50.0], [-0.9, 50.1], [-1.0, 50.0]]]\nfloors = [-1, 4]\n\
         transit_credit = \" Campus shuttle timetables. \"\n",
    )
    .await;
    let document = json(get_path(&router, "/.well-known/wayline-server").await).await;
    assert_eq!(document["id"], "campus.example.edu");
    assert_eq!(document["kind"], "overlay");
    assert_eq!(document["access"], serde_json::json!({"kind": "public"}));
    assert_eq!(document["coverage"]["type"], "MultiPolygon");
    assert_eq!(
        document["coverage"]["coordinates"][0][0][1],
        serde_json::json!([-0.9, 50.0])
    );
    assert_eq!(
        document["floors"],
        serde_json::json!({"lowest": -1, "highest": 4})
    );
    assert_eq!(document["transit_credit"], "Campus shuttle timetables.");
    assert!(document.get("key").is_none());

    let meta = json(get_path(&router, "/api/wayline/v1/meta").await).await;
    assert_eq!(meta["server"], document);
}

#[tokio::test]
async fn the_openapi_description_is_served() {
    let (router, _) = server("").await;
    let response = get_path(&router, "/api/wayline/v1/openapi.json").await;
    assert_eq!(content_type(&response), "application/json");
    let spec = json(response).await;
    assert!(spec["paths"]["/api/wayline/v1/meta"]["get"].is_object());
    assert!(spec["components"]["schemas"]["ServerDocument"].is_object());
}

#[test]
fn the_stored_openapi_file_is_current() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../openapi.json");
    let stored = std::fs::read_to_string(path).unwrap_or_default();
    assert!(
        stored == wayline_server::openapi_json(),
        "server/openapi.json is out of date: run `cargo xtask spec` and commit the result"
    );
}

#[tokio::test]
async fn metrics_use_route_templates() {
    let (router, metrics) = server("[modules.probe]\n").await;
    get_path(&router, "/api/wayline/v1/probe/first").await;
    get_path(&router, "/api/wayline/v1/probe/second").await;
    let text = metrics.render();
    assert!(
        text.contains(
            "wayline_http_requests_total{route=\"/api/wayline/v1/probe/{id}\",method=\"GET\",status=\"2xx\"} 2"
        ),
        "{text}"
    );
}

#[tokio::test]
async fn each_module_can_state_its_own_area() {
    let (router, _) = server(
        "[server.identity]\ncoverage = [[[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 0.0]]]\n\
         [modules.probe]\ncoverage = [[[1.0, 1.0], [2.0, 1.0], [2.0, 2.0], [1.0, 1.0]]]\n",
    )
    .await;
    let document = json(get_path(&router, "/.well-known/wayline-server").await).await;
    assert_eq!(document["modules"], serde_json::json!(["probe"]));
    assert_eq!(document["module_coverage"]["probe"]["type"], "MultiPolygon");
    assert_eq!(
        document["module_coverage"]["probe"]["coordinates"][0][0][1],
        serde_json::json!([2.0, 1.0])
    );

    let (whole_area, _) = server("[modules.probe]\n").await;
    let document = json(get_path(&whole_area, "/.well-known/wayline-server").await).await;
    assert_eq!(document["modules"], serde_json::json!(["probe"]));
    assert!(document.get("module_coverage").is_none());
}
