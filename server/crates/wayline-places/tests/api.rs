//! `/places/{id}` and `/areas/{id}` over a small place store written here, with places and
//! areas from more than one country.

use std::path::{Path, PathBuf};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
};
use serde_json::{Value, json};
use sqlx::{
    Connection as _,
    sqlite::{SqliteConnectOptions, SqliteConnection},
};
use tower::ServiceExt as _;
use wayline_kit::{Module as _, Shared};
use wayline_places::{Config, PlaceStore, Places, STORE_SCHEMA, STORE_SCHEMA_VERSION};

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
            json!({"leisure": "park", "name": "Harbour Park"}).to_string(),
            "[]",
        ),
    ] {
        sqlx::query(
            "INSERT INTO places (id, name, kind, lon, lat, address, is_shop, campus, check_date,
                last_edited, time_zone, aliases, tags, areas)
             VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, '2026-11-02', ?, ?, ?, ?)",
        )
        .bind(id)
        .bind(name)
        .bind(kind)
        .bind(lon)
        .bind(lat)
        .bind((id == "osm:node:10").then_some("12 Rua da Estrela, Lisbon"))
        .bind((id == "osm:node:10").then_some("2026-05-02"))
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
    let config = Config {
        store: store.display().to_string(),
    };
    let module = Places::build(config, &Shared::new())
        .await
        .expect("the module builds");
    std::sync::Arc::new(module).routes()
}

async fn get(app: &Router, uri: &str) -> (StatusCode, Option<String>, Value) {
    let response = app
        .clone()
        .oneshot(Request::get(uri).body(Body::empty()).expect("a request"))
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
