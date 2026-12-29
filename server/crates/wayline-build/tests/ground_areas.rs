//! The `street-markings` stage's outlines of parking spots and paved squares.

mod support;

use std::fs;

use support::{node, way};
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{STREET_MARKINGS_FOLDER, StreetMarkings},
};

#[test]
fn parking_spots_and_squares_are_outlined_with_what_is_painted_on_them() {
    let folder = std::env::temp_dir().join(format!("wayline-spots-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("spots.osm.pbf");
    // Two rows of two spots back to back, 2.5 m wide and 5 m long, with a node of a neighbour on
    // a side. Node 10 * row + column.
    let (lon, lat) = (0.000_035_7, 0.000_045);
    let mut objects: Vec<_> = (0..3_i32)
        .flat_map(|row| (0..3_i32).map(move |column| (row, column)))
        .map(|(row, column)| {
            node(
                i64::from(10 * row + column + 1),
                -123.12 + f64::from(column) * lon,
                49.28 + f64::from(row) * lat,
                &[],
            )
        })
        .collect();
    objects.push(node(50, -123.12, 49.28 + lat / 2.0, &[]));
    let spot = [("amenity", "parking_space")];
    objects.extend([
        way(1, &[1, 2, 12, 11, 50, 1], &spot),
        way(
            2,
            &[2, 3, 13, 12, 2],
            &[("amenity", "parking_space"), ("parking_space", "disabled")],
        ),
        way(3, &[11, 12, 22, 21, 11], &spot),
        way(4, &[12, 13, 23, 22, 12], &spot),
        // Not on the street: in a garage, and not closed.
        way(
            5,
            &[1, 2, 12, 11, 1],
            &[("amenity", "parking_space"), ("level", "-1")],
        ),
        way(6, &[1, 2, 12, 11], &spot),
        way(
            7,
            &[1, 3, 23, 21, 1],
            &[
                ("highway", "pedestrian"),
                ("area", "yes"),
                ("surface", "paving_stones"),
            ],
        ),
        // One that doesn't say what it is made of has nothing to add to the basemap.
        way(
            8,
            &[1, 3, 23, 21, 1],
            &[("highway", "pedestrian"), ("area", "yes")],
        ),
    ]);
    support::write(&extract, &objects);
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let cell = context
        .work_file(STREET_MARKINGS_FOLDER)
        .join("-2463_985.json");
    let cell: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(cell).expect("a cell")).expect("GeoJSON");
    let of = |kind: &str| -> Vec<&serde_json::Value> {
        cell["features"]
            .as_array()
            .expect("features")
            .iter()
            .filter(|feature| feature["properties"]["marking"] == kind)
            .collect()
    };
    assert_eq!(of("plaza").len(), 1);
    assert_eq!(of("plaza")[0]["properties"]["surface"], "stone");
    assert_eq!(of("spot").len(), 4);
    // Three lines along the cars in each row, and one between the rows for each pair of spots.
    let lines: usize = of("spot_lines")
        .iter()
        .map(|feature| {
            feature["geometry"]["coordinates"]
                .as_array()
                .map_or(0, Vec::len)
        })
        .sum();
    assert_eq!(lines, 8);
    let signs = of("spot_accessible");
    assert_eq!(signs.len(), 1);
    assert_eq!(signs[0]["properties"]["turn"], 0);
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn entrances_to_parking_garages_say_which_way_the_lane_goes() {
    let folder = std::env::temp_dir().join(format!("wayline-garages-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("garages.osm.pbf");
    let entrance = |parking| [("amenity", "parking_entrance"), ("parking", parking)];
    let objects = [
        node(1, -123.12, 49.28, &[]),
        node(2, -123.12, 49.2802, &entrance("underground")),
        node(3, -123.12, 49.2804, &[]),
        node(4, -123.119, 49.28, &entrance("multi-storey")),
        // A lot on the street's level has nothing to go under.
        node(5, -123.118, 49.28, &entrance("surface")),
        way(1, &[1, 2, 3], &[("highway", "service")]),
        way(2, &[2, 4], &[("highway", "footway")]),
    ];
    support::write(&extract, &objects);
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let cell = context
        .work_file(STREET_MARKINGS_FOLDER)
        .join("-2463_985.json");
    let cell: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(cell).expect("a cell")).expect("GeoJSON");
    let garages: Vec<&serde_json::Value> = cell["features"]
        .as_array()
        .expect("features")
        .iter()
        .filter(|feature| feature["properties"]["marking"] == "garage")
        .collect();
    assert_eq!(garages.len(), 2);
    assert_eq!(
        garages[0]["properties"]["lane"],
        serde_json::json!([[-123.12, 49.28], [-123.12, 49.2804]])
    );
    assert_eq!(garages[1]["properties"]["lane"], serde_json::json!([]));
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn clipped_corner_parking_spots_draw_only_their_long_sides() {
    let folder = std::env::temp_dir().join(format!("wayline-clipped-spots-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("clipped.osm.pbf");
    // Slanted 5-corner accessible spot next to a normal 4-corner slanted spot sharing side 2-3.
    let objects = [
        node(1, -114.085433, 51.055968, &[]),
        node(2, -114.085403, 51.055932, &[]),
        node(3, -114.085361, 51.055932, &[]),
        node(4, -114.085402, 51.055980, &[]),
        node(5, -114.085433, 51.055980, &[]),
        // Neighbouring 4-corner slanted spot sharing edge 3-4.
        node(6, -114.085362, 51.055980, &[]),
        node(7, -114.085316, 51.055932, &[]),
        // 6-corner spot with two short curved segments on the north end.
        node(10, -114.085200, 51.055900, &[]),
        node(11, -114.085200, 51.055945, &[]),
        node(12, -114.085188, 51.055952, &[]),
        node(13, -114.085175, 51.055952, &[]),
        node(14, -114.085163, 51.055945, &[]),
        node(15, -114.085163, 51.055900, &[]),
        // 3-corner fallback spot (should not panic and keeps all 3 sides).
        node(20, -114.085100, 51.055900, &[]),
        node(21, -114.085060, 51.055900, &[]),
        node(22, -114.085080, 51.055940, &[]),
        way(
            1,
            &[1, 2, 3, 4, 5, 1],
            &[("amenity", "parking_space"), ("parking_space", "disabled")],
        ),
        way(2, &[4, 6, 7, 3, 4], &[("amenity", "parking_space")]),
        way(
            3,
            &[10, 11, 12, 13, 14, 15, 10],
            &[("amenity", "parking_space")],
        ),
        way(4, &[20, 21, 22, 20], &[("amenity", "parking_space")]),
    ];
    support::write(&extract, &objects);
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let cell = context
        .work_file(STREET_MARKINGS_FOLDER)
        .join("-2282_1021.json");
    let cell: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(cell).expect("a cell")).expect("GeoJSON");
    let of = |kind: &str| -> Vec<&serde_json::Value> {
        cell["features"]
            .as_array()
            .expect("features")
            .iter()
            .filter(|feature| feature["properties"]["marking"] == kind)
            .collect()
    };
    assert_eq!(of("spot").len(), 4);
    let lines: Vec<&serde_json::Value> = of("spot_lines")
        .iter()
        .flat_map(|feature| {
            feature["geometry"]["coordinates"]
                .as_array()
                .expect("lines")
                .iter()
        })
        .collect();
    // 5-corner + 4-corner pair: 3 slanted lines (shared edge 3-4 drawn once).
    // 6-corner spot: 2 long vertical sides.
    // 3-corner fallback spot: 3 sides.
    assert_eq!(lines.len(), 8);
    let signs = of("spot_accessible");
    assert_eq!(signs.len(), 1);
    let turn = signs[0]["properties"]["turn"].as_i64().expect("turn");
    assert!(turn.abs() > 15, "expected slanted sign turn, got {turn}");
    let _ = fs::remove_dir_all(&folder);
}
