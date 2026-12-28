//! The `road-alerts` stage: railway crossings, speed bumps and school zones, in the grid cells it
//! writes from an extract.

mod support;

use std::{fs, path::Path};

use support::{node, way};
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{ROAD_ALERTS_FOLDER, RoadAlerts},
};

/// What a cell holds: each kind with its coordinates.
fn cell(folder: &Path, name: &str) -> Vec<(String, serde_json::Value)> {
    let text = fs::read_to_string(folder.join(format!("{name}.json"))).expect("a cell");
    let cell: serde_json::Value = serde_json::from_str(&text).expect("json");
    cell["features"]
        .as_array()
        .expect("features")
        .iter()
        .map(|feature| {
            (
                feature["properties"]["alert"]
                    .as_str()
                    .expect("a kind")
                    .to_owned(),
                feature["geometry"]["coordinates"].clone(),
            )
        })
        .collect()
}

#[test]
fn the_stage_writes_what_a_driver_should_know_ahead() {
    let folder = std::env::temp_dir().join(format!("wayline-road-alerts-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("roads.osm.pbf");
    let crossing = &[("railway", "level_crossing")];
    support::write(
        &extract,
        &[
            // A track in use, one that is gone, and a crossing with no track mapped through it.
            node(1, 10.100_000_4, 50.1, crossing),
            node(2, 10.11, 50.1, crossing),
            node(3, 10.12, 50.1, crossing),
            node(4, 10.13, 50.1, &[("railway", "crossing")]),
            // Bumps, and calming that nobody drives over.
            node(10, 10.14, 50.1, &[("traffic_calming", "hump")]),
            node(
                11,
                10.15,
                50.1,
                &[("highway", "crossing"), ("traffic_calming", "table;choker")],
            ),
            node(12, 10.16, 50.1, &[("traffic_calming", "island")]),
            // A school zone over the edge between two cells.
            node(20, 10.24, 50.2, &[]),
            node(21, 10.26, 50.2, &[]),
            node(22, 10.1, 50.11, &[]),
            node(23, 10.11, 50.11, &[]),
            way(30, &[1, 22], &[("railway", "rail")]),
            way(31, &[2, 23], &[("railway", "abandoned")]),
            way(
                32,
                &[20, 21],
                &[
                    ("highway", "residential"),
                    ("hazard", "children;school_zone"),
                ],
            ),
            // Not a road.
            way(33, &[22, 23], &[("hazard", "school_zone")]),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    RoadAlerts.run(&context).expect("the stage runs");

    let cells = context.work_file(ROAD_ALERTS_FOLDER);
    let manifest = fs::read_to_string(cells.join("cells.json")).expect("cells.json");
    assert_eq!(
        manifest.trim(),
        r#"{"size":0.25,"cells":["40_200","41_200"]}"#
    );
    let zone = (
        "school_zone".to_owned(),
        serde_json::json!([[10.24, 50.2], [10.26, 50.2]]),
    );
    let point = |kind: &str, lon: f64| (kind.to_owned(), serde_json::json!([lon, 50.1]));
    assert_eq!(
        cell(&cells, "40_200"),
        [
            point("rail_crossing", 10.1),
            point("rail_crossing", 10.12),
            point("speed_bump", 10.14),
            point("speed_bump", 10.15),
            zone.clone(),
        ]
    );
    assert_eq!(cell(&cells, "41_200"), [zone]);
    let _ = fs::remove_dir_all(&folder);
}
