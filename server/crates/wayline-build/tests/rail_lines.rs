//! The `rail-lines` stage: light rail, subway and tram routes from the extract.

mod support;

use std::fs;

use support::{node, relation, way};
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{OLD_RAIL_LINES_FILE, RAIL_LINES_FILE, RailLines},
};

#[test]
fn the_stage_draws_each_route_from_its_track() {
    let folder = std::env::temp_dir().join(format!("wayline-rail-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("rail.osm.pbf");
    support::write(
        &extract,
        &[
            node(1, 2.3500, 48.8500, &[]),
            node(2, 2.3600, 48.8500, &[]),
            node(3, 2.3700, 48.8510, &[]),
            node(4, 2.3601, 48.8501, &[("railway", "platform")]),
            node(5, 2.3602, 48.8502, &[]),
            way(10, &[1, 2], &[("railway", "light_rail")]),
            way(11, &[2, 3], &[("railway", "light_rail")]),
            way(12, &[4, 5], &[("railway", "platform")]),
            relation(
                20,
                &[(10, ""), (11, "forward"), (12, "platform")],
                &[
                    ("type", "route"),
                    ("route", "light_rail"),
                    ("ref", "T3"),
                    ("name", "Tram 3"),
                    ("colour", "#ffcd00"),
                ],
            ),
            // A bus route is not drawn.
            relation(21, &[(10, "")], &[("type", "route"), ("route", "bus")]),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    RailLines.run(&context).expect("the stage runs");
    let text = fs::read_to_string(context.work_file(RAIL_LINES_FILE)).expect("the file");
    assert!(RAIL_LINES_FILE.ends_with("/rail-lines.geojson"));
    // Older web apps ask for the old name, so the same lines are there too.
    assert_eq!(
        fs::read_to_string(context.work_file(OLD_RAIL_LINES_FILE)).expect("the old name"),
        text
    );
    let collection: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
    let features = collection["features"].as_array().expect("features");
    assert_eq!(features.len(), 1, "{text}");
    let route = &features[0];
    assert_eq!(
        route["properties"],
        serde_json::json!({"route": "light_rail", "route_short_name": "T3", "route_long_name": "Tram 3", "colour": "#ffcd00"})
    );
    assert_eq!(
        route["geometry"]["coordinates"],
        serde_json::json!([
            [[2.35, 48.85], [2.36, 48.85]],
            [[2.36, 48.85], [2.37, 48.851]]
        ])
    );
    let _ = fs::remove_dir_all(&folder);
}
