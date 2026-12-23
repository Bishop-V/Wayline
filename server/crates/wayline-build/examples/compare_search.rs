//! What the server's search answers for the searches in `tests/fixtures/cities.json`, as JSON
//! with the places it searched. `cargo xtask compare search` runs this and hands it to
//! `scripts/compare-search.mjs`, which asks the web app's own ranking the same.

#![allow(clippy::print_stdout, reason = "its output is what it is for")]

#[path = "../tests/support/mod.rs"]
mod support;

use std::fs;

use serde_json::{Value, json};
use support::cities::{ask, read, server};
use wayline_build::stages::{AREAS_FILE, PLACES_FILE};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cities = read();
    let folder =
        std::env::temp_dir().join(format!("wayline-compare-search-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder)?;
    let server = server(&cities, &folder).await;
    let mut searches = Vec::new();
    for city in &cities.cities {
        for asked in &city.searches {
            searches.push(json!({
                "city": city.city,
                "q": asked.q,
                "at": asked.at.unwrap_or(city.at),
                "expected": asked.first,
                "server": ask(&server, city, asked).await,
            }));
        }
    }
    let mut places = Vec::new();
    for file in [PLACES_FILE, AREAS_FILE] {
        for line in fs::read_to_string(folder.join("work").join(file))?.lines() {
            let mut place: Value = serde_json::from_str(line)?;
            if file == AREAS_FILE {
                // The web app's own place list knows a city by its label on the map.
                place["kind"] = json!("city");
                if let Some(area) = place.as_object_mut() {
                    area.remove("polygons");
                }
            }
            places.push(place);
        }
    }
    fs::remove_dir_all(&folder)?;
    println!("{}", json!({ "searches": searches, "places": places }));
    Ok(())
}
