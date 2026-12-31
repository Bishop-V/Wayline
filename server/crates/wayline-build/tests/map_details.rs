//! The `map-details` stage: traffic lights, parking lots and aisles, and restrooms, in the grid
//! cells it writes from an extract.

mod support;

use std::fs;

use support::{node, relation, way};
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{
        MAP_DETAILS_FOLDER, MapDetails,
        map_details::{cell_of, signal_junctions},
    },
};

#[test]
fn nearby_signals_are_one_junction() {
    // Two signals 20 m apart on a divided road, and one 200 m away.
    let junctions = signal_junctions(&[
        [-114.0700, 51.0500],
        [-114.0700, 51.05018],
        [-114.0700, 51.0518],
    ]);
    assert_eq!(junctions, [[-114.07, 51.05009], [-114.07, 51.0518]]);
    assert_eq!(cell_of([-114.07, 51.05]), "-457_204");
}

#[test]
fn the_stage_writes_cells_of_details() {
    let folder = std::env::temp_dir().join(format!("wayline-details-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("details.osm.pbf");
    let square = |first: i64, west: f64, south: f64, size: f64| {
        [
            node(first, west, south, &[]),
            node(first + 1, west + size, south, &[]),
            node(first + 2, west + size, south + size, &[]),
            node(first + 3, west, south + size, &[]),
        ]
    };
    let mut objects = vec![
        node(1, -114.0700, 51.0500, &[("highway", "traffic_signals")]),
        node(2, -114.0700, 51.05018, &[("highway", "traffic_signals")]),
        node(
            3,
            -114.0600,
            51.0500,
            &[
                ("highway", "traffic_signals"),
                ("traffic_signals", "blinker"),
            ],
        ),
        node(
            4,
            -114.0650,
            51.0510,
            &[
                ("amenity", "toilets"),
                ("female", "yes"),
                ("wheelchair", "designated"),
            ],
        ),
        node(
            5,
            -114.0651,
            51.0511,
            &[("amenity", "toilets"), ("access", "private")],
        ),
    ];
    objects.extend([
        node(
            6,
            -114.0660,
            51.0520,
            &[
                ("railway", "subway_entrance"),
                ("ref", "B4"),
                ("name", "North"),
            ],
        ),
        node(
            7,
            -114.0661,
            51.0521,
            &[
                ("railway", "train_station_entrance"),
                ("name", "East \"Gate\""),
            ],
        ),
        node(8, -114.0662, 51.0522, &[("railway", "subway_entrance")]),
    ]);
    objects.extend(square(10, -114.0800, 51.0400, 0.001));
    objects.extend(square(20, -114.0810, 51.0410, 0.001));
    objects.extend(square(30, -114.0900, 51.0300, 0.004));
    objects.extend(square(40, -114.0890, 51.0310, 0.001));
    objects.extend(square(50, -114.0500, 51.0450, 0.0002));
    objects.extend([
        node(60, -114.0790, 51.0401, &[]),
        node(61, -114.0795, 51.0405, &[]),
        // A surface lot, a garage, and an aisle through the lot.
        way(70, &[10, 11, 12, 13, 10], &[("amenity", "parking")]),
        way(
            71,
            &[20, 21, 22, 23, 20],
            &[("amenity", "parking"), ("parking", "multi-storey")],
        ),
        way(
            72,
            &[60, 61],
            &[("highway", "service"), ("service", "parking_aisle")],
        ),
        // A lot drawn as a multipolygon in two halves, with an island cut out of it.
        way(73, &[30, 31, 32], &[]),
        way(74, &[32, 33, 30], &[]),
        way(75, &[40, 41, 42, 43, 40], &[]),
        // A restroom building.
        way(
            76,
            &[50, 51, 52, 53, 50],
            &[("amenity", "toilets"), ("building", "yes")],
        ),
        // Parking beside a street is drawn with the street, unless it is on another level.
        way(
            77,
            &[10, 11, 12, 13, 10],
            &[("amenity", "parking"), ("parking", "lane")],
        ),
        way(
            78,
            &[10, 11, 12, 13, 10],
            &[
                ("amenity", "parking"),
                ("parking", "street_side"),
                ("level", "1"),
            ],
        ),
        relation(
            80,
            &[(73, "outer"), (74, "outer"), (75, "inner")],
            &[
                ("type", "multipolygon"),
                ("amenity", "parking"),
                ("parking", "street_side"),
            ],
        ),
    ]);
    support::write(&extract, &objects);
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    MapDetails.run(&context).expect("the stage runs");

    let cells_folder = context.work_file(MAP_DETAILS_FOLDER);
    let manifest: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(cells_folder.join("cells.json")).expect("cells.json"),
    )
    .expect("JSON");
    assert_eq!(manifest["size"], 0.25);
    assert_eq!(manifest["cells"], serde_json::json!(["-457_204"]));
    let text = fs::read_to_string(cells_folder.join("-457_204.json")).expect("the cell");
    let cell: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
    let features = cell["features"].as_array().expect("features");
    let of = |detail: &str| {
        features
            .iter()
            .filter(|feature| feature["properties"]["detail"] == detail)
            .map(|feature| feature["geometry"].clone())
            .collect::<Vec<_>>()
    };
    let exits: Vec<_> = features
        .iter()
        .filter(|feature| feature["properties"]["detail"] == "station_exit")
        .map(|feature| feature["properties"].clone())
        .collect();
    assert_eq!(
        exits,
        [
            serde_json::json!({"detail": "station_exit", "ref": "B4"}),
            serde_json::json!({"detail": "station_exit", "name": "East \"Gate\""}),
        ]
    );
    let parking = of("parking");
    assert_eq!(parking.len(), 3, "{parking:?}");
    assert_eq!(parking[0]["type"], "Polygon");
    assert_eq!(
        parking[0]["coordinates"][0][0],
        serde_json::json!([-114.08, 51.04])
    );
    assert_eq!(parking[2]["type"], "Polygon");
    assert_eq!(
        parking[2]["coordinates"].as_array().expect("rings").len(),
        2,
        "the island is a hole"
    );
    assert_eq!(of("parking_aisle").len(), 1);
    assert_eq!(
        of("traffic_signals"),
        [serde_json::json!({"type": "Point", "coordinates": [-114.07, 51.05009]})]
    );
    assert!(
        text.contains(r#""detail":"toilets","female":true,"wheelchair":true}"#),
        "{text}"
    );
    let toilets = of("toilets");
    assert_eq!(toilets.len(), 2, "{toilets:?}");
    assert_eq!(
        toilets[0]["coordinates"],
        serde_json::json!([-114.065, 51.051])
    );
    assert_eq!(
        toilets[1]["coordinates"],
        serde_json::json!([-114.0499, 51.0451])
    );
    assert!(text.ends_with("}\n"));

    let _ = fs::remove_dir_all(&folder);
}
