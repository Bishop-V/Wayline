//! The `indoor` stage: rooms, areas and corridors with their floors.

mod support;

use std::fs;

use support::{node, way};
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{INDOOR_FILE, Indoor, indoor::indoor_levels},
};

#[test]
fn floors_are_read_as_the_script_reads_them() {
    assert_eq!(indoor_levels("0;2"), [0.0, 2.0]);
    assert_eq!(indoor_levels("-1-1"), [-1.0, 0.0, 1.0]);
    assert_eq!(indoor_levels("3 - 1"), [1.0, 2.0, 3.0]);
    assert_eq!(indoor_levels("0.5-2"), [0.5, 1.5, 2.0]);
    assert!(indoor_levels("roof").is_empty());
    assert!(indoor_levels("0-500").is_empty());
    assert!(indoor_levels("1.").is_empty());
}

#[test]
fn the_stage_writes_rooms_with_their_floors() {
    let folder = std::env::temp_dir().join(format!("wayline-indoor-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("indoor.osm.pbf");
    support::write(
        &extract,
        &[
            node(1, -114.1300, 51.0780, &[]),
            node(2, -114.1290, 51.0780, &[]),
            node(3, -114.1290, 51.0786, &[]),
            node(4, -114.1300, 51.0786, &[]),
            node(5, -114.1280, 51.0780, &[]),
            node(6, -114.1280, 51.0786, &[]),
            way(
                10,
                &[1, 2, 3, 4, 1],
                &[
                    ("indoor", "room"),
                    ("level", "1"),
                    ("repeat_on", "2;1"),
                    ("ref", "A101"),
                ],
            ),
            way(
                11,
                &[2, 5, 6, 3, 2],
                &[("indoor", "corridor"), ("level", "0")],
            ),
            way(12, &[1, 2, 5], &[("indoor", "room"), ("level", "0")]),
            way(13, &[2, 5, 6, 3, 2], &[("indoor", "room")]),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    Indoor.run(&context).expect("the stage runs");
    let text = fs::read_to_string(context.work_file(INDOOR_FILE)).expect("the file");
    let collection: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
    let features = collection["features"].as_array().expect("features");
    assert_eq!(features.len(), 2, "{text}");
    let room = &features[0];
    assert_eq!(room["properties"]["osm"], "way/10");
    assert_eq!(room["properties"]["levels"], serde_json::json!([1, 2]));
    assert_eq!(room["properties"]["name"], "A101");
    assert!(room["properties"]["label"].is_array());
    assert_eq!(
        room["bbox"],
        serde_json::json!([-114.13, 51.078, -114.129, 51.0786])
    );
    assert_eq!(
        room["geometry"]["coordinates"][0][0],
        serde_json::json!([-114.13, 51.078])
    );
    let corridor = &features[1];
    assert_eq!(corridor["properties"]["kind"], "corridor");
    assert!(corridor["properties"].get("name").is_none());
    assert!(text.ends_with("]}\n"));
    let _ = fs::remove_dir_all(&folder);
}
