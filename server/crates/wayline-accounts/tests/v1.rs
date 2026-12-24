//! Integration tests for the v1 account endpoints under `/account`.

use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr},
    sync::{Arc, Mutex},
};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, StatusCode, header},
    response::Response,
};
use serde_json::{Value, json};
use tower::ServiceExt as _;
use wayline_accounts::{
    CodeExchange, Config, MangroveIdentities, OsmFailure, OsmServer, OsmUser, Service, SqliteStore,
    v1_router,
};
use wayline_kit::{Private, Shared, UpstreamSettings, Visitor};

#[derive(Default)]
struct FakeOsm {
    users: Mutex<HashMap<String, OsmUser>>,
}

impl FakeOsm {
    fn allow(&self, code: &str, token: &str, id: i64, name: &str) {
        self.users.lock().expect("lock").insert(
            format!("{code}:{token}"),
            OsmUser {
                id,
                name: name.to_owned(),
            },
        );
    }
}

impl OsmServer for FakeOsm {
    fn available(&self) -> bool {
        true
    }

    async fn exchange(&self, exchange: &CodeExchange) -> Result<String, OsmFailure> {
        let prefix = format!("{}:", exchange.code);
        self.users
            .lock()
            .expect("lock")
            .keys()
            .find_map(|key| key.strip_prefix(&prefix).map(str::to_owned))
            .ok_or(OsmFailure::Refused)
    }

    async fn user(&self, token: &str) -> Result<OsmUser, OsmFailure> {
        let suffix = format!(":{token}");
        self.users
            .lock()
            .expect("lock")
            .iter()
            .find_map(|(key, user)| key.ends_with(&suffix).then(|| user.clone()))
            .ok_or(OsmFailure::NoDetails)
    }
    async fn picture(&self, _osm_id: i64) -> Result<Option<Vec<u8>>, OsmFailure> {
        let picture = image::RgbaImage::from_pixel(40, 40, image::Rgba([200, 30, 30, 255]));
        let mut out = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(picture)
            .write_to(&mut out, image::ImageFormat::Png)
            .expect("a PNG");
        Ok(Some(out.into_inner()))
    }
}

fn temp_db() -> (std::path::PathBuf, std::path::PathBuf) {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let count = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    let dir = std::env::temp_dir().join(format!(
        "wayline-accounts-v1-{}-{nanos}-{count}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("temp dir");
    let db = dir.join("accounts.db");
    (dir, db)
}

async fn setup() -> (Router, Arc<FakeOsm>, std::path::PathBuf) {
    setup_with_cookie_path("/").await
}

async fn setup_with_cookie_path(cookie_path: &str) -> (Router, Arc<FakeOsm>, std::path::PathBuf) {
    setup_with(cookie_path, None).await
}

async fn setup_with(
    cookie_path: &str,
    mangrove: Option<&str>,
) -> (Router, Arc<FakeOsm>, std::path::PathBuf) {
    let (dir, db) = temp_db();
    let config = Config {
        database: db,
        osm_client_id: String::from("test-client"),
        cookie_path: cookie_path.to_owned(),
        secure_cookies: false,
        ..Config::default()
    };
    let store = SqliteStore::open(&config.database)
        .await
        .expect("open store");
    let osm = Arc::new(FakeOsm::default());
    let osm_clone = Arc::clone(&osm);
    let mut service = Service::new(store, SharedOsm(osm_clone), config)
        .await
        .expect("service");
    if let Some(url) = mangrove {
        let upstream = Shared::new()
            .upstream("mangrove-test", &UpstreamSettings::default())
            .expect("upstream");
        service = service.with_identities(MangroveIdentities::new(upstream, url));
    }
    let service = Arc::new(service);
    (v1_router(service), osm, dir)
}

struct SharedOsm(Arc<FakeOsm>);

impl OsmServer for SharedOsm {
    fn available(&self) -> bool {
        self.0.available()
    }

    async fn exchange(&self, exchange: &CodeExchange) -> Result<String, OsmFailure> {
        self.0.exchange(exchange).await
    }

    async fn user(&self, token: &str) -> Result<OsmUser, OsmFailure> {
        self.0.user(token).await
    }

    async fn picture(&self, osm_id: i64) -> Result<Option<Vec<u8>>, OsmFailure> {
        self.0.picture(osm_id).await
    }
}

fn cookie_pair(response: &Response) -> Option<String> {
    response
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .map(str::to_owned)
}

async fn json_body(response: Response) -> (StatusCode, String, Option<String>, Value) {
    let status = response.status();
    let cache = response
        .headers()
        .get(header::CACHE_CONTROL)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let set_cookie = response
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let value: Value = serde_json::from_slice(&bytes).expect("json");
    (status, cache, set_cookie, value)
}

async fn send(
    router: &Router,
    method: Method,
    path: &str,
    cookie: Option<&str>,
    body: Option<Value>,
) -> Response {
    let mut builder = Request::builder().method(method).uri(path);
    if let Some(cookie) = cookie {
        builder = builder.header(header::COOKIE, cookie);
    }
    let body = match body {
        Some(value) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(value.to_string())
        }
        None => Body::empty(),
    };
    let mut req = builder.body(body).expect("request");
    req.extensions_mut()
        .insert(Visitor(Private::new(IpAddr::V4(Ipv4Addr::new(
            198, 51, 100, 10,
        )))));
    router.clone().oneshot(req).await.expect("response")
}

#[tokio::test]
async fn v1_account_lifecycle_and_password_change() {
    let (router, _osm, dir) = setup().await;

    // Signed out
    let (status, cache, _cookie, body) =
        json_body(send(&router, Method::GET, "/account", None, None).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache, "no-store");
    assert_eq!(body, json!({ "account": null }));

    // Register
    let resp = send(
        &router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "Gale", "password": "a long enough password" })),
    )
    .await;
    let cookie_a = cookie_pair(&resp).expect("session cookie");
    let (status, cache, set_cookie, body) = json_body(resp).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(cache, "no-store");
    let set_cookie = set_cookie.expect("Set-Cookie header");
    assert!(set_cookie.contains("Path=/"), "{set_cookie}");
    assert!(set_cookie.contains("HttpOnly"), "{set_cookie}");
    assert!(set_cookie.contains("SameSite=Lax"), "{set_cookie}");
    assert_eq!(body["account"]["username"], "Gale");
    assert_eq!(body["account"]["has_password"], true);
    assert!(body["account"]["created_at"].is_string());

    // Read current account
    let (status, _, _, body) =
        json_body(send(&router, Method::GET, "/account", Some(&cookie_a), None).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"]["username"], "Gale");

    // Duplicate username -> 409 conflict problem
    let resp = send(
        &router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "gale", "password": "a long enough password" })),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    let (_, _, _, body) = json_body(resp).await;
    assert_eq!(body["type"], "/api/wayline/v1/problems/conflict");

    // Sign in second session
    let resp = send(
        &router,
        Method::POST,
        "/account/sessions",
        None,
        Some(json!({ "username": "Gale", "password": "wrong password!" })),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    let (_, _, _, err) = json_body(resp).await;
    assert_eq!(err["type"], "/api/wayline/v1/problems/unauthorized");

    let resp = send(
        &router,
        Method::POST,
        "/account/sessions",
        None,
        Some(json!({ "username": "Gale", "password": "a long enough password" })),
    )
    .await;
    let cookie_b = cookie_pair(&resp).expect("second cookie");
    let (status, _, _, body) = json_body(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"]["username"], "Gale");

    // Change password from session A -> signs out session B
    let (status, _, _, _) = json_body(
        send(
            &router,
            Method::POST,
            "/account/password",
            Some(&cookie_a),
            Some(json!({
                "current": "a long enough password",
                "password": "a brand new password!"
            })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (_, _, _, body_b) =
        json_body(send(&router, Method::GET, "/account", Some(&cookie_b), None).await).await;
    assert_eq!(body_b["account"], Value::Null);

    // Sign out session A
    let resp = send(
        &router,
        Method::DELETE,
        "/account/sessions/current",
        Some(&cookie_a),
        None,
    )
    .await;
    let (status, _, set_cookie, body) = json_body(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"], Value::Null);
    let cleared = set_cookie.expect("cleared cookie");
    assert!(cleared.contains("Max-Age=0"), "{cleared}");
    assert!(cleared.contains("Path=/"), "{cleared}");

    // Sign back in with new password and delete account
    let resp = send(
        &router,
        Method::POST,
        "/account/sessions",
        None,
        Some(json!({ "username": "Gale", "password": "a brand new password!" })),
    )
    .await;
    let cookie_c = cookie_pair(&resp).expect("cookie c");
    let resp = send(
        &router,
        Method::DELETE,
        "/account",
        Some(&cookie_c),
        Some(json!({ "password": "a brand new password!" })),
    )
    .await;
    let (status, _, set_cookie, body) = json_body(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"], Value::Null);
    assert!(set_cookie.expect("clear").contains("Max-Age=0"));

    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn an_old_cookie_sent_first_does_not_hide_the_live_session() {
    let (router, _osm, dir) = setup().await;
    let resp = send(
        &router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "Gale", "password": "a long enough password" })),
    )
    .await;
    let live = cookie_pair(&resp).expect("session cookie");
    // The old accounts service set its cookie on a narrower path, so browsers send that one first.
    let both = format!("wayline_session={}; {live}", "a".repeat(43));
    let (_, _, _, body) =
        json_body(send(&router, Method::GET, "/account", Some(&both), None).await).await;
    assert_eq!(body["account"]["username"], "Gale");
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn cookies_are_limited_to_the_configured_path() {
    let (router, _osm, dir) = setup_with_cookie_path("/wayline/").await;
    let resp = send(
        &router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "Gale", "password": "a long enough password" })),
    )
    .await;
    let set_cookie = resp
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|value| value.to_str().ok())
        .expect("Set-Cookie header");
    assert!(set_cookie.contains("Path=/wayline/"), "{set_cookie}");
    let cookie = cookie_pair(&resp).expect("session cookie");

    let resp = send(
        &router,
        Method::DELETE,
        "/account/sessions/current",
        Some(&cookie),
        None,
    )
    .await;
    let clear_cookie = resp
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|value| value.to_str().ok())
        .expect("cleared cookie");
    assert!(clear_cookie.contains("Path=/wayline/"), "{clear_cookie}");
    assert!(clear_cookie.contains("Max-Age=0"), "{clear_cookie}");
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn v1_osm_sign_in_credentials_link_and_unlink() {
    let (router, osm, dir) = setup().await;
    osm.allow("code-1", "tok-1", 42, "Mapper One");
    osm.allow("code-2", "tok-2", 99, "Mapper Two");

    // Sign in with OpenStreetMap -> creates OSM-only account
    let resp = send(
        &router,
        Method::POST,
        "/account/osm",
        None,
        Some(json!({
            "server": "https://api.openstreetmap.org",
            "code": "code-1",
            "verifier": "verifier-1",
            "redirect_uri": "https://maps.example.org/osm-login.html",
            "link": false
        })),
    )
    .await;
    let cookie = cookie_pair(&resp).expect("osm cookie");
    let (status, _, _, body) = json_body(resp).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["token"], "tok-1");
    assert_eq!(body["user"]["id"], 42);
    assert_eq!(body["account"]["has_password"], false);
    assert_eq!(body["account"]["osm"]["id"], 42);

    // Can't unlink OSM without a password
    let resp = send(&router, Method::DELETE, "/account/osm", Some(&cookie), None).await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    // Add username and password via PATCH /account
    let (status, _, _, body) = json_body(
        send(
            &router,
            Method::PATCH,
            "/account",
            Some(&cookie),
            Some(json!({ "username": "mapper1", "password": "long enough password" })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"]["username"], "mapper1");
    assert_eq!(body["account"]["has_password"], true);
    assert_eq!(body["account"]["osm"]["id"], 42);
    assert_eq!(body["account"]["picture"], "letter");

    // A linked account can show its OpenStreetMap picture
    let (status, _, _, body) = json_body(
        send(
            &router,
            Method::PUT,
            "/account/picture",
            Some(&cookie),
            Some(json!({ "picture": "osm" })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"]["picture"], "osm");
    assert_eq!(body["account"]["picture_source"], "osm");
    assert!(body["account"]["picture_version"].is_i64());
    let resp = send(
        &router,
        Method::GET,
        "/account/picture/image",
        Some(&cookie),
        None,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.headers()[header::CONTENT_TYPE], "image/png");
    assert!(
        resp.headers()[header::CACHE_CONTROL]
            .to_str()
            .is_ok_and(|value| value.starts_with("private"))
    );

    // An uploaded picture shows as the letter to older clients, and as `upload` in picture_source
    let upload = osm.picture(0).await.expect("picture").expect("bytes");
    let mut req = Request::builder()
        .method(Method::PUT)
        .uri("/account/picture/image")
        .header(header::COOKIE, &cookie)
        .header(header::CONTENT_TYPE, "image/png")
        .body(Body::from(upload))
        .expect("request");
    req.extensions_mut()
        .insert(Visitor(Private::new(IpAddr::V4(Ipv4Addr::new(
            198, 51, 100, 10,
        )))));
    let (status, _, _, body) =
        json_body(router.clone().oneshot(req).await.expect("response")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"]["picture"], "letter");
    assert_eq!(body["account"]["picture_source"], "upload");

    // Linking a second OSM account while already linked returns link_error
    let (status, _, _, body) = json_body(
        send(
            &router,
            Method::POST,
            "/account/osm",
            Some(&cookie),
            Some(json!({
                "server": "https://api.openstreetmap.org",
                "code": "code-2",
                "verifier": "verifier-2",
                "redirect_uri": "https://maps.example.org/osm-login.html",
                "link": true
            })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["link_error"].is_string());

    // Now unlink succeeds
    let (status, _, _, body) =
        json_body(send(&router, Method::DELETE, "/account/osm", Some(&cookie), None).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"]["osm"], Value::Null);
    // Unlinking takes the OpenStreetMap picture away too
    assert_eq!(body["account"]["picture"], "letter");

    // OSM-only account can be deleted with an empty body
    let resp = send(
        &router,
        Method::POST,
        "/account/osm",
        None,
        Some(json!({
            "server": "https://api.openstreetmap.org",
            "code": "code-2",
            "verifier": "verifier-2",
            "redirect_uri": "https://maps.example.org/osm-login.html",
            "link": false
        })),
    )
    .await;
    let osm_only_cookie = cookie_pair(&resp).expect("osm-only cookie");
    let (status, _, _, body) = json_body(
        send(
            &router,
            Method::DELETE,
            "/account",
            Some(&osm_only_cookie),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"], Value::Null);

    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn v1_rejects_cross_site_and_non_json_requests() {
    let (router, _osm, dir) = setup().await;

    let mut req = Request::builder()
        .method(Method::POST)
        .uri("/account/sessions")
        .header(header::CONTENT_TYPE, "application/json")
        .header("sec-fetch-site", "cross-site")
        .body(Body::from(
            r#"{"username":"gale","password":"password123"}"#,
        ))
        .expect("request");
    req.extensions_mut()
        .insert(Visitor(Private::new(IpAddr::V4(Ipv4Addr::new(
            198, 51, 100, 10,
        )))));
    let resp = router.clone().oneshot(req).await.expect("response");
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    let (_, _, _, body) = json_body(resp).await;
    assert_eq!(body["type"], "/api/wayline/v1/problems/forbidden");

    let mut req = Request::builder()
        .method(Method::POST)
        .uri("/account/sessions")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(Body::from("username=gale&password=password123"))
        .expect("request");
    req.extensions_mut()
        .insert(Visitor(Private::new(IpAddr::V4(Ipv4Addr::new(
            198, 51, 100, 10,
        )))));
    let resp = router.clone().oneshot(req).await.expect("response");
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);

    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn v1_picture_needs_a_sign_in_and_a_linked_openstreetmap_account() {
    let (router, _osm, dir) = setup().await;
    let picture = |value: &str| Some(json!({ "picture": value }));

    let resp = send(
        &router,
        Method::PUT,
        "/account/picture",
        None,
        picture("letter"),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    let resp = send(
        &router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "Wren", "password": "a long enough password" })),
    )
    .await;
    let cookie = cookie_pair(&resp).expect("session cookie");

    let resp = send(
        &router,
        Method::PUT,
        "/account/picture",
        Some(&cookie),
        picture("osm"),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    let resp = send(
        &router,
        Method::PUT,
        "/account/picture",
        Some(&cookie),
        picture("upload"),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    let (status, _, _, body) = json_body(
        send(
            &router,
            Method::PUT,
            "/account/picture",
            Some(&cookie),
            picture("letter"),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["account"]["picture"], "letter");

    let _ = std::fs::remove_dir_all(dir);
}

/// A review key made the way a browser makes one, as a JWK.
fn review_jwk() -> Value {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use ring::{
        rand::SystemRandom,
        signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair as _},
    };
    let rng = SystemRandom::new();
    let pkcs8 =
        EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).expect("a key");
    let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng)
        .expect("a key pair");
    let point = pair.public_key().as_ref();
    json!({
        "kty": "EC",
        "crv": "P-256",
        "x": URL_SAFE_NO_PAD.encode(&point[1..33]),
        "y": URL_SAFE_NO_PAD.encode(&point[33..65]),
        "d": URL_SAFE_NO_PAD.encode(&pkcs8.as_ref()[36..68]),
    })
}

#[tokio::test]
async fn every_browser_of_an_account_gets_the_same_review_key() {
    let (router, _osm, dir) = setup().await;

    let resp = send(&router, Method::GET, "/account/review-key", None, None).await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    let register = |username: &'static str| {
        let router = router.clone();
        async move {
            let resp = send(
                &router,
                Method::POST,
                "/account",
                None,
                Some(json!({ "username": username, "password": "a long enough password" })),
            )
            .await;
            assert_eq!(resp.status(), StatusCode::CREATED);
            cookie_pair(&resp).expect("session cookie")
        }
    };
    let first_browser = register("reviewer").await;
    let resp = send(
        &router,
        Method::POST,
        "/account/sessions",
        None,
        Some(json!({ "username": "reviewer", "password": "a long enough password" })),
    )
    .await;
    let second_browser = cookie_pair(&resp).expect("session cookie");

    let (status, cache, _, body) = json_body(
        send(
            &router,
            Method::GET,
            "/account/review-key",
            Some(&first_browser),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache, "no-store");
    assert_eq!(body, json!({ "old": [] }));

    // Both browsers write a first review: the first key sent is the one both get.
    let first_key = review_jwk();
    let (status, _, _, first) = json_body(
        send(
            &router,
            Method::POST,
            "/account/review-key",
            Some(&first_browser),
            Some(json!({ "key": first_key })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["current"]["key"]["d"], first_key["d"]);
    assert_eq!(first["current"]["key"]["metadata"], "Mangrove private key");
    assert!(
        first["current"]["public_key"]
            .as_str()
            .is_some_and(|pem| pem.starts_with("-----BEGIN PUBLIC KEY-----"))
    );
    let (_, _, _, second) = json_body(
        send(
            &router,
            Method::POST,
            "/account/review-key",
            Some(&second_browser),
            Some(json!({ "key": review_jwk() })),
        )
        .await,
    )
    .await;
    assert_eq!(second["current"], first["current"]);
    assert_eq!(second["old"], json!([]));

    // Another account can't claim that reviewer, and a key whose halves don't match is refused.
    let other = register("someone").await;
    let resp = send(
        &router,
        Method::POST,
        "/account/review-key",
        Some(&other),
        Some(json!({ "key": first_key })),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    let mut forged = review_jwk();
    forged["x"] = first_key["x"].clone();
    forged["y"] = first_key["y"].clone();
    let resp = send(
        &router,
        Method::POST,
        "/account/review-key",
        Some(&other),
        Some(json!({ "key": forged })),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    // Bringing another reviewer keeps the first as an old key; stopping keeps both.
    let brought = review_jwk();
    let (status, _, _, swapped) = json_body(
        send(
            &router,
            Method::PUT,
            "/account/review-key",
            Some(&first_browser),
            Some(json!({ "key": brought })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(swapped["current"]["key"]["x"], brought["x"]);
    assert_eq!(swapped["old"][0], first["current"]);
    let (status, _, _, stopped) = json_body(
        send(
            &router,
            Method::DELETE,
            "/account/review-key",
            Some(&second_browser),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(stopped.get("current").is_none());
    assert_eq!(stopped["old"].as_array().map(Vec::len), Some(2));

    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_picture_shows_with_reviews_only_under_the_current_review_key() {
    let (router, osm, dir) = setup().await;
    let resp = send(
        &router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "pictured", "password": "a long enough password" })),
    )
    .await;
    let cookie = cookie_pair(&resp).expect("session cookie");
    let mut req = Request::builder()
        .method(Method::PUT)
        .uri("/account/picture/image")
        .header(header::COOKIE, &cookie)
        .header(header::CONTENT_TYPE, "image/png")
        .body(Body::from(
            osm.picture(0).await.expect("picture").expect("bytes"),
        ))
        .expect("request");
    req.extensions_mut()
        .insert(Visitor(Private::new(IpAddr::V4(Ipv4Addr::new(
            198, 51, 100, 10,
        )))));
    assert_eq!(
        router
            .clone()
            .oneshot(req)
            .await
            .expect("response")
            .status(),
        StatusCode::OK
    );
    let ask = |kids: Vec<String>| {
        let router = router.clone();
        async move {
            json_body(
                send(
                    &router,
                    Method::POST,
                    "/reviewers/pictures",
                    None,
                    Some(json!({ "kids": kids })),
                )
                .await,
            )
            .await
        }
    };

    // No review key yet: the picture stays private.
    let (status, _, _, body) = ask(vec![String::from("-----BEGIN PUBLIC KEY-----x")]).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "pictures": [] }));

    let (_, _, _, keys) = json_body(
        send(
            &router,
            Method::POST,
            "/account/review-key",
            Some(&cookie),
            Some(json!({ "key": review_jwk() })),
        )
        .await,
    )
    .await;
    let kid = keys["current"]["public_key"]
        .as_str()
        .expect("a public key")
        .to_owned();
    let (_, _, _, body) = ask(vec![kid.clone(), String::from("someone else")]).await;
    assert_eq!(body["pictures"].as_array().map(Vec::len), Some(1));
    assert_eq!(body["pictures"][0]["kid"], kid.as_str());
    assert!(body["pictures"][0]["version"].is_i64());

    let path = format!(
        "/reviewers/picture?kid={}",
        url::form_urlencoded::byte_serialize(kid.as_bytes()).collect::<String>()
    );
    let resp = send(&router, Method::GET, &path, None, None).await;
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(resp.headers()[header::CONTENT_TYPE], "image/png");
    assert_eq!(resp.headers()[header::CACHE_CONTROL], "public, max-age=300");

    // After stopping the key, its reviews show no picture.
    send(
        &router,
        Method::DELETE,
        "/account/review-key",
        Some(&cookie),
        None,
    )
    .await;
    assert_eq!(ask(vec![kid.clone()]).await.3, json!({ "pictures": [] }));
    let resp = send(&router, Method::GET, &path, None, None).await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    let (status, _, _, _) = ask(vec![String::from("k"); 51]).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let _ = std::fs::remove_dir_all(dir);
}

async fn send_bearer(
    router: &Router,
    method: Method,
    path: &str,
    token: &str,
    body: Option<Value>,
) -> Response {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header(header::AUTHORIZATION, format!("Bearer {token}"));
    let body = match body {
        Some(value) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(value.to_string())
        }
        None => Body::empty(),
    };
    let mut req = builder.body(body).expect("request");
    req.extensions_mut()
        .insert(Visitor(Private::new(IpAddr::V4(Ipv4Addr::new(
            198, 51, 100, 11,
        )))));
    router.clone().oneshot(req).await.expect("response")
}

#[tokio::test]
async fn a_device_signs_in_with_its_own_token_and_can_be_signed_out() {
    let (router, osm, dir) = setup().await;
    let resp = send(
        &router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "phone-owner", "password": "long enough password" })),
    )
    .await;
    let browser = cookie_pair(&resp).expect("browser cookie");

    // A bad device name is refused before the password is checked.
    let resp = send(
        &router,
        Method::POST,
        "/account/sessions",
        None,
        Some(json!({ "username": "phone-owner", "password": "long enough password", "device_name": " " })),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

    // Signing in with a device name gives a token, once, and no cookie.
    let (status, _, set_cookie, body) = json_body(
        send(
            &router,
            Method::POST,
            "/account/sessions",
            None,
            Some(json!({ "username": "phone-owner", "password": "long enough password", "device_name": "  Pixel 7 Pro " })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(set_cookie, None);
    assert_eq!(body["account"]["username"], "phone-owner");
    let token = body["device_token"]
        .as_str()
        .expect("a device token")
        .to_owned();
    assert_eq!(token.len(), 43);

    // The token works as a bearer token, and never sets a cookie.
    let (status, _, set_cookie, body) =
        json_body(send_bearer(&router, Method::GET, "/account", &token, None).await).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(set_cookie, None);
    assert_eq!(body["account"]["username"], "phone-owner");
    assert!(body.get("device_token").is_none());

    // A browser's cookie value isn't accepted as a token, and a bad token is signed out.
    let cookie_value = browser
        .split_once('=')
        .map(|(_, value)| value.to_owned())
        .expect("value");
    let (_, _, _, body) =
        json_body(send_bearer(&router, Method::GET, "/account", &cookie_value, None).await).await;
    assert_eq!(body, json!({ "account": null }));
    let (_, _, _, body) =
        json_body(send_bearer(&router, Method::GET, "/account", "not-a-token", None).await).await;
    assert_eq!(body, json!({ "account": null }));

    // The browser lists the device by name, and it isn't the current one there.
    let (status, _, _, body) = json_body(
        send(
            &router,
            Method::GET,
            "/account/devices",
            Some(&browser),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let devices = body["devices"].as_array().expect("devices");
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0]["name"], "Pixel 7 Pro");
    assert_eq!(devices[0]["current"], false);
    let id = devices[0]["id"].as_str().expect("id").to_owned();
    assert_eq!(id.len(), 16);
    let (_, _, _, body) =
        json_body(send_bearer(&router, Method::GET, "/account/devices", &token, None).await).await;
    assert_eq!(body["devices"][0]["current"], true);

    // Signing in with OpenStreetMap from an app gives a token too.
    osm.allow("code-d", "tok-d", 7, "Phone Mapper");
    let (status, _, set_cookie, body) = json_body(
        send(
            &router,
            Method::POST,
            "/account/osm",
            None,
            Some(json!({
                "server": "https://api.openstreetmap.org", "code": "code-d", "verifier": "v",
                "redirect_uri": "https://maps.example.org/osm-login.html", "device_name": "Tablet"
            })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(set_cookie, None);
    assert_eq!(body["token"], "tok-d");
    assert!(body["device_token"].as_str().is_some());

    // The browser signs the device out, and its token stops working at once.
    let resp = send(
        &router,
        Method::DELETE,
        "/account/devices/0123456789abcdef",
        Some(&browser),
        None,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    let resp = send(
        &router,
        Method::DELETE,
        &format!("/account/devices/{id}"),
        Some(&browser),
        None,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::NO_CONTENT);
    let (_, _, _, body) =
        json_body(send_bearer(&router, Method::GET, "/account", &token, None).await).await;
    assert_eq!(body, json!({ "account": null }));
    let resp = send(&router, Method::GET, "/account/devices", None, None).await;
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    // A device can sign itself out, and a password change signs out every other device.
    let (_, _, _, body) = json_body(
        send(
            &router,
            Method::POST,
            "/account/sessions",
            None,
            Some(json!({ "username": "phone-owner", "password": "long enough password", "device_name": "Phone" })),
        )
        .await,
    )
    .await;
    let phone = body["device_token"].as_str().expect("token").to_owned();
    let resp = send(
        &router,
        Method::POST,
        "/account/password",
        Some(&browser),
        Some(json!({ "current": "long enough password", "password": "another long password" })),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let (_, _, _, body) =
        json_body(send_bearer(&router, Method::GET, "/account", &phone, None).await).await;
    assert_eq!(body, json!({ "account": null }));

    let (_, _, _, body) = json_body(
        send(
            &router,
            Method::POST,
            "/account/sessions",
            None,
            Some(json!({ "username": "phone-owner", "password": "another long password", "device_name": "Phone" })),
        )
        .await,
    )
    .await;
    let phone = body["device_token"].as_str().expect("token").to_owned();
    let resp = send_bearer(
        &router,
        Method::DELETE,
        "/account/sessions/current",
        &phone,
        None,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    let (_, _, _, body) =
        json_body(send_bearer(&router, Method::GET, "/account", &phone, None).await).await;
    assert_eq!(body, json!({ "account": null }));

    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn two_devices_sync_encrypted_items_and_converge() {
    let (router, _osm, dir) = setup().await;
    let resp = send(
        &router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "syncer", "password": "long enough password" })),
    )
    .await;
    let browser = cookie_pair(&resp).expect("cookie");
    let (_, _, _, body) = json_body(
        send(
            &router,
            Method::POST,
            "/account/sessions",
            None,
            Some(json!({ "username": "syncer", "password": "long enough password", "device_name": "Phone" })),
        )
        .await,
    )
    .await;
    let phone = body["device_token"].as_str().expect("token").to_owned();

    // Signed out, nothing syncs.
    assert_eq!(
        send(&router, Method::GET, "/sync/changes", None, None)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        send(&router, Method::GET, "/account/sync-key", None, None)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );

    // Both devices get the same key, the first time either asks.
    let (status, cache, _, key) = json_body(
        send(
            &router,
            Method::GET,
            "/account/sync-key",
            Some(&browser),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache, "no-store");
    assert_eq!(key["holder"], "server");
    assert_eq!(key["key"].as_str().expect("key").len(), 43);
    let (_, _, _, again) =
        json_body(send_bearer(&router, Method::GET, "/account/sync-key", &phone, None).await).await;
    assert_eq!(again, key);

    // Nothing synced yet.
    let (_, _, _, body) = json_body(
        send(
            &router,
            Method::GET,
            "/sync/changes?since=0",
            Some(&browser),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(body, json!({ "changes": [], "latest": 0, "more": false }));

    // The browser sends two items; the phone, offline from 0, changes one of them and removes another.
    let (status, _, _, body) = json_body(
        send(
            &router,
            Method::POST,
            "/sync/changes?since=0",
            Some(&browser),
            Some(json!({ "changes": [{ "item": "list-a", "data": "QUFB" }, { "item": "entry-1", "data": "QkJC" }] })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["latest"], 2);
    let (_, _, _, body) = json_body(
        send_bearer(
            &router,
            Method::POST,
            "/sync/changes?since=0",
            &phone,
            Some(json!({ "changes": [{ "item": "entry-1", "data": "Q0ND" }, { "item": "entry-2", "data": "RERE" }, { "item": "entry-2", "data": null }] })),
        )
        .await,
    )
    .await;
    // The phone's answer covers the browser's items too, each once, at its newest.
    assert_eq!(body["latest"], 5);
    assert_eq!(
        body["changes"],
        json!([
            { "item": "list-a", "seq": 1, "data": "QUFB" },
            { "item": "entry-1", "seq": 3, "data": "Q0ND" },
            { "item": "entry-2", "seq": 5, "data": null },
        ])
    );
    // The browser catches up from where it was and ends up the same.
    let (_, _, _, body) = json_body(
        send(
            &router,
            Method::GET,
            "/sync/changes?since=2",
            Some(&browser),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(
        body["changes"],
        json!([
            { "item": "entry-1", "seq": 3, "data": "Q0ND" },
            { "item": "entry-2", "seq": 5, "data": null },
        ])
    );
    assert_eq!(body["latest"], 5);

    // Changes that aren't ids and base64url ciphertext are refused, and so is a cross-site request.
    for bad in [
        json!({ "changes": [{ "item": "no spaces", "data": "QUFB" }] }),
        json!({ "changes": [{ "item": "x", "data": "not base64!" }] }),
        json!({ "changes": [{ "item": "x", "data": "" }] }),
    ] {
        let resp = send(
            &router,
            Method::POST,
            "/sync/changes",
            Some(&browser),
            Some(bad),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }
    let mut request = Request::builder()
        .method(Method::POST)
        .uri("/sync/changes")
        .header(header::COOKIE, &browser)
        .header(header::CONTENT_TYPE, "application/json")
        .header("sec-fetch-site", "cross-site")
        .body(Body::from(json!({ "changes": [] }).to_string()))
        .expect("request");
    request
        .extensions_mut()
        .insert(Visitor(Private::new(IpAddr::V4(Ipv4Addr::new(
            198, 51, 100, 12,
        )))));
    assert_eq!(
        router
            .clone()
            .oneshot(request)
            .await
            .expect("response")
            .status(),
        StatusCode::FORBIDDEN
    );

    // Another account sees none of it.
    let resp = send(
        &router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "someone-else", "password": "long enough password" })),
    )
    .await;
    let other = cookie_pair(&resp).expect("cookie");
    let (_, _, _, body) =
        json_body(send(&router, Method::GET, "/sync/changes", Some(&other), None).await).await;
    assert_eq!(body, json!({ "changes": [], "latest": 0, "more": false }));
    let (_, _, _, other_key) = json_body(
        send(
            &router,
            Method::GET,
            "/account/sync-key",
            Some(&other),
            None,
        )
        .await,
    )
    .await;
    assert_ne!(other_key["key"], key["key"]);

    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn sync_changes_come_in_pages() {
    let (router, _osm, dir) = setup().await;
    let resp = send(
        &router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "pager", "password": "long enough password" })),
    )
    .await;
    let cookie = cookie_pair(&resp).expect("cookie");
    for batch in 0..2 {
        let changes: Vec<Value> = (0..300)
            .map(|n| json!({ "item": format!("i{batch}-{n}"), "data": "QUFB" }))
            .collect();
        let resp = send(
            &router,
            Method::POST,
            "/sync/changes",
            Some(&cookie),
            Some(json!({ "changes": changes })),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
    }
    let (_, _, _, first) = json_body(
        send(
            &router,
            Method::GET,
            "/sync/changes?since=0",
            Some(&cookie),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(first["changes"].as_array().expect("changes").len(), 500);
    assert_eq!(first["more"], true);
    assert_eq!(first["latest"], 500);
    let (_, _, _, rest) = json_body(
        send(
            &router,
            Method::GET,
            "/sync/changes?since=500",
            Some(&cookie),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(rest["changes"].as_array().expect("changes").len(), 100);
    assert_eq!(rest["more"], false);
    assert_eq!(rest["latest"], 600);
    let too_many: Vec<Value> = (0..501)
        .map(|n| json!({ "item": format!("x{n}"), "data": "QUFB" }))
        .collect();
    let resp = send(
        &router,
        Method::POST,
        "/sync/changes",
        Some(&cookie),
        Some(json!({ "changes": too_many })),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn private_sync_takes_the_key_away_from_the_server_and_can_be_turned_off() {
    let (router, _osm, dir) = setup().await;
    let resp = send(
        &router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "private", "password": "long enough password" })),
    )
    .await;
    let cookie = cookie_pair(&resp).expect("cookie");
    let (_, _, _, key) = json_body(
        send(
            &router,
            Method::GET,
            "/account/sync-key",
            Some(&cookie),
            None,
        )
        .await,
    )
    .await;
    let resp = send(&router, Method::POST, "/sync/changes", Some(&cookie), Some(json!({ "changes": [{ "item": "a", "data": "QUFB" }, { "item": "b", "data": "QkJC" }] }))).await;
    assert_eq!(resp.status(), StatusCode::OK);
    let (_, _, _, body) = json_body(
        send(
            &router,
            Method::GET,
            "/account/sync-privacy",
            Some(&cookie),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(body, json!({ "private": false, "passkeys": [] }));

    // A passkey that isn't base64url is refused; a good one turns private sync on.
    let resp = send(
        &router,
        Method::PUT,
        "/account/sync-privacy",
        Some(&cookie),
        Some(json!({ "credential_id": "not base64!", "wrapped": "QUFB" })),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    let (status, _, _, body) = json_body(
        send(
            &router,
            Method::PUT,
            "/account/sync-privacy",
            Some(&cookie),
            Some(json!({ "credential_id": "Y3JlZC0x", "wrapped": "d3JhcHBlZA" })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "private": true, "passkeys": [{ "credential_id": "Y3JlZC0x", "wrapped": "d3JhcHBlZA" }] })
    );

    // The server holds no key now, and every item encrypted with the old one is removed, later in the log.
    let resp = send(
        &router,
        Method::GET,
        "/account/sync-key",
        Some(&cookie),
        None,
    )
    .await;
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    let (_, _, _, body) = json_body(
        send(
            &router,
            Method::GET,
            "/sync/changes?since=2",
            Some(&cookie),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(
        body["changes"],
        json!([{ "item": "a", "seq": 3, "data": null }, { "item": "b", "seq": 4, "data": null }])
    );

    // Another passkey can be added while it's on.
    let (_, _, _, body) = json_body(
        send(
            &router,
            Method::POST,
            "/account/sync-privacy/passkeys",
            Some(&cookie),
            Some(json!({ "credential_id": "Y3JlZC0y", "wrapped": "d3JhcHBlZDI" })),
        )
        .await,
    )
    .await;
    assert_eq!(body["passkeys"].as_array().expect("passkeys").len(), 2);

    // Turning it off hands a 32-byte key back to the server.
    let resp = send(
        &router,
        Method::DELETE,
        "/account/sync-privacy",
        Some(&cookie),
        Some(json!({ "key": "short" })),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    let new_key = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA";
    let (status, _, _, body) = json_body(
        send(
            &router,
            Method::DELETE,
            "/account/sync-privacy",
            Some(&cookie),
            Some(json!({ "key": new_key })),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "private": false, "passkeys": [] }));
    let (_, _, _, body) = json_body(
        send(
            &router,
            Method::GET,
            "/account/sync-key",
            Some(&cookie),
            None,
        )
        .await,
    )
    .await;
    assert_eq!(body["key"], new_key);
    assert_ne!(body["key"], key["key"]);
    let resp = send(
        &router,
        Method::POST,
        "/account/sync-privacy/passkeys",
        Some(&cookie),
        Some(json!({ "credential_id": "Y3JlZC0z", "wrapped": "d3JhcA" })),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::CONFLICT);
    assert_eq!(
        send(&router, Method::GET, "/account/sync-privacy", None, None)
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let _ = std::fs::remove_dir_all(dir);
}

/// A stand-in for Mangrove: which identity each key is bound to, and what each identity's
/// document lists.
#[derive(Clone, Default)]
struct FakeMangrove {
    bound: Arc<Mutex<HashMap<String, String>>>,
    listed: Arc<Mutex<HashMap<String, Vec<Value>>>>,
}

impl FakeMangrove {
    fn bind(&self, key: &str, did: &str) {
        self.bound
            .lock()
            .expect("lock")
            .insert(key.to_owned(), did.to_owned());
    }

    /// Lists a key in an identity's document, which its owner can do with any key.
    fn list(&self, did: &str, jwk: &Value) {
        self.listed
            .lock()
            .expect("lock")
            .entry(did.to_owned())
            .or_default()
            .push(json!({ "publicKeyJwk": jwk }));
    }

    async fn serve(&self) -> String {
        use axum::{
            extract::{Path, State},
            routing::get,
        };
        let app = Router::new()
            .route(
                "/issuer/{*key}",
                get(
                    |State(fake): State<FakeMangrove>, Path(key): Path<String>| async move {
                        let did = fake.bound.lock().expect("lock").get(&key).cloned();
                        axum::Json(json!({ "count": 1, "did": did }))
                    },
                ),
            )
            .route(
                "/identity/{did}",
                get(
                    |State(fake): State<FakeMangrove>, Path(did): Path<String>| async move {
                        let keys = fake.listed.lock().expect("lock").get(&did).cloned();
                        axum::Json(json!({ "document": { "verificationMethod": keys } }))
                    },
                ),
            )
            .with_state(self.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("listener");
        let url = format!("http://{}", listener.local_addr().expect("address"));
        tokio::spawn(async move { axum::serve(listener, app).await.expect("server") });
        url
    }
}

/// How Mangrove names the reviewer of a key.
fn kid_of(jwk: &Value) -> String {
    use base64::{
        Engine as _,
        engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    };
    let mut der = vec![
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08,
        0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04,
    ];
    for name in ["x", "y"] {
        der.extend(
            URL_SAFE_NO_PAD
                .decode(jwk[name].as_str().expect("coordinate"))
                .expect("base64"),
        );
    }
    format!(
        "-----BEGIN PUBLIC KEY-----{}-----END PUBLIC KEY-----",
        STANDARD.encode(der)
    )
}

/// An account with a picture and `jwk` as its review key. Answers its cookie.
async fn pictured_reviewer(router: &Router, osm: &FakeOsm, jwk: &Value) -> String {
    let resp = send(
        router,
        Method::POST,
        "/account",
        None,
        Some(json!({ "username": "linked", "password": "a long enough password" })),
    )
    .await;
    let cookie = cookie_pair(&resp).expect("session cookie");
    let mut request = Request::builder()
        .method(Method::PUT)
        .uri("/account/picture/image")
        .header(header::COOKIE, &cookie)
        .header(header::CONTENT_TYPE, "image/png")
        .body(Body::from(
            osm.picture(0).await.expect("picture").expect("bytes"),
        ))
        .expect("request");
    request
        .extensions_mut()
        .insert(Visitor(Private::new(IpAddr::V4(Ipv4Addr::new(
            198, 51, 100, 11,
        )))));
    let resp = router.clone().oneshot(request).await.expect("response");
    assert_eq!(resp.status(), StatusCode::OK);
    let resp = send(
        router,
        Method::POST,
        "/account/review-key",
        Some(&cookie),
        Some(json!({ "key": jwk })),
    )
    .await;
    assert_eq!(resp.status(), StatusCode::OK);
    cookie
}

async fn reviewers(router: &Router, cookie: Option<&str>, kid: &str) -> Value {
    let resp = send(
        router,
        Method::POST,
        "/reviewers/pictures",
        cookie,
        Some(json!({ "kids": [kid] })),
    )
    .await;
    let (status, _, _, body) = json_body(resp).await;
    assert_eq!(status, StatusCode::OK);
    body
}

async fn picture_status(router: &Router, kid: &str) -> StatusCode {
    let path = format!(
        "/reviewers/picture?kid={}",
        url::form_urlencoded::byte_serialize(kid.as_bytes()).collect::<String>()
    );
    send(router, Method::GET, &path, None, None).await.status()
}

/// The account's key and an earlier review's, after `link` has set Mangrove up.
async fn linked_case(
    link: impl FnOnce(&FakeMangrove, &Value, &Value),
) -> (Value, Value, StatusCode, String) {
    let (account, earlier) = (review_jwk(), review_jwk());
    let mangrove = FakeMangrove::default();
    link(&mangrove, &account, &earlier);
    let url = mangrove.serve().await;
    let (router, osm, dir) = setup_with("/", Some(&url)).await;
    let cookie = pictured_reviewer(&router, &osm, &account).await;
    let kid = kid_of(&earlier);
    let anyone = reviewers(&router, None, &kid).await;
    let owner = reviewers(&router, Some(&cookie), &kid).await;
    let status = picture_status(&router, &kid).await;
    let _ = std::fs::remove_dir_all(dir);
    (anyone, owner, status, kid)
}

#[tokio::test]
async fn a_review_by_a_key_of_the_same_mangrove_identity_is_the_accounts() {
    let (anyone, owner, status, kid) = linked_case(|mangrove, account, earlier| {
        mangrove.bind(&kid_of(account), "did:web:one.example");
        mangrove.bind(&kid_of(earlier), "did:web:one.example");
        mangrove.list("did:web:one.example", account);
    })
    .await;
    assert_eq!(anyone["pictures"][0]["kid"], kid.as_str());
    assert!(anyone.get("own").is_none(), "only its owner is told");
    assert_eq!(owner["own"], json!([kid]));
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn another_identity_cannot_borrow_an_accounts_picture_by_listing_its_key() {
    let (anyone, owner, status, _) = linked_case(|mangrove, account, earlier| {
        mangrove.bind(&kid_of(account), "did:web:one.example");
        mangrove.bind(&kid_of(earlier), "did:web:other.example");
        mangrove.list("did:web:other.example", account);
    })
    .await;
    assert_eq!(anyone, json!({ "pictures": [] }));
    assert_eq!(owner, json!({ "pictures": [] }));
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn keys_with_no_identity_match_nobody() {
    let (anyone, owner, status, _) = linked_case(|_, _, _| {}).await;
    assert_eq!(anyone, json!({ "pictures": [] }));
    assert_eq!(owner, json!({ "pictures": [] }));
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn reviews_show_as_before_when_mangrove_is_down() {
    // Nothing listens on the discard port.
    let (router, osm, dir) = setup_with("/", Some("http://127.0.0.1:9")).await;
    let account = review_jwk();
    let cookie = pictured_reviewer(&router, &osm, &account).await;
    let other = kid_of(&review_jwk());
    assert_eq!(
        reviewers(&router, Some(&cookie), &other).await,
        json!({ "pictures": [] })
    );
    let own = kid_of(&account);
    assert_eq!(
        reviewers(&router, None, &own).await["pictures"][0]["kid"],
        own.as_str()
    );
    assert_eq!(picture_status(&router, &own).await, StatusCode::OK);
    let _ = std::fs::remove_dir_all(dir);
}
