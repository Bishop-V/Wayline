//! The `place-reviews` stage: Mangrove reviews of the extract's places, for ratings in lists.

mod support;

use std::{
    fs,
    io::{BufRead as _, BufReader, Write as _},
    net::TcpListener,
    thread,
};

use support::node;
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{PLACE_REVIEWS_FILE, PlaceReviews, Places},
};

/// Answers every request on a local port with `body`, and remembers the paths asked for.
fn review_server(body: String) -> (String, std::sync::mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
    let address = listener.local_addr().expect("an address");
    let (sender, paths) = std::sync::mpsc::channel();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut line = String::new();
            let mut reader = BufReader::new(stream.try_clone().expect("a stream"));
            if reader.read_line(&mut line).is_err() {
                continue;
            }
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).unwrap_or(0) <= 2 {
                    break;
                }
            }
            let _ = sender.send(line.split(' ').nth(1).unwrap_or_default().to_owned());
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
        }
    });
    (format!("http://{address}/reviews"), paths)
}

fn review(
    signature: &str,
    sub: &str,
    metadata: serde_json::Value,
    rating: u64,
    iat: i64,
) -> serde_json::Value {
    serde_json::json!({
        "signature": signature,
        "payload": { "sub": sub, "rating": rating, "iat": iat, "metadata": metadata },
    })
}

#[test]
fn reviews_are_matched_to_places_by_id_or_by_name_nearby() {
    let folder = std::env::temp_dir().join(format!("wayline-reviews-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("places.osm.pbf");
    support::write(
        &extract,
        &[
            node(1, 10.0, 50.0, &[("amenity", "cafe"), ("name", "Café Uno")]),
            node(2, 10.01, 50.01, &[("amenity", "cafe"), ("name", "Dos")]),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    fs::create_dir_all(&context.work).expect("a work folder");
    Places.run(&context).expect("places");

    let answer = serde_json::json!({ "reviews": [
        review("by-id", "geo:50,10?q=Anything", serde_json::json!({ "osm_id": "node/1/3" }), 80, 1_700_000_000),
        review("by-name", "geo:50.0001,10.0001?q=Cafe%20Uno", serde_json::json!({}), 60, 1_710_000_000),
        review("too-far", "geo:50.001,10.0?q=Cafe%20Uno", serde_json::json!({}), 20, 1_710_000_000),
        review("generated", "geo:50,10?q=Cafe%20Uno", serde_json::json!({ "osm_id": "node/1", "is_generated": true }), 20, 1_710_000_000),
        review("by-id", "geo:50,10", serde_json::json!({ "osm_id": "node/1" }), 80, 1_700_000_000),
        review("unknown", "geo:50.01,10.01", serde_json::json!({ "osm_id": "node/99" }), 40, 1_710_000_000),
    ] });
    let (url, paths) = review_server(answer.to_string());
    let stage = PlaceReviews {
        url: Box::leak(url.into_boxed_str()),
    };
    stage.run(&context).expect("the stage runs");

    let asked = paths.recv().expect("a request");
    assert!(
        asked.starts_with("/reviews?bbox=10,50,10.01,50.01&limit=500&offset=0"),
        "{asked}"
    );
    let text = fs::read_to_string(context.work_file(PLACE_REVIEWS_FILE)).expect("the file");
    let index: serde_json::Value = serde_json::from_str(&text).expect("JSON");
    let reviews = index["node/1"].as_array().expect("reviews of node 1");
    let signatures: Vec<&str> = reviews
        .iter()
        .filter_map(|r| r["signature"].as_str())
        .collect();
    assert_eq!(signatures, ["by-name", "by-id"], "{text}");
    assert_eq!(reviews[0]["rating"], 60);
    assert_eq!(reviews[0]["license"], "CC-BY-4.0");
    assert_eq!(reviews[1]["issued"], 1_700_000_000);
    assert_eq!(index.as_object().expect("an object").len(), 1, "{text}");
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn a_failed_download_keeps_the_earlier_reviews() {
    let folder = std::env::temp_dir().join(format!("wayline-reviews-down-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("places.osm.pbf");
    support::write(
        &extract,
        &[node(1, 10.0, 50.0, &[("amenity", "cafe"), ("name", "Uno")])],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    fs::create_dir_all(&context.work).expect("a work folder");
    Places.run(&context).expect("places");
    let closed = TcpListener::bind("127.0.0.1:0").expect("a port");
    let url = format!(
        "http://{}/reviews",
        closed.local_addr().expect("an address")
    );
    drop(closed);
    let stage = PlaceReviews {
        url: Box::leak(url.into_boxed_str()),
    };
    stage.run(&context).expect("the stage still runs");
    let output = context.work_file(PLACE_REVIEWS_FILE);
    assert_eq!(fs::read_to_string(&output).expect("the file"), "{}\n");
    fs::write(&output, "{\"node/1\":[]}\n").expect("earlier reviews");
    stage.run(&context).expect("the stage still runs");
    assert_eq!(
        fs::read_to_string(&output).expect("the file"),
        "{\"node/1\":[]}\n"
    );
    let _ = fs::remove_dir_all(&folder);
}
