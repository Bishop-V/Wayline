//! Compatibility routes keep their old answers through the whole middleware stack.

use std::{net::SocketAddr, sync::Arc};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{Request, header},
};
use tower::ServiceExt as _;
use wayline_kit::{Metrics, Settings, Shared};
use wayline_server::{App, build_modules, router};

async fn server_with_accounts(folder: &std::path::Path) -> Router {
    let database = folder.join("accounts.db");
    let text = format!(
        "[modules.accounts]\ndatabase = {:?}\nsecure_cookies = false\n",
        database.to_string_lossy()
    );
    let mut settings = Settings::from_toml(&text).expect("valid settings");
    let modules = build_modules(&mut settings, &Shared::new(), false)
        .await
        .expect("accounts build");
    let app = Arc::new(App::new(
        settings.server,
        modules,
        Arc::new(Metrics::default()),
    ));
    router(app)
}

/// A folder of its own for each test. The tests run at once, and two can read the same clock
/// time, so a counter keeps their folders apart: one test removing its folder never takes
/// another's database with it.
fn temporary_folder() -> std::path::PathBuf {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let count = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    let folder = std::env::temp_dir().join(format!(
        "wayline-legacy-{}-{nanos}-{count}",
        std::process::id()
    ));
    std::fs::create_dir_all(&folder).expect("a temporary folder");
    folder
}

async fn post(router: &Router, path: &str, body: &str) -> axum::response::Response {
    let mut request = Request::post(path)
        .header(header::CONTENT_TYPE, "application/json")
        .header("x-forwarded-for", "198.51.100.4")
        .body(Body::from(body.to_owned()))
        .expect("a request");
    request
        .extensions_mut()
        .insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40_000))));
    router.clone().oneshot(request).await.expect("an answer")
}

#[tokio::test]
async fn account_paths_count_toward_the_visitors_rate_limit() {
    let folder = temporary_folder();
    let router = server_with_accounts(&folder).await;
    let mut statuses = Vec::new();
    for _ in 0..=wayline_kit::ServerSettings::default()
        .rate_limit
        .requests_per_minute
    {
        let request = Request::get("/api/account/me")
            .body(Body::empty())
            .expect("a request");
        let answer = router.clone().oneshot(request).await.expect("an answer");
        statuses.push(answer.status().as_u16());
    }
    assert_eq!(statuses.first(), Some(&200));
    assert_eq!(statuses.last(), Some(&429));
    let _ = std::fs::remove_dir_all(folder);
}

#[tokio::test]
async fn the_web_apps_account_paths_answer_as_the_node_service_did() {
    let folder = temporary_folder();
    let router = server_with_accounts(&folder).await;

    let me = router
        .clone()
        .oneshot(
            Request::get("/api/account/me")
                .body(Body::empty())
                .expect("a request"),
        )
        .await
        .expect("an answer");
    assert_eq!(me.status().as_u16(), 200);
    assert_eq!(
        me.headers()
            .get("x-wayline-accounts")
            .map(|value| value.as_bytes()),
        Some(&b"1"[..])
    );
    assert_eq!(
        me.headers()
            .get(header::CACHE_CONTROL)
            .map(|value| value.as_bytes()),
        Some(&b"no-store"[..])
    );
    assert!(me.headers().get("x-request-id").is_some());
    let body = to_bytes(me.into_body(), usize::MAX).await.expect("a body");
    assert_eq!(&body[..], br#"{"account":null}"#);

    // Errors keep their old JSON, not a problem body, so the web app can show the words.
    let refused = post(
        &router,
        "/api/account/register",
        r#"{"username":"x","password":"long enough password"}"#,
    )
    .await;
    assert_eq!(refused.status().as_u16(), 400);
    assert_eq!(
        refused
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.as_bytes()),
        Some(&b"application/json"[..])
    );
    let body = to_bytes(refused.into_body(), usize::MAX)
        .await
        .expect("a body");
    let body: serde_json::Value = serde_json::from_slice(&body).expect("JSON");
    assert!(
        body["error"]
            .as_str()
            .is_some_and(|text| text.starts_with("Usernames are"))
    );

    let created = post(
        &router,
        "/api/account/register",
        r#"{"username":"gale","password":"long enough password"}"#,
    )
    .await;
    assert_eq!(created.status().as_u16(), 200);
    assert!(
        created
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(
                |cookie| cookie.starts_with("wayline_session=") && cookie.contains("HttpOnly")
            )
    );

    // Paths beside the old ones are still the server's own.
    let other = router
        .clone()
        .oneshot(
            Request::get("/api/account")
                .body(Body::empty())
                .expect("a request"),
        )
        .await
        .expect("an answer");
    assert_eq!(other.status().as_u16(), 404);
    assert_eq!(
        other
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.as_bytes()),
        Some(&b"application/problem+json"[..])
    );

    let _ = std::fs::remove_dir_all(folder);
}

#[tokio::test]
async fn checking_settings_builds_nothing() {
    let folder = temporary_folder();
    let database = folder.join("never-made.db");
    let text = format!(
        "[modules.accounts]\ndatabase = {:?}\n",
        database.to_string_lossy()
    );
    let mut settings = Settings::from_toml(&text).expect("valid settings");
    let modules = build_modules(&mut settings, &Shared::new(), true)
        .await
        .expect("the section checks");
    assert_eq!(modules.names(), vec![String::from("accounts")]);
    assert!(!database.exists());
    let _ = std::fs::remove_dir_all(folder);
}

#[tokio::test]
async fn the_web_apps_geocode_path_answers_as_the_node_middleware_did() {
    // A geocoder that is never reached: a bad search is refused before any call, and an
    // unreachable geocoder is a bare 503, not a problem document.
    let text = "[modules.search]\nphoton_url = \"http://127.0.0.1:9/api/\"\n\n\
                [modules.search.http]\ntimeout_ms = 500\n";
    let mut settings = Settings::from_toml(text).expect("valid settings");
    let modules = build_modules(&mut settings, &Shared::new(), false)
        .await
        .expect("search builds");
    let app = Arc::new(App::new(
        settings.server,
        modules,
        Arc::new(Metrics::default()),
    ));
    let router = router(app);

    for (path, status) in [("/api/geocode", 400), ("/api/geocode?q=Riverton", 503)] {
        let mut request = Request::get(path).body(Body::empty()).expect("a request");
        request
            .extensions_mut()
            .insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40_000))));
        let response = router.clone().oneshot(request).await.expect("an answer");
        assert_eq!(response.status().as_u16(), status, "{path}");
        let body = to_bytes(response.into_body(), 1 << 16)
            .await
            .expect("a body");
        assert!(body.is_empty(), "{path} answered with a body");
    }
}

#[tokio::test]
async fn v1_account_endpoints_share_database_with_legacy_routes() {
    let folder = temporary_folder();
    let router = server_with_accounts(&folder).await;

    let mut create = Request::post("/api/wayline/v1/account")
        .header(header::CONTENT_TYPE, "application/json")
        .header("x-forwarded-for", "198.51.100.8")
        .body(Body::from(
            r#"{"username":"river","password":"a long enough password"}"#,
        ))
        .expect("a request");
    create
        .extensions_mut()
        .insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40_000))));
    let created = router.clone().oneshot(create).await.expect("an answer");
    assert_eq!(created.status().as_u16(), 201);
    let cookie = created
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .expect("session cookie")
        .to_owned();

    let v1_me = router
        .clone()
        .oneshot(
            Request::get("/api/wayline/v1/account")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .expect("a request"),
        )
        .await
        .expect("an answer");
    assert_eq!(v1_me.status().as_u16(), 200);
    let body = to_bytes(v1_me.into_body(), usize::MAX)
        .await
        .expect("a body");
    let body: serde_json::Value = serde_json::from_slice(&body).expect("JSON");
    assert_eq!(body["account"]["username"], "river");
    assert_eq!(body["account"]["has_password"], true);

    let legacy_me = router
        .clone()
        .oneshot(
            Request::get("/api/account/me")
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .expect("a request"),
        )
        .await
        .expect("an answer");
    assert_eq!(legacy_me.status().as_u16(), 200);
    let body = to_bytes(legacy_me.into_body(), usize::MAX)
        .await
        .expect("a body");
    let body: serde_json::Value = serde_json::from_slice(&body).expect("JSON");
    assert_eq!(body["account"]["username"], "river");
    assert_eq!(body["account"]["hasPassword"], true);

    let _ = std::fs::remove_dir_all(folder);
}
