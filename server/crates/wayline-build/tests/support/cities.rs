//! Real places in cities on several continents, and what people might type to find them:
//! `tests/fixtures/cities.json`. The search quality test and `cargo xtask compare search` build
//! a real search index from them and ask the server's own `/search`.

use std::{collections::BTreeMap, path::Path};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use serde::Deserialize;
use tower::ServiceExt as _;
use wayline_build::{
    stage::{Context, run_all},
    stages::{self, SEARCH_INDEX_FOLDER},
};
use wayline_kit::{Module as _, Shared};
use wayline_search::{Config, Search};

use super::{Object, node, relation, way};

/// The file, read.
#[derive(Debug, Deserialize)]
pub struct Cities {
    pub cities: Vec<City>,
}

/// One city's places and searches.
#[derive(Debug, Deserialize)]
pub struct City {
    pub city: String,
    /// Where the person searching looks at the map: longitude and latitude.
    pub at: [f64; 2],
    pub places: Vec<Place>,
    pub searches: Vec<Asked>,
}

/// One OpenStreetMap object.
#[derive(Debug, Deserialize)]
pub struct Place {
    /// `node/123`.
    pub id: String,
    pub at: [f64; 2],
    /// West, south, east and north, for a way or relation.
    #[serde(rename = "box")]
    pub bounds: Option<[f64; 4]>,
    pub tags: BTreeMap<String, String>,
}

/// One search and the places it should find first, in order.
#[derive(Debug, Deserialize)]
pub struct Asked {
    pub q: String,
    pub first: Vec<String>,
    /// Where the map is, when not over the city.
    pub at: Option<[f64; 2]>,
    /// The last word isn't finished yet, so it is asked of `/search/suggest`.
    #[serde(default)]
    pub typing: bool,
    /// What the search is there to show.
    pub why: Option<String>,
}

pub fn read() -> Cities {
    serde_json::from_str(include_str!("../fixtures/cities.json")).expect("the cities file")
}

/// The places of every city as an extract. The searches of one city meet the places of the
/// others too, as they do on a server that holds more than one city.
fn objects(cities: &Cities) -> Vec<Object> {
    let mut objects = Vec::new();
    // Far above any id OpenStreetMap has given out, for the corners and outlines made here.
    let mut made_up = 1 << 50;
    for place in cities.cities.iter().flat_map(|city| &city.places) {
        let (kind, id) = place.id.split_once('/').expect("a kind and an id");
        let id = id.parse().expect("a number");
        let mut tags: Vec<(&str, &str)> = place
            .tags
            .iter()
            .map(|(key, value)| (key.as_str(), value.as_str()))
            .collect();
        if kind == "node" {
            objects.push(node(id, place.at[0], place.at[1], &tags));
            continue;
        }
        let [west, south, east, north] = place.bounds.expect("a box");
        let corners = [(west, south), (east, south), (east, north), (west, north)];
        let refs: Vec<i64> = (0..4).chain([0]).map(|corner| made_up + corner).collect();
        for (&corner, (lon, lat)) in refs.iter().zip(corners) {
            objects.push(node(corner, lon, lat, &[]));
        }
        made_up += 4;
        if kind == "way" {
            objects.push(way(id, &refs, &tags));
        } else {
            tags.push(("type", "boundary"));
            objects.push(way(made_up, &refs, &[]));
            objects.push(relation(id, &[(made_up, "outer")], &tags));
            made_up += 1;
        }
    }
    objects
}

/// Builds the search index of every city in `folder` with the real stages, and answers with the
/// search module that serves it. No request leaves this machine.
pub async fn server(cities: &Cities, folder: &Path) -> Router {
    let extract = folder.join("cities.osm.pbf");
    super::write(&extract, &objects(cities));
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    let index = context.work.join(SEARCH_INDEX_FOLDER);
    tokio::task::spawn_blocking(move || {
        run_all(
            &[
                &stages::Places,
                &stages::AdminAreas,
                &stages::Addresses,
                &stages::Streets,
                &stages::SearchIndex,
            ],
            &context,
            false,
        )
        .expect("the build");
    })
    .await
    .expect("the build thread");
    let config = Config {
        index: index.display().to_string(),
        photon_url: String::new(),
        ..Config::default()
    };
    std::sync::Arc::new(
        Search::build(config, &Shared::new())
            .await
            .expect("the search module"),
    )
    .routes()
}

/// The ids the server finds, best first, as `node/123`.
pub async fn ask(server: &Router, city: &City, asked: &Asked) -> Vec<String> {
    let [lon, lat] = asked.at.unwrap_or(city.at);
    let path = if asked.typing {
        "/search/suggest"
    } else {
        "/search"
    };
    let words: String = asked.q.bytes().map(|byte| format!("%{byte:02X}")).collect();
    let request = Request::get(format!("{path}?q={words}&lat={lat}&lon={lon}&limit=5"))
        .body(Body::empty())
        .expect("a request");
    let response = server.clone().oneshot(request).await.expect("an answer");
    assert!(response.status().is_success(), "{}", asked.q);
    let body = to_bytes(response.into_body(), 1 << 20)
        .await
        .expect("the body");
    let answer: serde_json::Value = serde_json::from_slice(&body).expect("JSON");
    answer["results"]
        .as_array()
        .expect("results")
        .iter()
        .map(|result| {
            let id = result["id"].as_str().expect("an id");
            id.trim_start_matches("osm:").replace(':', "/")
        })
        .collect()
}
