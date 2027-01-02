//! `/search`, `/search/suggest` and `/reverse` over a small index, with a fake worldwide
//! geocoder on this machine, so no test reaches the network.

use std::{
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex, PoisonError},
};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::{RawQuery, State},
    http::{Request, StatusCode, header},
    response::IntoResponse,
    routing::get,
};
use serde_json::Value;
use tower::ServiceExt;
use wayline_basemap::{fixture, fixture::Point};
use wayline_kit::{Module, Release, Shared};
use wayline_search::{Config, ESTIMATED_ID, Entry, IndexWriter, Record, Search};

const WORLDWIDE: &str = r#"{"type":"FeatureCollection","features":[
    {"geometry":{"type":"Point","coordinates":[-70.25,43.66]},
     "properties":{"osm_type":"R","osm_id":5,"osm_key":"place","osm_value":"city","type":"city",
                   "name":"Faraway","state":"Coastal","country":"Elsewhere"}}]}"#;

/// The geocoder's answer when it finds nothing.
const NOTHING: &str = r#"{"type":"FeatureCollection","features":[]}"#;

/// A town, and a shop, both called exactly "Mill".
const MILL: &str = r#"{"type":"FeatureCollection","features":[
    {"geometry":{"type":"Point","coordinates":[-40.0,20.0]},
     "properties":{"osm_type":"N","osm_id":40,"osm_key":"shop","osm_value":"bakery","type":"house",
                   "name":"Mill"}},
    {"geometry":{"type":"Point","coordinates":[-41.0,21.0]},
     "properties":{"osm_type":"R","osm_id":41,"osm_key":"place","osm_value":"town","type":"city",
                   "name":"Mill"}},
    {"geometry":{"type":"Point","coordinates":[-42.0,22.0]},
     "properties":{"osm_type":"N","osm_id":42,"osm_key":"place","osm_value":"farm","type":"house",
                   "name":"Mill"}}]}"#;

/// A station called "Mill", which only a search for stations of that name finds.
const MILL_STATION: &str = r#"{"type":"FeatureCollection","features":[
    {"geometry":{"type":"Point","coordinates":[10.1,50.1]},
     "properties":{"osm_type":"N","osm_id":60,"osm_key":"railway","osm_value":"station","type":"house",
                   "name":"Mill"}}]}"#;

/// A station named without the word, and a shop with its name.
const RIVERSIDE: &str = r#"{"type":"FeatureCollection","features":[
    {"geometry":{"type":"Point","coordinates":[-50.0,30.0]},
     "properties":{"osm_type":"N","osm_id":50,"osm_key":"railway","osm_value":"station","type":"house",
                   "name":"Riverside"}},
    {"geometry":{"type":"Point","coordinates":[-51.0,31.0]},
     "properties":{"osm_type":"N","osm_id":51,"osm_key":"shop","osm_value":"bakery","type":"house",
                   "name":"Riverside"}}]}"#;

/// A town with an extent, and things that only share its name.
const HARBOUR: &str = r#"{"type":"FeatureCollection","features":[
    {"geometry":{"type":"Point","coordinates":[30.0,-10.0]},
     "properties":{"osm_type":"R","osm_id":20,"osm_key":"place","osm_value":"city","type":"city",
                   "name":"New Harbour","extent":[29.9,-9.9,30.1,-10.1]}},
    {"geometry":{"type":"Point","coordinates":[30.01,-10.01]},
     "properties":{"osm_type":"W","osm_id":21,"osm_key":"man_made","osm_value":"bridge","type":"house",
                   "name":"New Harbour Bridge","city":"New Harbour"}}]}"#;

/// What a search for "fedex" inside that town gets back.
const INSIDE: &str = r#"{"type":"FeatureCollection","features":[
    {"geometry":{"type":"Point","coordinates":[30.02,-10.02]},
     "properties":{"osm_type":"N","osm_id":30,"osm_key":"amenity","osm_value":"post_office",
                   "type":"house","name":"FedEx Office","city":"New Harbour"}},
    {"geometry":{"type":"Point","coordinates":[30.0,-10.0]},
     "properties":{"osm_type":"N","osm_id":31,"osm_key":"amenity","osm_value":"police",
                   "type":"house","name":"New Harbour Police"}}]}"#;

type Asked = Arc<Mutex<Vec<String>>>;

async fn fake_geocoder() -> (SocketAddr, Asked) {
    let asked = Asked::default();
    let app = Router::new()
        .route(
            "/api/",
            get(
                |State(asked): State<Asked>, RawQuery(query): RawQuery| async move {
                    let query = query.unwrap_or_default();
                    let answer = if query.starts_with("q=nowhere") {
                        NOTHING
                    } else if query.starts_with("q=mill&") {
                        MILL
                    } else if query.starts_with("q=Mill&")
                        && query.contains("osm_tag=railway%3Astation")
                    {
                        MILL_STATION
                    } else if query.starts_with("q=riverside+station&") {
                        RIVERSIDE
                    } else if query.contains("&bbox=") {
                        if query.starts_with("q=fedex&") {
                            INSIDE
                        } else {
                            HARBOUR
                        }
                    } else if query.to_lowercase().contains("harbour") {
                        HARBOUR
                    } else {
                        WORLDWIDE
                    };
                    asked
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .push(query);
                    ([(header::CONTENT_TYPE, "application/json")], answer).into_response()
                },
            ),
        )
        .with_state(Arc::clone(&asked));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move { axum::serve(listener, app).await.expect("serve") });
    (address, asked)
}

fn entry(id: &str, record: Record, name: &str, point: [f64; 2]) -> Entry {
    Entry {
        id: id.to_owned(),
        record,
        name: name.to_owned(),
        other_names: Vec::new(),
        kind: None,
        point,
        areas: vec!["Riverton".to_owned(), "Exampleland".to_owned()],
        other_words: Vec::new(),
        couriers: Vec::new(),
        reviews: Vec::new(),
        importance: 0.1,
    }
}

fn build_index(name: &str) -> PathBuf {
    let folder =
        std::env::temp_dir().join(format!("wayline-search-api-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    let mut writer = IndexWriter::create(&folder).expect("a new index");
    for entry in [
        Entry {
            kind: Some("cafe".to_owned()),
            ..entry("osm:node:1", Record::Place, "Mill Cafe", [10.0, 50.0])
        },
        Entry {
            kind: Some("park".to_owned()),
            ..entry("osm:way:2", Record::Place, "Riverside Park", [10.01, 50.01])
        },
        Entry {
            kind: Some("administrative".to_owned()),
            areas: vec!["Exampleland".to_owned()],
            importance: 0.6,
            ..entry("osm:relation:3", Record::Area, "Riverton", [10.0, 50.0])
        },
        entry(
            "osm:node:4",
            Record::Address,
            "12 Mill Road",
            [10.0002, 50.0002],
        ),
        entry(
            &format!("{ESTIMATED_ID}14:50.0002000,10.0004000"),
            Record::Address,
            "14 Mill Road",
            [10.0004, 50.0002],
        ),
    ] {
        writer.add(&entry).expect("adding");
    }
    writer.finish().expect("finishing");
    folder
}

async fn app(index: Option<PathBuf>, geocoder: Option<SocketAddr>) -> Router {
    let config = Config {
        index: index
            .map(|folder| folder.display().to_string())
            .unwrap_or_default(),
        photon_url: geocoder
            .map(|address| format!("http://{address}/api/"))
            .unwrap_or_default(),
        photon_spacing_ms: Some(0),
        ..Config::default()
    };
    let search = Arc::new(Search::build(config, &Shared::new()).await.expect("build"));
    search.routes()
}

async fn get_json(app: &Router, uri: &str) -> (StatusCode, Option<String>, Value) {
    let response = app
        .clone()
        .oneshot(Request::get(uri).body(Body::empty()).expect("request"))
        .await
        .expect("response");
    let status = response.status();
    let cache = response
        .headers()
        .get(header::CACHE_CONTROL)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let body = to_bytes(response.into_body(), 1 << 20).await.expect("body");
    let json = serde_json::from_slice(&body).unwrap_or(Value::Null);
    (status, cache, json)
}

fn ids(answer: &Value) -> Vec<&str> {
    answer["results"]
        .as_array()
        .expect("results")
        .iter()
        .map(|result| result["id"].as_str().expect("id"))
        .collect()
}

#[tokio::test]
async fn search_reads_the_index_and_asks_worldwide_only_when_it_has_nothing() {
    let (address, asked) = fake_geocoder().await;
    let app = app(Some(build_index("search")), Some(address)).await;

    let (status, cache, answer) = get_json(&app, "/search?q=mill%20cafe&lat=50&lon=10").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache.as_deref(), Some("public, max-age=300"));
    assert_eq!(ids(&answer), ["osm:node:1"]);
    let first = &answer["results"][0];
    assert_eq!(first["type"], "place");
    assert_eq!(first["kind"], "cafe");
    assert_eq!(first["found_in"], "index");
    assert_eq!(first["areas"][0], "Riverton");
    assert_eq!(answer["attribution"].as_array().map(Vec::len), Some(1));
    // An area from the index carries no kind.
    let (_, _, answer) = get_json(&app, "/search?q=riverton").await;
    assert_eq!(answer["results"][0]["id"], "osm:relation:3");
    assert_eq!(answer["results"][0]["type"], "area");
    assert!(answer["results"][0].get("kind").is_none());
    assert!(
        asked
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_empty()
    );

    let (status, cache, answer) =
        get_json(&app, "/search?q=faraway&lat=43.6612&lon=-70.2553").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache.as_deref(), Some("public, max-age=3600"));
    assert_eq!(ids(&answer), ["osm:relation:5"]);
    assert_eq!(answer["results"][0]["found_in"], "worldwide");
    assert_eq!(answer["results"][0]["areas"][0], "Coastal");
    assert_eq!(answer["attribution"].as_array().map(Vec::len), Some(2));
    // The geocoder gets the words and a rounded position, nothing more.
    let asked = asked.lock().unwrap_or_else(PoisonError::into_inner).clone();
    assert_eq!(asked, ["q=faraway&lang=en&lat=43.7&lon=-70.3&limit=10"]);
    // Finding nothing anywhere is kept only briefly, since the map data may catch up.
    let (status, cache, answer) = get_json(&app, "/search?q=nowhere").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache.as_deref(), Some("public, max-age=60"));
    assert!(ids(&answer).is_empty());
}

#[tokio::test]
async fn suggestions_complete_the_last_word_from_the_index_alone() {
    let (address, asked) = fake_geocoder().await;
    let app = app(Some(build_index("suggest")), Some(address)).await;
    let (status, _, answer) = get_json(&app, "/search/suggest?q=riversi").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ids(&answer), ["osm:way:2"]);
    // One letter isn't treated as the start of a word.
    let (_, _, answer) = get_json(&app, "/search/suggest?q=r").await;
    assert!(ids(&answer).is_empty());
    let (_, _, answer) = get_json(&app, "/search/suggest?q=faraw").await;
    assert!(ids(&answer).is_empty());
    assert!(
        asked
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_empty()
    );
}

#[tokio::test]
async fn reloads_the_index_from_a_new_release() {
    let old_index = build_index("reload-old");
    let release_path = std::env::temp_dir().join(format!(
        "wayline-search-release-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("time after epoch")
            .as_nanos()
    ));
    let new_index = release_path.join("search");
    std::fs::create_dir_all(&release_path).expect("release folder");
    let mut writer = IndexWriter::create(&new_index).expect("new index");
    writer
        .add(&entry(
            "osm:node:99",
            Record::Place,
            "New Garden",
            [10.0, 50.0],
        ))
        .expect("new entry");
    writer.finish().expect("finish new index");

    let config = Config {
        index: old_index.display().to_string(),
        photon_url: String::new(),
        ..Config::default()
    };
    let search = Arc::new(Search::build(config, &Shared::new()).await.expect("build"));
    let app = search.routes();
    assert!(ids(&get_json(&app, "/search?q=Mill").await.2).contains(&"osm:node:1"));

    search
        .on_release(&Release {
            id: "new".to_owned(),
            path: release_path.clone(),
        })
        .await
        .expect("reload index");
    assert_eq!(
        ids(&get_json(&app, "/search?q=New%20Garden").await.2),
        ["osm:node:99"]
    );
    let invalid_release = release_path.join("invalid");
    std::fs::create_dir(&invalid_release).expect("invalid release folder");
    assert!(
        search
            .on_release(&Release {
                id: "invalid".to_owned(),
                path: invalid_release,
            })
            .await
            .is_err()
    );
    assert_eq!(
        ids(&get_json(&app, "/search?q=New%20Garden").await.2),
        ["osm:node:99"]
    );

    std::fs::remove_dir_all(release_path).expect("remove release");
    std::fs::remove_dir_all(old_index).expect("remove old index");
}

#[tokio::test]
async fn reverse_finds_the_address_and_place_at_a_point() {
    let app = app(Some(build_index("reverse")), None).await;
    let (status, _, answer) = get_json(&app, "/reverse?lat=50.0001&lon=10.0001").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer["covered"], true);
    assert_eq!(answer["address"]["id"], "osm:node:4");
    assert_eq!(answer["address"]["name"], "12 Mill Road");
    assert_eq!(answer["place"]["id"], "osm:node:1");
    let distance = answer["place"]["distance_m"].as_f64().expect("a distance");
    assert!((10.0..20.0).contains(&distance), "{distance}");
    assert_eq!(
        answer["areas"],
        serde_json::json!(["Riverton", "Exampleland"])
    );

    // Between the two, a little nearer the worked-out number: the mapped one is still the answer.
    let (_, _, answer) = get_json(&app, "/reverse?lat=50.0002&lon=10.00031").await;
    assert_eq!(answer["address"]["name"], "12 Mill Road");
    assert!(answer["address"].get("estimated").is_none());
    // Right at the worked-out number, it is the answer and says what it is.
    let (_, _, answer) = get_json(&app, "/reverse?lat=50.0002&lon=10.0004").await;
    assert_eq!(answer["address"]["name"], "14 Mill Road");
    assert_eq!(answer["address"]["estimated"], true);
    let (_, _, answer) = get_json(&app, "/search?q=14+mill+road").await;
    assert_eq!(answer["results"][0]["estimated"], true);

    // Far from everything: nothing, but still covered.
    let (_, _, answer) = get_json(&app, "/reverse?lat=51&lon=11").await;
    assert!(answer.get("address").is_none() && answer.get("place").is_none());
    assert_eq!(answer["covered"], true);
}

#[tokio::test]
async fn without_an_index_searches_go_worldwide_and_reverse_says_so() {
    let (address, _) = fake_geocoder().await;
    let app = app(None, Some(address)).await;
    let (_, _, answer) = get_json(&app, "/search?q=anything").await;
    assert_eq!(ids(&answer), ["osm:relation:5"]);
    let (_, _, answer) = get_json(&app, "/reverse?lat=50&lon=10").await;
    assert_eq!(answer["covered"], false);

    // With neither, a search is simply empty.
    let app = self::app(None, None).await;
    let (status, _, answer) = get_json(&app, "/search?q=anything").await;
    assert_eq!(status, StatusCode::OK);
    assert!(ids(&answer).is_empty());
}

#[tokio::test]
async fn bad_requests_are_problems() {
    let app = app(Some(build_index("bad")), None).await;
    for uri in [
        "/search",
        "/search?q=%20%20",
        "/search?q=cafe&lat=50",
        "/search?q=cafe&limit=21",
        "/search/suggest?q=cafe&limit=11",
        "/reverse?lat=50",
        "/reverse?lat=91&lon=10",
    ] {
        let (status, _, answer) = get_json(&app, uri).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}");
        assert_eq!(
            answer["type"], "/api/wayline/v1/problems/invalid-request",
            "{uri}"
        );
    }
}

#[tokio::test]
async fn kinds_of_place_are_searched_by_word_or_category() {
    let (address, asked) = fake_geocoder().await;
    let app = app(Some(build_index("kinds")), Some(address)).await;

    // An everyday word for a kind of place, with or without "near me".
    for uri in [
        "/search?q=coffee&lat=50&lon=10",
        "/search?q=Cafes%20near%20me&lat=50&lon=10",
        "/search?category=coffee&lat=50&lon=10",
    ] {
        let (status, _, answer) = get_json(&app, uri).await;
        assert_eq!(status, StatusCode::OK, "{uri}");
        assert_eq!(ids(&answer), ["osm:node:1"], "{uri}");
    }
    // A category with words narrows by name.
    let (_, _, answer) = get_json(&app, "/search?category=parks&q=riverside").await;
    assert_eq!(ids(&answer), ["osm:way:2"]);
    let (_, _, answer) = get_json(&app, "/search?category=parks&q=mill").await;
    assert!(ids(&answer).is_empty());
    // A kind this server has none of stays empty: the worldwide geocoder only knows names.
    let (_, _, answer) = get_json(&app, "/search?q=gas%20stations").await;
    assert!(ids(&answer).is_empty());
    assert!(
        asked
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_empty()
    );

    let (status, _, answer) = get_json(&app, "/search?category=nightclubs").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(answer["type"], "/api/wayline/v1/problems/invalid-request");
}

#[tokio::test]
async fn the_category_chips_come_in_order() {
    let app = app(None, None).await;
    let (status, cache, answer) = get_json(&app, "/search/categories").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cache.as_deref(), Some("public, max-age=86400"));
    let categories = answer["categories"].as_array().expect("categories");
    let ids: Vec<&str> = categories
        .iter()
        .map(|category| category["id"].as_str().expect("an id"))
        .collect();
    assert_eq!(
        ids,
        ["food", "hotels", "bars", "coffee", "parks", "transit"]
    );
    assert_eq!(categories[3]["title"], "Coffee");
    assert_eq!(categories[3]["icon"], "coffee");
    assert_eq!(
        categories[3]["kinds"],
        serde_json::json!(["cafe", "coffee_shop"])
    );
}

/// An app whose basemap holds these places.
async fn app_with_map(name: &str, geocoder: SocketAddr, points: &[Point<'_>]) -> Router {
    let archive = std::env::temp_dir().join(format!(
        "wayline-search-map-{name}-{}.pmtiles",
        std::process::id()
    ));
    fixture::write(&archive, [-20.0, -60.0, 40.0, 70.0], points).expect("a basemap");
    let config = Config {
        index: build_index(name).display().to_string(),
        basemap: archive.display().to_string(),
        photon_url: format!("http://{geocoder}/api/"),
        photon_spacing_ms: Some(0),
        ..Config::default()
    };
    let search = Arc::new(Search::build(config, &Shared::new()).await.expect("build"));
    search.routes()
}

fn on_the_map(node: u64, name: &'static str, kind: &'static str, lon: f64) -> Point<'static> {
    Point {
        node,
        name,
        kind,
        lon,
        lat: 50.0,
    }
}

#[tokio::test]
async fn names_and_kinds_are_found_on_the_map_where_the_index_has_none() {
    let (address, asked) = fake_geocoder().await;
    let app = app_with_map(
        "found",
        address,
        &[
            // The index has this one too.
            on_the_map(1, "Mill Cafe", "cafe", 10.0),
            on_the_map(70, "Harbour Courier", "courier", 10.02),
            on_the_map(71, "Corner Coffee", "cafe", 10.03),
        ],
    )
    .await;

    let (_, _, answer) = get_json(&app, "/search?q=courier&lat=50&lon=10").await;
    assert_eq!(ids(&answer), ["osm:node:70", "osm:relation:5"]);
    assert_eq!(answer["results"][0]["found_in"], "index");
    assert_eq!(
        asked.lock().unwrap_or_else(PoisonError::into_inner).len(),
        1,
        "the geocoder is still asked"
    );

    let (_, _, answer) = get_json(&app, "/search?category=coffee&lat=50&lon=10").await;
    assert_eq!(ids(&answer), ["osm:node:1", "osm:node:71"]);

    let (_, _, answer) = get_json(&app, "/search/suggest?q=harbour&lat=50&lon=10").await;
    assert_eq!(ids(&answer), ["osm:node:70"]);

    // With no position there is nowhere to read the map around.
    let (_, _, answer) = get_json(&app, "/search?q=courier").await;
    assert_eq!(ids(&answer), ["osm:relation:5"]);
}

fn names(answer: &Value) -> Vec<&str> {
    answer["results"]
        .as_array()
        .expect("results")
        .iter()
        .map(|result| result["name"].as_str().expect("a name"))
        .collect()
}

fn taken(asked: &Asked) -> Vec<String> {
    std::mem::take(&mut *asked.lock().unwrap_or_else(PoisonError::into_inner))
}

#[tokio::test]
async fn a_search_naming_an_area_looks_for_the_rest_inside_it() {
    let (geocoder, asked) = fake_geocoder().await;
    let app = app(None, Some(geocoder)).await;

    for query in [
        "fedex%20new%20harbour",
        "new%20harbour%20fedex",
        "fedex%20in%20New%20Harbour",
    ] {
        let (status, _, answer) = get_json(&app, &format!("/search?q={query}")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(names(&answer), ["FedEx Office"], "{query}");
        assert_eq!(answer["area"]["name"], "New Harbour");
        assert_eq!(answer["area"]["what"], "fedex");
        assert_eq!(
            answer["area"]["bbox"],
            serde_json::json!([29.9, -10.1, 30.1, -9.9])
        );
        // One call more than a search by name; the look inside the area is then cached.
        let asked = taken(&asked);
        if query.starts_with("fedex%20new") {
            assert_eq!(asked.len(), 2, "{asked:?}");
            assert!(asked[1].contains("bbox=29.9000%2C-10.1000%2C30.1000%2C-9.9000"));
        } else {
            assert_eq!(asked.len(), 1, "{query}: {asked:?}");
        }
    }

    // Nothing there is called that: say so rather than list what shares the area's name.
    let (_, _, answer) = get_json(&app, "/search?q=teleporter%20new%20harbour").await;
    assert_eq!(names(&answer), [""; 0]);
    assert_eq!(answer["area"]["what"], "teleporter");
}

#[tokio::test]
async fn the_whole_name_of_something_is_not_split() {
    let (geocoder, asked) = fake_geocoder().await;
    let app = app(None, Some(geocoder)).await;

    let (_, _, answer) = get_json(&app, "/search?q=new%20harbour%20bridge").await;
    assert!(names(&answer).contains(&"New Harbour Bridge"));
    assert_eq!(answer.get("area"), None);
    assert_eq!(taken(&asked).len(), 1);

    // "in" with no area after it: the whole text is searched, as before.
    let (_, _, answer) = get_json(&app, "/search?q=jack%20in%20the%20box").await;
    assert_eq!(answer.get("area"), None);
    let asked = taken(&asked);
    assert_eq!(asked.len(), 2);
    assert!(asked[1].starts_with("q=jack+in+the+box"), "{asked:?}");
}

#[tokio::test]
async fn a_kind_of_place_in_an_area_comes_from_the_index() {
    let (geocoder, asked) = fake_geocoder().await;
    let app = app(Some(build_index("area-kind")), Some(geocoder)).await;

    let (_, _, answer) = get_json(&app, "/search?q=coffee%20near%20Riverton").await;
    assert_eq!(names(&answer), ["Mill Cafe"]);
    assert_eq!(answer["area"]["name"], "Riverton");
    assert!(taken(&asked).is_empty());
}

#[tokio::test]
async fn the_map_is_searched_inside_a_named_area_too() {
    let (geocoder, _) = fake_geocoder().await;
    let app = app_with_map(
        "area-map",
        geocoder,
        &[Point {
            node: 80,
            name: "Courier Depot",
            kind: "courier",
            lon: 30.02,
            lat: -10.0,
        }],
    )
    .await;

    let (_, _, answer) = get_json(&app, "/search?q=courier%20in%20New%20Harbour").await;
    assert_eq!(answer["area"]["name"], "New Harbour");
    assert_eq!(names(&answer), ["Courier Depot"]);
}

#[tokio::test]
async fn a_basemap_does_not_widen_where_search_says_it_covers() {
    // The map holds no addresses or streets, so a client must still take those from the
    // worldwide geocoder there.
    let archive = std::env::temp_dir().join(format!(
        "wayline-search-reach-{}.pmtiles",
        std::process::id()
    ));
    fixture::write(&archive, [-20.0, -60.0, 40.0, 70.0], &[]).expect("a basemap");
    let config = Config {
        basemap: archive.display().to_string(),
        photon_url: String::new(),
        ..Config::default()
    };
    let search = Search::build(config, &Shared::new()).await.expect("build");
    assert!(wayline_kit::Module::reach(&search).is_empty());
}

#[tokio::test]
async fn a_name_cut_short_is_suggested_from_the_map() {
    let (geocoder, _) = fake_geocoder().await;
    let app = app_with_map(
        "typing",
        geocoder,
        &[on_the_map(90, "Harbour Courier", "courier", 10.02)],
    )
    .await;

    let (_, _, answer) = get_json(&app, "/search/suggest?q=harbour%20cour&lat=50&lon=10").await;
    assert_eq!(ids(&answer), ["osm:node:90"]);
    // A submitted search takes whole words.
    let (_, _, answer) = get_json(&app, "/search?q=harbour%20cour&lat=50&lon=10").await;
    assert!(!ids(&answer).contains(&"osm:node:90"));
}

#[tokio::test]
async fn a_name_only_sharing_a_word_still_finds_the_town_or_station_called_that() {
    let (geocoder, asked) = fake_geocoder().await;
    let app = app(Some(build_index("shared-word")), Some(geocoder)).await;

    // "Mill Cafe" has the word, and isn't called that; a town far away is.
    let (status, _, answer) = get_json(&app, "/search?q=mill").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(taken(&asked).len(), 1);
    assert_eq!(names(&answer)[..2], ["Mill", "Mill Cafe"]);
    // The shop far away that is also called "Mill" isn't added.
    assert_eq!(
        names(&answer)
            .iter()
            .filter(|name| **name == "Mill")
            .count(),
        1
    );
    // A station is named with the word or without it, and loose matches are left out.
    let (_, _, answer) = get_json(&app, "/search?q=riverside").await;
    assert_eq!(names(&answer), ["Riverside Park"]);
    taken(&asked);
    let (_, _, answer) = get_json(&app, "/search?q=riverside%20station").await;
    assert_eq!(names(&answer).first(), Some(&"Riverside"));
    taken(&asked);
    // An address the server has isn't sent anywhere.
    let (_, _, answer) = get_json(&app, "/search?q=12%20mill%20road%20riverton").await;
    assert!(!names(&answer).is_empty());
    assert!(taken(&asked).is_empty());
    // What is here keeps a place in a short answer.
    let (_, _, answer) = get_json(&app, "/search?q=mill&limit=1").await;
    assert_eq!(names(&answer), ["Mill Cafe"]);
    taken(&asked);

    // Called exactly that: this server's answer is enough.
    let (_, _, answer) = get_json(&app, "/search?q=mill%20cafe").await;
    assert_eq!(names(&answer), ["Mill Cafe"]);
    assert!(taken(&asked).is_empty());
}

#[tokio::test]
async fn a_station_mapped_without_the_word_is_found_with_it() {
    let (geocoder, asked) = fake_geocoder().await;
    // Only the map has anything, and it only has what is named after the station.
    let app = app_with_map(
        "station",
        geocoder,
        &[on_the_map(95, "Mill Station Bay 1", "bus_stop", 10.02)],
    )
    .await;

    let (status, _, answer) = get_json(&app, "/search?q=Mill%20Station&lat=50&lon=10").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(names(&answer), ["Mill", "Mill Station Bay 1"]);
    assert_eq!(taken(&asked).len(), 1);
}

#[tokio::test]
async fn search_returns_review_snippets_and_mangrove_attribution() {
    let folder =
        std::env::temp_dir().join(format!("wayline-search-api-reviews-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    let mut writer = IndexWriter::create(&folder).expect("a new index");
    writer
        .add(&Entry {
            kind: Some("cafe".to_owned()),
            reviews: vec!["Quiet corner tables and great oat milk lattes.".to_owned()],
            ..entry("osm:node:77", Record::Place, "Lantern Cafe", [10.0, 50.0])
        })
        .expect("an entry");
    writer.finish().expect("a finished index");
    let app = app(Some(folder), None).await;

    // Matching by name has no snippet and no Mangrove attribution.
    let (status, _, answer) = get_json(&app, "/search?q=lantern%20cafe").await;
    assert_eq!(status, StatusCode::OK);
    assert!(answer["results"][0]["review_snippet"].is_null());
    let providers: Vec<&str> = answer["attribution"]
        .as_array()
        .expect("attribution")
        .iter()
        .filter_map(|p| p["name"].as_str())
        .collect();
    assert!(!providers.contains(&"Mangrove"));

    // Matching a review keyword returns the snippet and credits Mangrove.
    let (status, _, answer) = get_json(&app, "/search?q=oat%20milk").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ids(&answer), ["osm:node:77"]);
    assert_eq!(answer["results"][0]["review_snippet"]["mentions"], 1);
    assert!(
        answer["results"][0]["review_snippet"]["text"]
            .as_str()
            .expect("snippet text")
            .contains("oat milk")
    );
    let providers: Vec<&str> = answer["attribution"]
        .as_array()
        .expect("attribution")
        .iter()
        .filter_map(|p| p["name"].as_str())
        .collect();
    assert!(providers.contains(&"Mangrove"));
}
