//! `/places/{id}`, its photos and reviews, and `/areas/{id}` over a small place store written
//! here, with places and areas from more than one country, and stand-ins for Wikimedia and
//! Mangrove.

use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};

use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{Path as UrlPath, Query, State},
    http::{HeaderMap, Request, StatusCode, header},
    response::{IntoResponse as _, Response},
    routing::get as route_get,
};
use serde_json::{Value, json};
use sqlx::{
    Connection as _,
    sqlite::{SqliteConnectOptions, SqliteConnection},
};
use tower::ServiceExt as _;
use wayline_basemap::{fixture, fixture::Point};
use wayline_kit::{Module as _, Private, Release, Shared, Visitor};
use wayline_places::{
    Config, PlaceStore, Places, STORE_FILL_RTREE, STORE_SCHEMA, STORE_SCHEMA_VERSION,
};

const PORTUGAL: &str = "[[[[-9.5,36.9],[-6.2,36.9],[-6.2,42.2],[-9.5,42.2],[-9.5,36.9]]]]";
const LISBON: &str = "[[[[-9.25,38.69],[-9.09,38.69],[-9.09,38.8],[-9.25,38.8],[-9.25,38.69]]]]";

async fn write_store(name: &str, version: i64) -> PathBuf {
    let folder =
        std::env::temp_dir().join(format!("wayline-places-api-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    std::fs::create_dir_all(&folder).expect("a folder");
    let path = folder.join("places.sqlite");
    let mut store = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true),
    )
    .await
    .expect("a new store");
    for statement in STORE_SCHEMA {
        sqlx::query(*statement)
            .execute(&mut store)
            .await
            .expect("the schema");
    }
    for (id, name, level, lon, lat, aliases, parents, polygons) in [
        (
            "osm:relation:295480",
            "Portugal",
            2,
            -8.0,
            39.6,
            "[]",
            "[]",
            PORTUGAL,
        ),
        (
            "osm:relation:5400890",
            "Lisbon",
            7,
            -9.14,
            38.72,
            r#"["Lisboa"]"#,
            r#"["osm:relation:295480"]"#,
            LISBON,
        ),
    ] {
        sqlx::query(
            "INSERT INTO areas (id, name, level, lon, lat, wikidata, aliases, parents, polygons)
             VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)",
        )
        .bind(id)
        .bind(name)
        .bind(level)
        .bind(lon)
        .bind(lat)
        .bind(aliases)
        .bind(parents)
        .bind(polygons)
        .execute(&mut store)
        .await
        .expect("an area");
    }
    let cafe_tags = json!({
        "amenity": "cafe",
        "name": "Café Estrela",
        "short_name": "Estrela",
        "contact:phone": "+351 21 000 0000; +351 91 000 0000",
        "website": "https://example.org/estrela",
        "opening_hours": "Mo-Fr 08:00-19:00",
        "wheelchair": "limited",
        "cuisine": "coffee_shop;portuguese",
    });
    let park_tags = json!({
        "leisure": "park",
        "name": "Harbour Park",
        "wikimedia_commons": "File:Harbour_Park.jpg",
    });
    for (id, name, kind, lon, lat, aliases, tags, areas) in [
        (
            "osm:node:10",
            "Café Estrela",
            "cafe",
            -9.16,
            38.71,
            r#"["Estrela"]"#.to_owned(),
            cafe_tags.to_string(),
            r#"["osm:relation:5400890","osm:relation:295480"]"#,
        ),
        // A place in no area this server knows, with no contact details.
        (
            "osm:way:20",
            "Harbour Park",
            "park",
            151.2,
            -33.86,
            "[]".to_owned(),
            park_tags.to_string(),
            "[]",
        ),
    ] {
        sqlx::query(
            "INSERT INTO places (id, name, kind, lon, lat, address, is_shop, campus, check_date,
                last_edited, wikidata, time_zone, aliases, tags, areas)
             VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, '2026-11-02', ?, ?, ?, ?, ?)",
        )
        .bind(id)
        .bind(name)
        .bind(kind)
        .bind(lon)
        .bind(lat)
        .bind((id == "osm:node:10").then_some("12 Rua da Estrela, Lisbon"))
        .bind((id == "osm:node:10").then_some("2026-05-02"))
        .bind((id == "osm:node:10").then_some("Q1000"))
        .bind(if id == "osm:node:10" {
            "Europe/Lisbon"
        } else {
            "Australia/Sydney"
        })
        .bind(aliases)
        .bind(tags)
        .bind(areas)
        .execute(&mut store)
        .await
        .expect("a place");
    }
    sqlx::query(STORE_FILL_RTREE)
        .execute(&mut store)
        .await
        .expect("the positions");
    // The version is a number this test chose, not outside text.
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "PRAGMA user_version = {version}"
    )))
    .execute(&mut store)
    .await
    .expect("the version");
    store.close().await.expect("closed");
    path
}

async fn app(store: &Path) -> Router {
    // Nothing listens on port 9, so a test that doesn't expect photo lookups can't make one.
    app_with_wikimedia(store, "127.0.0.1:9".parse().expect("an address")).await
}

async fn app_with_wikimedia(store: &Path, wikimedia: SocketAddr) -> Router {
    let config = Config {
        store: store.display().to_string(),
        wikidata_url: format!("http://{wikimedia}/wikidata"),
        commons_url: format!("http://{wikimedia}/commons"),
        mangrove_url: format!("http://{wikimedia}/mangrove"),
        osm_api: format!("http://{wikimedia}"),
        ..Config::default()
    };
    let module = Places::build(config, &Shared::new())
        .await
        .expect("the module builds");
    std::sync::Arc::new(module).routes()
}

async fn get(app: &Router, uri: &str) -> (StatusCode, Option<String>, Value) {
    send(app, Request::get(uri).body(Body::empty())).await
}

async fn post(app: &Router, uri: &str) -> (StatusCode, Option<String>, Value) {
    let visitor = Visitor(Private::new([203, 0, 113, 7].into()));
    send(
        app,
        Request::post(uri).extension(visitor).body(Body::empty()),
    )
    .await
}

async fn send(
    app: &Router,
    request: Result<Request<Body>, axum::http::Error>,
) -> (StatusCode, Option<String>, Value) {
    let response = app
        .clone()
        .oneshot(request.expect("a request"))
        .await
        .expect("an answer");
    let status = response.status();
    let cache = response
        .headers()
        .get(header::CACHE_CONTROL)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let body = to_bytes(response.into_body(), 1 << 20)
        .await
        .expect("a body");
    (
        status,
        cache,
        serde_json::from_slice(&body).expect("a JSON body"),
    )
}

#[tokio::test]
async fn a_place_has_its_details_and_the_areas_it_is_in() {
    let app = app(&write_store("place", STORE_SCHEMA_VERSION).await).await;
    let (status, cache, place) = get(&app, "/places/osm:node:10").await;
    assert_eq!(status, StatusCode::OK);
    // Whether it is open now goes stale as the clock moves.
    assert_eq!(cache.as_deref(), Some("public, max-age=60"));
    assert_eq!(place["time_zone"], "Europe/Lisbon");
    assert!(place["open"]["status"].is_string());
    assert_eq!(place["name"], "Café Estrela");
    assert_eq!(place["other_names"], json!(["Estrela"]));
    assert_eq!(place["kind"], "cafe");
    assert_eq!(place["address"], "12 Rua da Estrela, Lisbon");
    assert_eq!(
        place["areas"],
        json!([
            {"id": "osm:relation:5400890", "name": "Lisbon", "level": 7},
            {"id": "osm:relation:295480", "name": "Portugal", "level": 2},
        ])
    );
    assert_eq!(
        place["contact"],
        json!({
            "website": "https://example.org/estrela",
            "phones": ["+351 21 000 0000", "+351 91 000 0000"],
        })
    );
    assert_eq!(place["opening_hours"], "Mo-Fr 08:00-19:00");
    assert_eq!(place["wheelchair"], "limited");
    assert_eq!(place["cuisine"], json!(["coffee_shop", "portuguese"]));
    assert_eq!(place["check_date"], "2026-05-02");
    assert_eq!(place["last_edited"], "2026-11-02");
    assert_eq!(place["tags"]["amenity"], "cafe");
    assert_eq!(
        place["attribution"][0]["name"],
        "OpenStreetMap contributors"
    );

    let (status, cache, park) = get(&app, "/places/osm:way:20").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache.as_deref(), Some("public, max-age=3600"));
    assert!(park.get("open").is_none());
    assert_eq!(park["areas"], json!([]));
    assert_eq!(park["contact"], json!({}));
    assert!(park.get("opening_hours").is_none());
}

#[tokio::test]
async fn open_or_closed_at_a_time_is_read_in_the_place_s_own_time_zone() {
    let app = app(&write_store("open", STORE_SCHEMA_VERSION).await).await;
    // 18:30 in Calgary on a Wednesday is 01:30 on Thursday in Lisbon.
    let (status, cache, closed) =
        get(&app, "/places/osm:node:10?at=2026-12-16T18:30:00-07:00").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache.as_deref(), Some("public, max-age=3600"));
    assert_eq!(
        closed["open"],
        json!({"status": "closed", "changes_at": "2026-12-17T08:00:00+00:00"})
    );
    let (_, _, open) = get(&app, "/places/osm:node:10?at=2026-12-17T12:00:00Z").await;
    assert_eq!(
        open["open"],
        json!({"status": "open", "changes_at": "2026-12-17T19:00:00+00:00"})
    );
    let (status, _, problem) = get(&app, "/places/osm:node:10?at=tomorrow").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        problem["detail"]
            .as_str()
            .is_some_and(|detail| detail.contains("`at`"))
    );
}

#[tokio::test]
async fn unknown_places_and_areas_are_not_found() {
    let app = app(&write_store("missing", STORE_SCHEMA_VERSION).await).await;
    for uri in [
        "/places/osm:node:999",
        "/areas/osm:relation:999",
        // An area id is not a place, and the other way round.
        "/places/osm:relation:295480",
        "/areas/osm:node:10",
    ] {
        let (status, _, problem) = get(&app, uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        assert!(
            problem["type"]
                .as_str()
                .is_some_and(|kind| kind.ends_with("not-found")),
            "{uri}"
        );
    }
    let long = format!("/places/osm:node:{}", "1".repeat(100));
    assert_eq!(get(&app, &long).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn reloads_the_place_store_from_a_new_release() {
    let old_store = write_store("reload-old", STORE_SCHEMA_VERSION).await;
    let config = Config {
        store: old_store.display().to_string(),
        ..Config::default()
    };
    let module = Arc::new(
        Places::build(config, &Shared::new())
            .await
            .expect("the module builds"),
    );
    let app = module.routes();
    assert_eq!(
        get(&app, "/places/osm:node:10").await.2["name"],
        "Café Estrela"
    );

    let replacement = write_store("reload-new", STORE_SCHEMA_VERSION).await;
    let mut store =
        SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&replacement))
            .await
            .expect("open replacement");
    sqlx::query("UPDATE places SET name = ? WHERE id = ?")
        .bind("New Cafe")
        .bind("osm:node:10")
        .execute(&mut store)
        .await
        .expect("change replacement");
    store.close().await.expect("close replacement");

    let release_path = std::env::temp_dir().join(format!(
        "wayline-places-release-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("time after epoch")
            .as_nanos()
    ));
    std::fs::create_dir_all(&release_path).expect("release folder");
    std::fs::copy(&replacement, release_path.join("places.sqlite")).expect("copy store");
    module
        .on_release(&Release {
            id: "new".to_owned(),
            path: release_path.clone(),
        })
        .await
        .expect("reload place store");
    assert_eq!(get(&app, "/places/osm:node:10").await.2["name"], "New Cafe");
    let invalid_release = release_path.join("invalid");
    std::fs::create_dir(&invalid_release).expect("invalid release folder");
    assert!(
        module
            .on_release(&Release {
                id: "invalid".to_owned(),
                path: invalid_release,
            })
            .await
            .is_err()
    );
    assert_eq!(get(&app, "/places/osm:node:10").await.2["name"], "New Cafe");

    std::fs::remove_dir_all(release_path).expect("remove release");
    std::fs::remove_file(old_store).expect("remove old store");
    std::fs::remove_file(replacement).expect("remove replacement store");
}

#[tokio::test]
async fn an_area_has_its_parents_and_an_outline_unless_asked_not_to() {
    let app = app(&write_store("area", STORE_SCHEMA_VERSION).await).await;
    let (status, cache, area) = get(&app, "/areas/osm:relation:5400890").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache.as_deref(), Some("public, max-age=3600"));
    assert_eq!(area["name"], "Lisbon");
    assert_eq!(area["other_names"], json!(["Lisboa"]));
    assert_eq!(area["level"], 7);
    assert_eq!(
        area["parents"],
        json!([{"id": "osm:relation:295480", "name": "Portugal", "level": 2}])
    );
    assert_eq!(area["outline"]["type"], "MultiPolygon");
    assert_eq!(
        area["outline"]["coordinates"][0][0][0],
        json!([-9.25, 38.69])
    );

    let (status, _, plain) = get(&app, "/areas/osm:relation:5400890?outline=false").await;
    assert_eq!(status, StatusCode::OK);
    assert!(plain.get("outline").is_none());
    assert_eq!(plain["name"], "Lisbon");

    let (status, _, country) = get(&app, "/areas/osm:relation:295480").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(country["parents"], json!([]));

    let (status, _, problem) = get(&app, "/areas/osm:relation:295480?outline=maybe").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        problem["detail"]
            .as_str()
            .is_some_and(|detail| detail.contains("outline"))
    );
}

#[tokio::test]
async fn a_store_of_another_version_or_none_at_all_is_refused() {
    let older = write_store("older", STORE_SCHEMA_VERSION - 1).await;
    let error = PlaceStore::open(&older).await.expect_err("an older store");
    assert!(
        error.to_string().contains("run the data build again"),
        "{error}"
    );

    let missing = older.with_file_name("no-such-store.sqlite");
    let error = PlaceStore::open(&missing).await.expect_err("no store");
    assert!(
        error.to_string().contains("there's no place store"),
        "{error}"
    );
}

/// A file as Commons describes it, free and credited unless `license` says otherwise.
fn file(title: &str, license: &str, index: Option<i64>) -> Value {
    let name = title.trim_start_matches("File:").replace(' ', "_");
    json!({
        "title": title,
        "index": index,
        "imageinfo": [{
            "thumburl": format!("https://upload.wikimedia.org/thumb/960px-{name}"),
            "descriptionurl": format!("https://commons.wikimedia.org/wiki/File:{name}"),
            "extmetadata": {
                "LicenseShortName": {"value": license},
                "Artist": {"value": "<a href=\"https://commons.wikimedia.org/wiki/User:Ana\">Ana</a>"},
                "DateTimeOriginal": {"value": "2025-03-04 09:00:00"},
            },
        }],
    })
}

#[derive(Clone, Default)]
struct Asked {
    count: Arc<AtomicUsize>,
    leaked: Arc<AtomicUsize>,
}

fn note(asked: &Asked, headers: &HeaderMap) {
    asked.count.fetch_add(1, Ordering::SeqCst);
    if headers.contains_key(header::COOKIE) || headers.contains_key(header::REFERER) {
        asked.leaked.fetch_add(1, Ordering::SeqCst);
    }
}

async fn wikidata(
    State(asked): State<Asked>,
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Json<Value> {
    note(&asked, &headers);
    assert_eq!(query.get("ids").map(String::as_str), Some("Q1000"));
    Json(json!({"entities": {"Q1000": {"claims": {
        "P18": [{"mainsnak": {"datavalue": {"value": "Cafe front.jpg"}}}],
        "P373": [{"mainsnak": {"datavalue": {"value": "Cafe Estrela"}}}],
    }}}}))
}

async fn commons(
    State(asked): State<Asked>,
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Json<Value> {
    note(&asked, &headers);
    let pages = if let Some(titles) = query.get("titles") {
        titles
            .split('|')
            .map(|title| file(title, "CC BY-SA 4.0", None))
            .collect()
    } else if query.get("gcmtitle").map(String::as_str) == Some("Category:Cafe Estrela") {
        vec![
            file("File:Cafe front.jpg", "CC BY-SA 4.0", None),
            file("File:Menu board.jpg", "All rights reserved", None),
            file("File:Cafe floor plan.pdf", "CC0", None),
            file("File:Jobs by district.png", "CC0", None),
            file("File:Old town map.jpg", "CC0", None),
        ]
    } else if query.get("gsrsearch").map(String::as_str) == Some("haswbstatement:P180=Q1000") {
        vec![
            file("File:Counter.jpg", "CC0", Some(2)),
            file("File:Terrace.jpg", "CC BY 4.0", Some(1)),
        ]
    } else {
        Vec::new()
    };
    Json(json!({"query": {"pages": pages}}))
}

async fn mangrove(
    State(asked): State<Asked>,
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Json<Value> {
    note(&asked, &headers);
    let bbox: Vec<f64> = query["bbox"]
        .split(',')
        .map(|number| number.parse().expect("a number"))
        .collect();
    // The box is west, south, east, north, and holds the café.
    assert!(bbox[0] < -9.16 && bbox[2] > -9.16 && bbox[1] < 38.71 && bbox[3] > 38.71);
    Json(json!({"reviews": [
        {"signature": "old", "payload": {
            "sub": "geo:38.7101,-9.1601?q=Caf%C3%A9%20Estrela&u=30",
            "rating": 60, "iat": 1_700_000_000, "metadata": {"nickname": "Rui"},
        }},
        {"signature": "new", "payload": {
            "sub": "geo:38.7102,-9.1602?q=Somewhere%20else",
            "rating": 100, "opinion": "Best pastries", "iat": 1_760_000_000,
            "metadata": {"osm_id": "node/10", "license": "CC-BY-SA-4.0"},
        }},
        {"signature": "neighbour", "payload": {
            "sub": "geo:38.7102,-9.1602?q=Bakery",
            "rating": 20, "iat": 1_760_000_000, "metadata": {},
        }},
    ]}))
}

async fn fake_wikimedia() -> (SocketAddr, Asked) {
    let asked = Asked::default();
    let app = Router::new()
        .route("/wikidata", route_get(wikidata))
        .route("/commons", route_get(commons))
        .route("/mangrove", route_get(mangrove))
        .with_state(asked.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("a port");
    let address = listener.local_addr().expect("an address");
    tokio::spawn(async move { axum::serve(listener, app).await.expect("serve") });
    (address, asked)
}

#[tokio::test]
async fn photos_come_from_the_place_s_wikidata_item_and_commons_tag() {
    let (wikimedia, asked) = fake_wikimedia().await;
    let app = app_with_wikimedia(
        &write_store("photos", STORE_SCHEMA_VERSION).await,
        wikimedia,
    )
    .await;
    let (status, cache, answer) = get(&app, "/places/osm:node:10/photos").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache.as_deref(), Some("public, max-age=3600"));
    let pages: Vec<&str> = answer["photos"]
        .as_array()
        .expect("a list")
        .iter()
        .filter_map(|photo| photo["page"].as_str())
        .collect();
    // The main image first, then the category's free photos, then files that depict the
    // place in the search's own order. Not free, not a photo and seen before are left out.
    // A café keeps its pictures of any kind.
    assert_eq!(
        pages,
        [
            "https://commons.wikimedia.org/wiki/File:Cafe_front.jpg",
            "https://commons.wikimedia.org/wiki/File:Jobs_by_district.png",
            "https://commons.wikimedia.org/wiki/File:Old_town_map.jpg",
            "https://commons.wikimedia.org/wiki/File:Terrace.jpg",
            "https://commons.wikimedia.org/wiki/File:Counter.jpg",
        ]
    );
    assert_eq!(answer["photos"][0]["author"], "Ana");
    assert_eq!(answer["photos"][0]["license"], "CC BY-SA 4.0");
    assert_eq!(answer["photos"][0]["taken"], "2025-03-04");
    assert_eq!(answer["attribution"][0]["name"], "Wikimedia Commons");
    let first = asked.count.load(Ordering::SeqCst);
    assert_eq!(
        first, 4,
        "Wikidata, then the files, category and depicts searches"
    );

    // The list is kept, so a second visitor doesn't reach Wikimedia.
    assert_eq!(
        get(&app, "/places/osm:node:10/photos").await.0,
        StatusCode::OK
    );
    assert_eq!(asked.count.load(Ordering::SeqCst), first);

    // A place with only a Commons tag.
    let (_, _, park) = get(&app, "/places/osm:way:20/photos").await;
    assert_eq!(
        park["photos"][0]["page"],
        "https://commons.wikimedia.org/wiki/File:Harbour_Park.jpg"
    );
    assert_eq!(
        asked.leaked.load(Ordering::SeqCst),
        0,
        "nothing of the visitor's"
    );
    assert_eq!(
        get(&app, "/places/osm:node:99/photos").await.0,
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn a_named_area_shows_photographs_only() {
    let (wikimedia, _) = fake_wikimedia().await;
    let store = write_store("area-photos", STORE_SCHEMA_VERSION).await;
    let mut connection =
        SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&store))
            .await
            .expect("the store");
    sqlx::query("UPDATE places SET kind = 'city' WHERE id = 'osm:node:10'")
        .execute(&mut connection)
        .await
        .expect("a city");
    connection.close().await.expect("closed");
    let app = app_with_wikimedia(&store, wikimedia).await;
    let (status, _, answer) = get(&app, "/places/osm:node:10/photos").await;
    assert_eq!(status, StatusCode::OK);
    let pages: Vec<&str> = answer["photos"]
        .as_array()
        .expect("a list")
        .iter()
        .filter_map(|photo| photo["page"].as_str())
        .collect();
    assert_eq!(
        pages,
        [
            "https://commons.wikimedia.org/wiki/File:Cafe_front.jpg",
            "https://commons.wikimedia.org/wiki/File:Terrace.jpg",
            "https://commons.wikimedia.org/wiki/File:Counter.jpg",
        ]
    );
}

#[tokio::test]
async fn photos_say_so_when_wikimedia_cannot_be_reached() {
    let app = app(&write_store("photos-down", STORE_SCHEMA_VERSION).await).await;
    let (status, cache, problem) = get(&app, "/places/osm:node:10/photos").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{problem}");
    assert_ne!(cache.as_deref(), Some("public, max-age=3600"));
}

#[tokio::test]
async fn reviews_are_those_about_the_place_newest_first_with_a_summary() {
    let (mangrove, asked) = fake_wikimedia().await;
    let app = app_with_wikimedia(
        &write_store("reviews", STORE_SCHEMA_VERSION).await,
        mangrove,
    )
    .await;
    let (status, cache, answer) = get(&app, "/places/osm:node:10/reviews").await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(cache.as_deref(), Some("public, max-age=900"));
    let signatures: Vec<&str> = answer["reviews"]
        .as_array()
        .expect("a list")
        .iter()
        .filter_map(|review| review["signature"].as_str())
        .collect();
    assert_eq!(
        signatures,
        ["new", "old"],
        "the bakery's review isn't the café's"
    );
    assert_eq!(answer["reviews"][0]["license"], "CC-BY-SA-4.0");
    assert_eq!(answer["reviews"][1]["nickname"], "Rui");
    assert_eq!(answer["summary"]["average"], 4.0);
    assert_eq!(answer["summary"]["count"], 2);
    assert_eq!(
        answer["summary"]["stars"][0],
        json!({"stars": 5, "count": 1, "share": 0.5})
    );
    assert!(
        answer["write_url"]
            .as_str()
            .is_some_and(|url| url.starts_with("https://mangrove.reviews/search?sub=geo%3A"))
    );
    assert_eq!(answer["attribution"][0]["name"], "Mangrove");
    assert_eq!(
        get(&app, "/places/osm:node:10/reviews").await.0,
        StatusCode::OK
    );
    assert_eq!(
        asked.count.load(Ordering::SeqCst),
        1,
        "kept for the second visitor"
    );
    assert_eq!(
        asked.leaked.load(Ordering::SeqCst),
        0,
        "nothing of the visitor's"
    );

    let down = crate::app(&write_store("reviews-down", STORE_SCHEMA_VERSION).await).await;
    assert_eq!(
        get(&down, "/places/osm:node:10/reviews").await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );
}

#[tokio::test]
async fn places_in_a_box_come_nearest_its_middle_first() {
    let store = write_store("box", STORE_SCHEMA_VERSION).await;
    let app = app(&store).await;

    let (status, cache, body) = get(&app, "/places?bbox=-9.2,38.7,-9.1,38.8").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(cache.as_deref(), Some("public, max-age=3600"));
    assert_eq!(body["more"], false);
    let places = body["places"].as_array().expect("places");
    assert_eq!(places.len(), 1);
    assert_eq!(places[0]["id"], "osm:node:10");
    assert_eq!(places[0]["kind"], "cafe");
    assert_eq!(places[0]["opening_hours"], "Mo-Fr 08:00-19:00");
    assert_eq!(places[0]["cuisine"], json!(["coffee_shop", "portuguese"]));
    assert_eq!(body["attribution"][0]["licence"], "ODbL-1.0");

    let (_, _, body) = get(&app, "/places?bbox=-9.2,38.7,-9.1,38.8&kind=park,museum").await;
    assert_eq!(body["places"], json!([]));
    let (_, _, body) = get(&app, "/places?bbox=150.5,-34.5,152,-33&kind=park&limit=1").await;
    assert_eq!(body["places"][0]["id"], "osm:way:20");
    assert!(body["places"][0].get("cuisine").is_none());

    // A store built before the positions had their own table answers the same.
    let mut older = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&store))
        .await
        .expect("the store");
    sqlx::query("DROP TABLE places_rtree")
        .execute(&mut older)
        .await
        .expect("dropped");
    older.close().await.expect("closed");
    let older = crate::app(&store).await;
    let (_, _, body) = get(&older, "/places?bbox=-9.2,38.7,-9.1,38.8").await;
    assert_eq!(body["places"][0]["id"], "osm:node:10");
    let (_, _, body) = get(&older, "/places?bbox=150.5,-34.5,152,-33&kind=park&limit=1").await;
    assert_eq!(body["places"][0]["id"], "osm:way:20");

    for bad in [
        "/places",
        "/places?bbox=-9.1,38.7,-9.2,38.8",
        "/places?bbox=-12,38,-9,39",
        "/places?bbox=a,b,c,d",
        "/places?bbox=-9.2,38.7,-9.1,38.8&limit=0",
        "/places?bbox=-9.2,38.7,-9.1,38.8&limit=501",
    ] {
        let (status, _, body) = get(&app, bad).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}: {body}");
    }
}

/// OpenStreetMap after someone's edits: the café has new hours, a new name and has moved, and
/// the park is gone.
async fn openstreetmap(
    State(asked): State<Asked>,
    headers: HeaderMap,
    UrlPath((kind, file)): UrlPath<(String, String)>,
) -> Response {
    note(&asked, &headers);
    match (kind.as_str(), file.as_str()) {
        ("node", "10.json") => Json(json!({"version": "0.6", "elements": [{
            "type": "node", "id": 10, "lat": 38.711_234_56, "lon": -9.161,
            "timestamp": "2026-12-22T18:04:05Z", "version": 8, "user": "someone",
            "tags": {
                "amenity": "restaurant", "name": "Estrela Nova", "old_name": "Café Estrela",
                "addr:housenumber": "14", "addr:street": "Rua da Estrela", "addr:city": "Lisbon",
                "opening_hours": "Tu-Su 10:00-22:00", "cuisine": "portuguese",
            },
        }]}))
        .into_response(),
        // Something the place data has no kind for.
        ("node", "92.json") => Json(json!({"version": "0.6", "elements": [{
            "type": "node", "id": 92, "lat": 38.72, "lon": -9.17,
            "timestamp": "2026-12-01T00:00:00Z", "version": 1,
            "tags": {"natural": "peak", "name": "Little Hill"},
        }]}))
        .into_response(),
        _ => StatusCode::GONE.into_response(),
    }
}

async fn fake_openstreetmap() -> (SocketAddr, Asked) {
    let asked = Asked::default();
    let app = Router::new()
        .route("/api/0.6/{kind}/{file}", route_get(openstreetmap))
        .with_state(asked.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("a port");
    let address = listener.local_addr().expect("an address");
    tokio::spawn(async move { axum::serve(listener, app).await.expect("serve") });
    (address, asked)
}

#[tokio::test]
async fn a_refreshed_place_shows_its_edit_until_a_newer_build_has_it() {
    let (osm, asked) = fake_openstreetmap().await;
    let store = write_store("refresh", STORE_SCHEMA_VERSION).await;
    let app = app_with_wikimedia(&store, osm).await;

    let (status, cache, fresh) = post(&app, "/places/osm:node:10/refresh").await;
    assert_eq!(status, StatusCode::OK, "{fresh}");
    assert_eq!(cache.as_deref(), Some("no-store"));
    assert_eq!(fresh["name"], "Estrela Nova");
    assert_eq!(fresh["other_names"], json!(["Café Estrela"]));
    assert_eq!(fresh["kind"], "restaurant");
    assert_eq!(fresh["address"], "14 Rua da Estrela, Lisbon");
    assert_eq!(
        (fresh["lat"].as_f64(), fresh["lon"].as_f64()),
        (Some(38.711_235), Some(-9.161))
    );
    assert_eq!(fresh["opening_hours"], "Tu-Su 10:00-22:00");
    assert_eq!(fresh["last_edited"], "2026-12-22");
    // What the edit took away is gone, and what only the build knows stays.
    assert_eq!(fresh["contact"], json!({}));
    assert!(fresh.get("wheelchair").is_none());
    assert!(fresh.get("wikidata").is_none());
    assert_eq!(fresh["time_zone"], "Europe/Lisbon");
    assert_eq!(fresh["areas"][0]["name"], "Lisbon");

    // Every later answer has it too, without asking OpenStreetMap again.
    let (_, _, place) = get(&app, "/places/osm:node:10").await;
    assert_eq!(place["name"], "Estrela Nova");
    let (_, _, list) = get(&app, "/places?bbox=-9.2,38.7,-9.1,38.8").await;
    assert_eq!(list["places"][0]["name"], "Estrela Nova");
    assert_eq!(list["places"][0]["cuisine"], json!(["portuguese"]));
    post(&app, "/places/osm:node:10/refresh").await;
    assert_eq!(asked.count.load(Ordering::SeqCst), 1);
    assert_eq!(asked.leaked.load(Ordering::SeqCst), 0);

    // A build that read a later edit wins.
    let mut newer = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(&store))
        .await
        .expect("the store");
    sqlx::query("UPDATE places SET last_edited = '2026-12-23' WHERE id = 'osm:node:10'")
        .execute(&mut newer)
        .await
        .expect("a later edit");
    newer.close().await.expect("closed");
    let (_, _, place) = get(&app, "/places/osm:node:10").await;
    assert_eq!(place["name"], "Café Estrela");
}

#[tokio::test]
async fn a_deleted_place_is_not_found_once_refreshed() {
    let (osm, _) = fake_openstreetmap().await;
    let app = app_with_wikimedia(
        &write_store("refresh-gone", STORE_SCHEMA_VERSION).await,
        osm,
    )
    .await;
    assert_eq!(get(&app, "/places/osm:way:20").await.0, StatusCode::OK);
    let (status, _, _) = post(&app, "/places/osm:way:20/refresh").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    for uri in ["/places/osm:way:20", "/places/osm:way:20/reviews"] {
        assert_eq!(get(&app, uri).await.0, StatusCode::NOT_FOUND, "{uri}");
    }
    let (_, _, list) = get(&app, "/places?bbox=150.5,-34.5,152,-33").await;
    assert_eq!(list["places"], json!([]));
}

#[tokio::test]
async fn refreshes_are_limited_and_only_for_places_the_server_has() {
    let (osm, asked) = fake_openstreetmap().await;
    let app = app_with_wikimedia(
        &write_store("refresh-limits", STORE_SCHEMA_VERSION).await,
        osm,
    )
    .await;
    let (status, _, _) = post(&app, "/places/osm:node:999/refresh").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(asked.count.load(Ordering::SeqCst), 0);

    for _ in 0..20 {
        assert_eq!(
            post(&app, "/places/osm:node:10/refresh").await.0,
            StatusCode::OK
        );
    }
    let (status, _, problem) = post(&app, "/places/osm:node:10/refresh").await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{problem}");
}

#[tokio::test]
async fn a_refresh_says_so_when_openstreetmap_cannot_be_reached() {
    let app = app(&write_store("refresh-down", STORE_SCHEMA_VERSION).await).await;
    let (status, _, _) = post(&app, "/places/osm:node:10/refresh").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    let (_, _, place) = get(&app, "/places/osm:node:10").await;
    assert_eq!(
        place["name"], "Café Estrela",
        "the stored place still answers"
    );
}

#[tokio::test]
async fn places_the_store_lacks_come_from_the_map_and_open() {
    let store = write_store("map", STORE_SCHEMA_VERSION).await;
    let point = |node, name, lon, lat| Point {
        node,
        name,
        kind: "cafe",
        lon,
        lat,
    };
    let archive = store.with_file_name("map.pmtiles");
    fixture::write(
        &archive,
        [-20.0, 30.0, 0.0, 45.0],
        &[
            // The store has this one, so it is listed once, as the store says.
            point(10, "Café Estrela", -9.16, 38.71),
            point(90, "Map Café", -9.161, 38.711),
            point(91, "Another Café", -9.2, 38.75),
        ],
    )
    .expect("a basemap");
    let config = Config {
        store: store.display().to_string(),
        basemap: archive.display().to_string(),
        // Nothing listens there, so opening a listed place gets only what the map says.
        osm_api: "http://127.0.0.1:9".to_owned(),
        ..Config::default()
    };
    let module = Places::build(config, &Shared::new())
        .await
        .expect("the module builds");
    assert_eq!(module.reach(), Some([-20.0, 30.0, 0.0, 45.0]));
    let app = std::sync::Arc::new(module).routes();

    // Not listed yet, so there is nothing to open.
    let (status, _, _) = get(&app, "/places/osm:node:90").await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, _, answer) = get(&app, "/places?bbox=-9.3,38.6,-9.0,38.8&kind=cafe").await;
    assert_eq!(status, StatusCode::OK);
    let listed = answer["places"].as_array().expect("places");
    let ids: Vec<&str> = listed
        .iter()
        .map(|place| place["id"].as_str().expect("an id"))
        .collect();
    assert_eq!(ids, ["osm:node:10", "osm:node:90", "osm:node:91"]);
    assert_eq!(listed[0]["opening_hours"], "Mo-Fr 08:00-19:00");
    assert!(listed[1].get("opening_hours").is_none());
    assert_eq!(answer["more"], false);
    assert!(answer.get("partial").is_none());

    let (status, _, answer) = get(&app, "/places?bbox=-9.3,38.6,-9.0,38.8&limit=1").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer["more"], true);

    // Too wide to read every tile of.
    let (_, _, answer) = get(&app, "/places?bbox=-10,38,-8,40").await;
    assert_eq!(answer["partial"], true);

    let (status, _, place) = get(&app, "/places/osm:node:90").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(place["name"], "Map Café");
    assert!(place.get("opening_hours").is_none());
    assert!(place.get("open").is_none());
}

/// The module over the test store and a basemap of these places, with a stand-in
/// `OpenStreetMap`.
async fn app_over_map(store: &Path, archive: &Path) -> Router {
    let (osm, _) = fake_openstreetmap().await;
    let config = Config {
        store: store.display().to_string(),
        basemap: archive.display().to_string(),
        osm_api: format!("http://{osm}"),
        ..Config::default()
    };
    let module = Places::build(config, &Shared::new())
        .await
        .expect("the module builds");
    std::sync::Arc::new(module).routes()
}

#[tokio::test]
async fn a_listed_place_opens_whatever_its_kind_unless_it_was_deleted() {
    let store = write_store("kinds", STORE_SCHEMA_VERSION).await;
    let archive = store.with_file_name("kinds.pmtiles");
    let point = |node, name, kind| Point {
        node,
        name,
        kind,
        lon: -9.17,
        lat: 38.72,
    };
    fixture::write(
        &archive,
        [-20.0, 30.0, 0.0, 45.0],
        // 93 is gone from OpenStreetMap; the map was cut before.
        &[point(92, "Little Hill", "peak"), point(93, "Gone", "peak")],
    )
    .expect("a basemap");
    let app = app_over_map(&store, &archive).await;
    get(&app, "/places?bbox=-9.3,38.6,-9.0,38.8&kind=peak").await;

    let (status, _, place) = get(&app, "/places/osm:node:92").await;
    assert_eq!(status, StatusCode::OK, "{place}");
    assert_eq!(place["name"], "Little Hill");
    let (status, _, _) = get(&app, "/places/osm:node:93").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_damaged_basemap_leaves_the_stores_places_listed() {
    let store = write_store("damaged", STORE_SCHEMA_VERSION).await;
    let archive = store.with_file_name("damaged.pmtiles");
    fixture::write(
        &archive,
        [-20.0, 30.0, 0.0, 45.0],
        &[Point {
            node: 94,
            name: "Lost",
            kind: "cafe",
            lon: -9.16,
            lat: 38.71,
        }],
    )
    .expect("a basemap");
    // Cut off the end of the only tile.
    let bytes = std::fs::read(&archive).expect("the archive");
    std::fs::write(&archive, &bytes[..bytes.len() - 6]).expect("a damaged archive");
    let app = app_over_map(&store, &archive).await;

    let (status, _, answer) = get(&app, "/places?bbox=-9.3,38.6,-9.0,38.8&kind=cafe").await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["places"][0]["id"], "osm:node:10");
    assert_eq!(answer["partial"], true);
}
