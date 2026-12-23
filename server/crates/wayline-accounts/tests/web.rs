//! The Node accounts service's tests, run against this module through `/api/account/*`.

use std::{
    net::{IpAddr, Ipv4Addr},
    sync::{Arc, Mutex, PoisonError},
};

use axum::{
    Extension, Json, Router,
    body::{Body, to_bytes},
    http::{Request, header},
    routing::{get, post},
};
use serde_json::{Value, json};
use tower::ServiceExt as _;
use wayline_accounts::{
    Accounts, CodeExchange, Config, OsmFailure, OsmServer, OsmUser, Service, SqliteStore,
    legacy_router,
};
use wayline_kit::{Module, Private, Shared as ServerShared, Visitor};

const OSM_API: &str = "https://api.osm.example";

/// OpenStreetMap as the tests need it: two users, and a record of every code exchange.
#[derive(Debug, Default)]
struct FakeOsm {
    exchanges: Mutex<Vec<CodeExchange>>,
}

/// The fake as the service holds it, shared with the test that reads its record.
struct Shared(Arc<FakeOsm>);

impl OsmServer for Shared {
    fn available(&self) -> bool {
        true
    }

    async fn exchange(&self, exchange: &CodeExchange) -> Result<String, OsmFailure> {
        self.0
            .exchanges
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(exchange.clone());
        if !matches!(exchange.code.as_str(), "code-ada" | "code-bo" | "code-cleo")
            || exchange.client_id != "client"
        {
            return Err(OsmFailure::Refused);
        }
        Ok(format!("token-{}", exchange.code))
    }

    async fn user(&self, token: &str) -> Result<OsmUser, OsmFailure> {
        match token {
            "token-code-ada" => Ok(OsmUser {
                id: 101,
                name: String::from("Ada"),
            }),
            "token-code-bo" => Ok(OsmUser {
                id: 202,
                name: String::from("Bo"),
            }),
            "token-code-cleo" => Ok(OsmUser {
                id: 303,
                name: String::from("Cleo B."),
            }),
            _ => Err(OsmFailure::NoDetails),
        }
    }

    /// Bo has a profile picture; nobody else does.
    async fn picture(&self, osm_id: i64) -> Result<Option<Vec<u8>>, OsmFailure> {
        Ok((osm_id == 202).then(|| png(600, 400)))
    }
}

/// A PNG of one colour, `width` by `height`.
fn png(width: u32, height: u32) -> Vec<u8> {
    let picture = image::RgbaImage::from_pixel(width, height, image::Rgba([30, 120, 200, 255]));
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(picture)
        .write_to(&mut out, image::ImageFormat::Png)
        .expect("a PNG");
    out.into_inner()
}

struct Site {
    router: Router,
    osm: Arc<FakeOsm>,
    cookie_path: String,
}

impl Site {
    async fn new() -> Self {
        let store = SqliteStore::in_memory().await.expect("an in-memory store");
        Self::with_store(store).await
    }

    async fn with_store(store: SqliteStore) -> Self {
        Self::with_store_and_cookie_path(store, "/").await
    }

    async fn with_store_and_cookie_path(store: SqliteStore, cookie_path: &str) -> Self {
        let config = Config {
            osm_website: String::from("https://osm.example"),
            osm_api: String::from(OSM_API),
            osm_client_id: String::from("client"),
            cookie_path: cookie_path.to_owned(),
            secure_cookies: false,
            ..Config::default()
        };
        let osm = Arc::new(FakeOsm::default());
        let service = Service::new(store, Shared(Arc::clone(&osm)), config)
            .await
            .expect("the service starts");
        Self::over(legacy_router(Arc::new(service)), osm, cookie_path)
    }

    fn over(router: Router, osm: Arc<FakeOsm>, cookie_path: &str) -> Self {
        let visitor = Visitor(Private::new(IpAddr::V4(Ipv4Addr::new(192, 0, 2, 7))));
        Self {
            router: router.layer(Extension(visitor)),
            osm,
            cookie_path: cookie_path.to_owned(),
        }
    }

    fn browser(&self) -> Browser {
        Browser {
            router: self.router.clone(),
            cookie: String::new(),
            cookie_path: self.cookie_path.clone(),
        }
    }

    fn last_exchange(&self) -> Option<CodeExchange> {
        self.osm
            .exchanges
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .last()
            .cloned()
    }

    fn exchange_count(&self) -> usize {
        self.osm
            .exchanges
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }
}

/// A browser with its own cookie jar.
struct Browser {
    router: Router,
    cookie: String,
    cookie_path: String,
}

struct Reply {
    status: u16,
    body: Value,
    header: Option<String>,
}

impl Browser {
    /// Sends `bytes` as the body, with `content_type`, and answers the status and the body.
    async fn raw(
        &self,
        method: &str,
        path: &str,
        content_type: Option<&str>,
        bytes: Vec<u8>,
    ) -> (u16, Vec<u8>, Option<String>) {
        let mut request = Request::builder()
            .method(method)
            .uri(format!("/api/account/{path}"));
        if let Some(content_type) = content_type {
            request = request.header(header::CONTENT_TYPE, content_type);
        }
        if !self.cookie.is_empty() {
            request = request.header(header::COOKIE, &self.cookie);
        }
        let response = self
            .router
            .clone()
            .oneshot(request.body(Body::from(bytes)).expect("a request"))
            .await
            .expect("an answer");
        let status = response.status().as_u16();
        let kind = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let body = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("a body");
        (status, body.to_vec(), kind)
    }

    async fn get(&mut self, path: &str) -> Reply {
        self.send(path, None, &[]).await
    }

    async fn post(&mut self, path: &str, body: Value) -> Reply {
        self.send(path, Some(body), &[]).await
    }

    async fn send(&mut self, path: &str, body: Option<Value>, extra: &[(&str, &str)]) -> Reply {
        let mut request = Request::builder().uri(format!("/api/account/{path}"));
        if body.is_some() {
            request = request
                .method("POST")
                .header(header::CONTENT_TYPE, "application/json");
        }
        if !self.cookie.is_empty() {
            request = request.header(header::COOKIE, &self.cookie);
        }
        for (name, value) in extra {
            request = request.header(*name, *value);
        }
        let body = body.map_or_else(Body::empty, |body| Body::from(body.to_string()));
        let response = self
            .router
            .clone()
            .oneshot(request.body(body).expect("a request"))
            .await
            .expect("an answer");
        if let Some(set) = response
            .headers()
            .get(header::SET_COOKIE)
            .and_then(|value| value.to_str().ok())
        {
            assert!(set.contains("HttpOnly"));
            assert!(set.contains("SameSite=Lax"));
            assert!(
                set.contains(&format!("Path={};", self.cookie_path)),
                "{set}"
            );
            let value = set.split(';').next().unwrap_or_default();
            self.cookie = if value.ends_with('=') {
                String::new()
            } else {
                value.to_owned()
            };
        }
        let status = response.status().as_u16();
        let header = response
            .headers()
            .get("x-wayline-accounts")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("a body");
        Reply {
            status,
            body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
            header,
        }
    }
}

fn osm(code: &str) -> Value {
    json!({
        "code": code,
        "verifier": "verifier",
        "redirectUri": "https://maps.example/wayline/osm-login.html",
        "server": OSM_API,
    })
}

fn osm_with(code: &str, key: &str, value: Value) -> Value {
    let mut body = osm(code);
    if let Some(object) = body.as_object_mut() {
        object.insert(key.to_owned(), value);
    }
    body
}

const PASSWORD: &str = "long enough password";

#[tokio::test]
async fn an_account_can_be_created_signed_out_of_and_signed_back_into() {
    let site = Site::new().await;
    let mut call = site.browser();
    assert_eq!(call.get("me").await.body, json!({ "account": null }));
    assert_eq!(
        call.post("register", json!({ "username": "x", "password": PASSWORD }))
            .await
            .status,
        400
    );
    assert_eq!(
        call.post(
            "register",
            json!({ "username": "carmen", "password": "short" })
        )
        .await
        .status,
        400
    );
    let created = call
        .post(
            "register",
            json!({ "username": "Carmen", "password": PASSWORD }),
        )
        .await;
    assert_eq!(created.status, 200);
    assert_eq!(created.header.as_deref(), Some("1"));
    assert_eq!(created.body["account"]["username"], "Carmen");
    assert_eq!(created.body["account"]["osm"], Value::Null);
    assert_eq!(created.body["account"]["hasPassword"], true);
    assert_eq!(call.get("me").await.body["account"]["username"], "Carmen");
    assert_eq!(
        site.browser()
            .post(
                "register",
                json!({ "username": "carmen", "password": "another long password" })
            )
            .await
            .status,
        409
    );
    call.post("sign-out", json!({})).await;
    assert_eq!(call.get("me").await.body["account"], Value::Null);
    assert_eq!(
        call.post(
            "sign-in",
            json!({ "username": "carmen", "password": "wrong password!!" })
        )
        .await
        .status,
        401
    );
    assert_eq!(
        call.post(
            "sign-in",
            json!({ "username": "nobody", "password": PASSWORD })
        )
        .await
        .status,
        401
    );
    let back = call
        .post(
            "sign-in",
            json!({ "username": "CARMEN", "password": PASSWORD }),
        )
        .await;
    assert_eq!(back.status, 200);
    assert_eq!(back.body["account"]["username"], "Carmen");
}

#[tokio::test]
async fn legacy_cookies_are_limited_to_the_configured_path() {
    let store = SqliteStore::in_memory().await.expect("an in-memory store");
    let site = Site::with_store_and_cookie_path(store, "/wayline/").await;
    let mut call = site.browser();
    assert_eq!(
        call.post(
            "register",
            json!({ "username": "Carmen", "password": PASSWORD })
        )
        .await
        .status,
        200
    );
    call.post("sign-out", json!({})).await;
    assert!(call.cookie.is_empty());
}

#[tokio::test]
async fn stale_session_cookie_does_not_shadow_a_live_session() {
    let site = Site::new().await;
    let mut first = site.browser();
    assert_eq!(first.post("osm", osm("code-bo")).await.status, 200);
    let first_cookie = first.cookie.clone();
    let stale_cookie = "wayline_session=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

    // RFC 6265 §5.4 sends longer-path cookies first (e.g. an older cookie scoped to
    // /api/account/ before a newer Path=/wayline/ cookie).
    let mut shadowed = site.browser();
    shadowed.cookie = format!("{stale_cookie}; {first_cookie}");

    let me = shadowed.get("me").await;
    assert_eq!(me.status, 200);
    assert_eq!(me.body["account"]["osm"]["id"], 202);

    let picture = shadowed.post("picture", json!({ "picture": "osm" })).await;
    assert_eq!(picture.status, 200);
    assert_eq!(picture.body["account"]["picture"], "osm");

    let request = Request::builder()
        .method("GET")
        .uri("/api/account/picture/image")
        .header(header::COOKIE, &shadowed.cookie)
        .body(Body::empty())
        .expect("a request");
    let response = shadowed
        .router
        .clone()
        .oneshot(request)
        .await
        .expect("an answer");
    assert_eq!(response.status().as_u16(), 200);

    // Signing out with a second valid session cookie ends all matching live sessions.
    let mut second = site.browser();
    assert_eq!(second.post("osm", osm("code-bo")).await.status, 200);
    let second_cookie = second.cookie.clone();

    let mut both = site.browser();
    both.cookie = format!("{stale_cookie}; {first_cookie}; {second_cookie}");
    assert_eq!(both.post("sign-out", json!({})).await.status, 200);

    assert_eq!(first.get("me").await.body["account"], Value::Null);
    assert_eq!(second.get("me").await.body["account"], Value::Null);
}

#[tokio::test]
async fn requests_from_other_sites_are_refused() {
    let site = Site::new().await;
    let mut call = site.browser();
    call.post(
        "register",
        json!({ "username": "dana", "password": PASSWORD }),
    )
    .await;
    let request = Request::builder()
        .method("POST")
        .uri("/api/account/sign-out")
        .header(header::CONTENT_TYPE, "text/plain")
        .header(header::COOKIE, &call.cookie)
        .body(Body::from("{}"))
        .expect("a request");
    let response = call
        .router
        .clone()
        .oneshot(request)
        .await
        .expect("an answer");
    assert_eq!(response.status().as_u16(), 403);
    assert_eq!(
        call.send(
            "sign-out",
            Some(json!({})),
            &[("sec-fetch-site", "cross-site")]
        )
        .await
        .status,
        403
    );
    assert_eq!(call.get("me").await.body["account"]["username"], "dana");
}

#[tokio::test]
async fn signing_in_with_openstreetmap_alone_makes_an_account_that_can_become_a_full_one() {
    let site = Site::new().await;
    let mut call = site.browser();
    let first = call.post("osm", osm("code-ada")).await;
    assert_eq!(first.status, 200);
    assert_eq!(first.body["token"], "token-code-ada");
    assert_eq!(first.body["user"], json!({ "id": 101, "name": "Ada" }));
    assert_eq!(first.body["account"]["username"], Value::Null);
    assert_eq!(
        first.body["account"]["osm"],
        json!({ "id": 101, "name": "Ada" })
    );
    let exchange = site.last_exchange().expect("an exchange");
    assert_eq!(
        exchange.redirect_uri,
        "https://maps.example/wayline/osm-login.html"
    );
    assert_eq!(exchange.verifier, "verifier");
    let id = first.body["account"]["id"].clone();

    // Signing in again on another browser finds the same account.
    assert_eq!(
        site.browser().post("osm", osm("code-ada")).await.body["account"]["id"],
        id
    );

    // An OpenStreetMap-only account can't drop its only way in.
    assert_eq!(call.post("osm/unlink", json!({})).await.status, 400);

    let ported = call
        .post(
            "credentials",
            json!({ "username": "ada", "password": PASSWORD }),
        )
        .await;
    assert_eq!(ported.status, 200);
    assert_eq!(ported.body["account"]["id"], id);
    assert_eq!(ported.body["account"]["username"], "ada");
    assert_eq!(
        ported.body["account"]["osm"],
        json!({ "id": 101, "name": "Ada" })
    );
    assert_eq!(
        call.post(
            "credentials",
            json!({ "username": "ada2", "password": PASSWORD })
        )
        .await
        .status,
        409
    );

    // Both ways in now reach the same account.
    let signed_in = site
        .browser()
        .post(
            "sign-in",
            json!({ "username": "ada", "password": PASSWORD }),
        )
        .await;
    assert_eq!(signed_in.body["account"]["id"], id);
    assert_eq!(
        site.browser().post("osm", osm("code-ada")).await.body["account"]["id"],
        id
    );
}

#[tokio::test]
async fn an_account_can_link_openstreetmap_folding_in_an_openstreetmap_only_account() {
    let site = Site::new().await;
    let mut osm_only = site.browser();
    let before = osm_only.post("osm", osm("code-bo")).await;
    assert_eq!(before.body["account"]["username"], Value::Null);

    let mut call = site.browser();
    let registered = call
        .post(
            "register",
            json!({ "username": "bodhi", "password": PASSWORD }),
        )
        .await;
    let linked = call
        .post("osm", osm_with("code-bo", "link", Value::Bool(true)))
        .await;
    assert_eq!(linked.status, 200);
    assert!(linked.body.get("linkError").is_none());
    assert_eq!(
        linked.body["account"]["id"],
        registered.body["account"]["id"]
    );
    assert_eq!(
        linked.body["account"]["osm"],
        json!({ "id": 202, "name": "Bo" })
    );
    // The old OpenStreetMap-only account and its sessions are gone; OpenStreetMap now signs in
    // to the full account.
    assert_eq!(osm_only.get("me").await.body["account"], Value::Null);
    assert_eq!(
        site.browser().post("osm", osm("code-bo")).await.body["account"]["id"],
        registered.body["account"]["id"]
    );

    // An OpenStreetMap account already on a full account can't be taken by another.
    let mut thief = site.browser();
    thief
        .post(
            "register",
            json!({ "username": "thief", "password": PASSWORD }),
        )
        .await;
    let refused = thief
        .post("osm", osm_with("code-bo", "link", Value::Bool(true)))
        .await;
    assert_eq!(refused.status, 200);
    assert!(
        refused.body["linkError"]
            .as_str()
            .is_some_and(|text| text.contains("another Wayline account"))
    );
    assert_eq!(refused.body["account"]["osm"], Value::Null);

    // Signing in to OpenStreetMap for editing, without asking to link, leaves the account alone.
    let editing = thief.post("osm", osm("code-ada")).await;
    assert_eq!(editing.body["token"], "token-code-ada");
    assert_eq!(editing.body["account"]["osm"], Value::Null);

    // A linked account can show a copy of its OpenStreetMap picture, kept on the server.
    assert_eq!(linked.body["account"]["picture"], "letter");
    assert_eq!(
        call.raw("GET", "picture/image", None, Vec::new()).await.0,
        404
    );
    let chosen = call.post("picture", json!({ "picture": "osm" })).await;
    assert_eq!(chosen.status, 200);
    assert_eq!(chosen.body["account"]["picture"], "osm");
    assert!(chosen.body["account"]["pictureVersion"].is_i64());
    assert_eq!(call.get("me").await.body["account"]["picture"], "osm");
    let (status, image, kind) = call.raw("GET", "picture/image", None, Vec::new()).await;
    assert_eq!((status, kind.as_deref()), (200, Some("image/png")));
    let stored = image::load_from_memory(&image).expect("a picture");
    assert_eq!((stored.width(), stored.height()), (256, 256));
    // Nobody else can read it.
    assert_eq!(
        site.browser()
            .raw("GET", "picture/image", None, Vec::new())
            .await
            .0,
        401
    );
    let refused = thief.post("picture", json!({ "picture": "osm" })).await;
    assert_eq!(refused.status, 400);
    assert_eq!(
        site.browser()
            .post("picture", json!({ "picture": "letter" }))
            .await
            .status,
        401
    );

    let unlinked = call.post("osm/unlink", json!({})).await;
    assert_eq!(unlinked.body["account"]["osm"], Value::Null);
    assert_eq!(unlinked.body["account"]["picture"], "letter");
    assert_eq!(
        call.raw("GET", "picture/image", None, Vec::new()).await.0,
        404
    );
    assert_eq!(
        site.browser().post("osm", osm("code-bo")).await.body["account"]["username"],
        Value::Null
    );
}

#[tokio::test]
async fn a_sign_in_on_another_openstreetmap_server_is_left_to_the_browser() {
    let site = Site::new().await;
    let before = site.exchange_count();
    let result = site
        .browser()
        .post(
            "osm",
            osm_with(
                "code-ada",
                "server",
                Value::from("https://master.apis.dev.openstreetmap.org"),
            ),
        )
        .await;
    assert_eq!(result.status, 400);
    assert_eq!(result.body["fallback"], true);
    assert_eq!(site.exchange_count(), before);
    assert_eq!(
        site.browser().post("osm", osm("bad-code")).await.status,
        502
    );
    assert_eq!(
        site.browser()
            .post(
                "osm",
                osm_with(
                    "code-ada",
                    "redirectUri",
                    Value::from("https://evil.example/steal")
                )
            )
            .await
            .status,
        400
    );
}

#[tokio::test]
async fn changing_the_password_signs_out_other_browsers_and_accounts_can_be_deleted() {
    let site = Site::new().await;
    let mut laptop = site.browser();
    let mut phone = site.browser();
    laptop
        .post(
            "register",
            json!({ "username": "erin", "password": "first long password" }),
        )
        .await;
    phone
        .post(
            "sign-in",
            json!({ "username": "erin", "password": "first long password" }),
        )
        .await;
    assert_eq!(
        laptop
            .post(
                "password",
                json!({ "current": "wrong password!!", "password": "second long password" })
            )
            .await
            .status,
        403
    );
    assert_eq!(
        laptop
            .post(
                "password",
                json!({ "current": "first long password", "password": "second long password" })
            )
            .await
            .status,
        200
    );
    assert_eq!(phone.get("me").await.body["account"], Value::Null);
    assert_eq!(laptop.get("me").await.body["account"]["username"], "erin");
    assert_eq!(
        laptop
            .post("delete", json!({ "password": "first long password" }))
            .await
            .status,
        403
    );
    assert_eq!(
        laptop
            .post("delete", json!({ "password": "second long password" }))
            .await
            .status,
        200
    );
    assert_eq!(laptop.get("me").await.body["account"], Value::Null);
    assert_eq!(
        phone
            .post(
                "sign-in",
                json!({ "username": "erin", "password": "second long password" })
            )
            .await
            .status,
        401
    );
}

#[tokio::test]
async fn unknown_paths_and_methods_answer_like_the_node_service() {
    let site = Site::new().await;
    let mut call = site.browser();
    let missing = call.get("nothing").await;
    assert_eq!(missing.status, 404);
    assert_eq!(missing.body, json!({ "error": "Not found." }));
    assert_eq!(missing.header.as_deref(), Some("1"));
    assert_eq!(call.get("register").await.status, 404);
}

#[tokio::test]
async fn too_many_wrong_passwords_slow_the_guessing_down() {
    let site = Site::new().await;
    let mut call = site.browser();
    call.post(
        "register",
        json!({ "username": "finn", "password": PASSWORD }),
    )
    .await;
    let mut guesser = site.browser();
    for _ in 0..10 {
        assert_eq!(
            guesser
                .post(
                    "sign-in",
                    json!({ "username": "finn", "password": "a wrong guess!" })
                )
                .await
                .status,
            401
        );
    }
    let blocked = guesser
        .post(
            "sign-in",
            json!({ "username": "FINN", "password": PASSWORD }),
        )
        .await;
    assert_eq!(blocked.status, 429);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn guesses_sent_at_once_still_stop_at_the_limit() {
    let site = Site::new().await;
    let mut call = site.browser();
    call.post(
        "register",
        json!({ "username": "finn", "password": PASSWORD }),
    )
    .await;
    let mut guesses = tokio::task::JoinSet::new();
    for _ in 0..15 {
        let mut guesser = site.browser();
        guesses.spawn(async move {
            guesser
                .post(
                    "sign-in",
                    json!({ "username": "finn", "password": "a wrong guess!" }),
                )
                .await
                .status
        });
    }
    let statuses = guesses.join_all().await;
    let checked = statuses.iter().filter(|status| **status == 401).count();
    let refused = statuses.iter().filter(|status| **status == 429).count();
    assert_eq!(checked, 10, "{statuses:?}");
    assert_eq!(refused, 5, "{statuses:?}");
}

async fn mock_osm_token() -> Json<Value> {
    Json(json!({ "access_token": "module-test-token" }))
}

async fn mock_osm_user() -> Json<Value> {
    Json(json!({ "user": { "id": 808, "display_name": "Wayline mapper" } }))
}

#[tokio::test]
async fn accounts_module_finishes_osm_sign_in_through_the_shared_client() {
    let app = Router::new()
        .route("/oauth2/token", post(mock_osm_token))
        .route("/api/0.6/user/details.json", get(mock_osm_user));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("listener");
    let address = listener.local_addr().expect("address");
    let task = tokio::spawn(async move {
        axum::serve(listener, app).await.expect("server");
    });
    let base = format!("http://{address}");
    let config = Config {
        database: copy_of_node_file(),
        osm_website: base.clone(),
        osm_api: base.clone(),
        osm_client_id: String::from("wayline-client"),
        secure_cookies: false,
        ..Config::default()
    };
    let shared = ServerShared::new();
    let accounts = Accounts::build(config, &shared)
        .await
        .expect("accounts module");
    let site = Site::over(accounts.legacy_routes(), Arc::new(FakeOsm::default()), "/");
    let mut browser = site.browser();
    let answer = browser
        .post(
            "osm",
            json!({
                "server": base,
                "code": "module-code",
                "verifier": "module-verifier",
                "redirectUri": "https://wayline.example/osm-login.html",
            }),
        )
        .await;
    assert_eq!(answer.status, 200);
    assert_eq!(answer.body["token"], "module-test-token");
    assert_eq!(
        answer.body["user"],
        json!({ "id": 808, "name": "Wayline mapper" })
    );
    assert_eq!(answer.body["account"]["osm"]["id"], 808);
    task.abort();
}

/// A copy of an accounts file made by the Node service (see `fixtures/README.md`), in a fresh
/// folder, so the test never changes the fixture.
fn copy_of_node_file() -> std::path::PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    let folder =
        std::env::temp_dir().join(format!("wayline-accounts-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&folder).expect("a temporary folder");
    let path = folder.join("accounts.db");
    std::fs::copy(
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/node-accounts.db"
        ),
        &path,
    )
    .expect("a copy of the fixture");
    path
}

#[tokio::test]
async fn a_file_from_the_node_service_works_unchanged() {
    let path = copy_of_node_file();
    let store = SqliteStore::open(&path).await.expect("the Node file opens");
    let site = Site::with_store(store).await;

    // A browser signed in under the Node service stays signed in.
    let mut kept = site.browser();
    kept.cookie = String::from("wayline_session=fixture-session-token-made-by-the-node-tool");
    let me = kept.get("me").await;
    assert_eq!(
        me.body["account"],
        json!({
            "id": 1,
            "username": "Carmen",
            "hasPassword": true,
            "osm": null,
            "createdAt": "2026-12-12T09:30:00.250Z",
            "picture": "letter",
        })
    );

    // Its password hash still matches, and usernames still ignore case.
    let signed_in = site
        .browser()
        .post(
            "sign-in",
            json!({ "username": "carmen", "password": PASSWORD }),
        )
        .await;
    assert_eq!(signed_in.status, 200);
    assert_eq!(signed_in.body["account"]["id"], 1);
    assert_eq!(
        site.browser()
            .post(
                "register",
                json!({ "username": "CARMEN", "password": PASSWORD })
            )
            .await
            .status,
        409
    );

    // Its OpenStreetMap-only account is found again, and its stored name is refreshed.
    let mut cleo = site.browser();
    let linked = cleo
        .post(
            "osm",
            json!({
                "code": "code-cleo",
                "verifier": "verifier",
                "redirectUri": "https://maps.example/wayline/osm-login.html",
                "server": OSM_API,
            }),
        )
        .await;
    assert_eq!(linked.status, 200);
    assert_eq!(linked.body["account"]["id"], 2);
    assert_eq!(
        linked.body["account"]["osm"],
        json!({ "id": 303, "name": "Cleo B." })
    );

    // New accounts carry on from the Node service's numbers.
    let fresh = site
        .browser()
        .post(
            "register",
            json!({ "username": "dana", "password": PASSWORD }),
        )
        .await;
    assert_eq!(fresh.body["account"]["id"], 3);

    if let Some(folder) = path.parent() {
        let _ = std::fs::remove_dir_all(folder);
    }
}

#[tokio::test]
async fn pictures_can_be_uploaded_and_come_back_small_and_square() {
    let site = Site::new().await;
    let mut call = site.browser();
    assert_eq!(
        call.raw("POST", "picture/upload", Some("image/png"), png(10, 10))
            .await
            .0,
        401
    );
    call.post(
        "register",
        json!({ "username": "dana", "password": PASSWORD }),
    )
    .await;

    // Only picture types, so a form on another site can't send one.
    assert_eq!(
        call.raw("POST", "picture/upload", Some("text/plain"), png(10, 10))
            .await
            .0,
        403
    );
    assert_eq!(
        call.raw(
            "POST",
            "picture/upload",
            Some("image/png"),
            b"not a picture".to_vec()
        )
        .await
        .0,
        400
    );
    assert_eq!(
        call.raw(
            "POST",
            "picture/upload",
            Some("image/png"),
            vec![0; 5 * 1024 * 1024 + 10]
        )
        .await
        .0,
        413
    );

    let (status, body, _) = call
        .raw("POST", "picture/upload", Some("image/png"), png(900, 300))
        .await;
    assert_eq!(status, 200);
    let body: Value = serde_json::from_slice(&body).expect("JSON");
    assert_eq!(body["account"]["picture"], "upload");
    let (status, image, _) = call.raw("GET", "picture/image", None, Vec::new()).await;
    assert_eq!(status, 200);
    let stored = image::load_from_memory(&image).expect("a picture");
    assert_eq!((stored.width(), stored.height()), (256, 256));

    // An account with no OpenStreetMap picture is told so; the letter drops the upload.
    assert_eq!(
        call.post("picture", json!({ "picture": "upload" }))
            .await
            .status,
        400
    );
    let letter = call.post("picture", json!({ "picture": "letter" })).await;
    assert_eq!(letter.body["account"]["picture"], "letter");
    assert!(letter.body["account"].get("pictureVersion").is_none());
    assert_eq!(
        call.raw("GET", "picture/image", None, Vec::new()).await.0,
        404
    );
}

#[tokio::test]
async fn an_openstreetmap_profile_with_no_picture_is_reported() {
    let site = Site::new().await;
    let mut call = site.browser();
    call.post("osm", osm("code-ada")).await;
    let refused = call.post("picture", json!({ "picture": "osm" })).await;
    assert_eq!(refused.status, 400);
    assert!(
        refused.body["error"]
            .as_str()
            .is_some_and(|text| text.contains("no picture yet"))
    );
}

#[tokio::test]
async fn the_web_app_gets_the_account_review_key() {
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
    let key = json!({
        "kty": "EC",
        "crv": "P-256",
        "x": URL_SAFE_NO_PAD.encode(&point[1..33]),
        "y": URL_SAFE_NO_PAD.encode(&point[33..65]),
        "d": URL_SAFE_NO_PAD.encode(&pkcs8.as_ref()[36..68]),
    });

    let site = Site::new().await;
    let mut call = site.browser();
    assert_eq!(call.get("review-key").await.status, 401);
    call.post(
        "register",
        json!({ "username": "eli", "password": PASSWORD }),
    )
    .await;
    let empty = call.get("review-key").await;
    assert_eq!(empty.status, 200);
    assert_eq!(empty.body, json!({ "current": null, "old": [] }));
    let added = call.post("review-key", json!({ "key": key })).await;
    assert_eq!(added.status, 200);
    assert_eq!(added.body["current"]["key"]["x"], key["x"]);
    assert!(added.body["current"]["publicKey"].is_string());
    assert!(added.body["current"]["addedAt"].is_string());
    assert_eq!(call.get("review-key").await.body, added.body);
    assert_eq!(
        call.post("review-key", json!({ "key": "not a key" }))
            .await
            .status,
        400
    );
}
