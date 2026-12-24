//! The made-up town the web app's browser checks run against: `tests/visual/fixtures/demo.osm.pbf`.
//!
//! The town and its places don't exist. They sit in the open sea south of the Gulf of Guinea, so
//! no real map data is near them. Run with `WAYLINE_WRITE_DEMO=1` to write the file again after
//! changing the places here.

mod support;

use std::path::PathBuf;

use support::{node, way};

fn fixture() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../tests/visual/fixtures/demo.osm.pbf")
}

#[test]
fn the_demo_town_matches_its_file() {
    let streets = [
        (101, -0.0040, 0.0000),
        (102, 0.0000, 0.0000),
        (103, 0.0040, 0.0000),
        (104, 0.0000, -0.0040),
        (105, 0.0000, 0.0040),
    ];
    let mut objects: Vec<support::Object> = streets
        .iter()
        .map(|(id, lon, lat)| node(*id, *lon, *lat, &[]))
        .collect();
    objects.extend([
        node(
            1,
            0.0002,
            0.0003,
            &[("name", "Fernhollow"), ("place", "town")],
        ),
        node(
            2,
            0.0010,
            0.0006,
            &[
                ("name", "Harbour Light Cafe"),
                ("amenity", "cafe"),
                ("opening_hours", "Mo-Su 07:00-18:00"),
                ("addr:street", "Quay Road"),
                ("addr:housenumber", "4"),
                ("wikimedia_commons", "File:Wayline demo cafe.jpg"),
            ],
        ),
        node(
            3,
            -0.0012,
            0.0008,
            &[
                ("name", "Tidewater Noodle House"),
                ("amenity", "restaurant"),
                ("cuisine", "noodle"),
            ],
        ),
        node(
            4,
            0.0006,
            -0.0011,
            &[("name", "Lantern Books"), ("shop", "books")],
        ),
        node(
            5,
            -0.0007,
            -0.0005,
            &[("name", "Fernhollow Bakery"), ("shop", "bakery")],
        ),
        node(
            6,
            0.0018,
            -0.0002,
            &[("name", "Quay Road Pharmacy"), ("amenity", "pharmacy")],
        ),
        node(
            7,
            -0.0021,
            0.0015,
            &[("name", "Gull Point Park"), ("leisure", "park")],
        ),
        node(
            8,
            0.0003,
            0.0021,
            &[("name", "Fernhollow Library"), ("amenity", "library")],
        ),
        node(
            9,
            -0.0004,
            -0.0019,
            &[("name", "Harbour Market"), ("shop", "supermarket")],
        ),
        node(
            10,
            0.0025,
            0.0012,
            &[("name", "Lighthouse Museum"), ("tourism", "museum")],
        ),
        way(
            201,
            &[101, 102, 103],
            &[("name", "Quay Road"), ("highway", "residential")],
        ),
        way(
            202,
            &[104, 102, 105],
            &[("name", "Lantern Street"), ("highway", "residential")],
        ),
    ]);
    // A highway far longer than the town, north of it, for the zoomed-out map.
    objects.extend([
        node(301, -3.0, 0.3, &[]),
        node(302, 3.0, 0.3, &[]),
        way(303, &[301, 302], &[("highway", "trunk")]),
    ]);
    // A crowded district well away from the town: 2,500 shops in one 0.05° square, more than the
    // server lists in a single answer.
    let stalls: Vec<(i64, String)> = (0..2500)
        .map(|i| (10_000 + i, format!("Stall {}", i + 1)))
        .collect();
    objects.extend(stalls.iter().map(|(id, name)| {
        let i = id - 10_000;
        let at = |step: i64| 0.1006 + step as f64 * 0.000995;
        node(
            *id,
            at(i % 50),
            at(i / 50),
            &[("name", name), ("shop", "supermarket")],
        )
    }));
    // Nodes come before ways in an OpenStreetMap file.
    objects.sort_by_key(|object| matches!(object, support::Object::Way { .. }));
    let written = std::env::temp_dir().join(format!("wayline-demo-{}.osm.pbf", std::process::id()));
    support::write(&written, &objects);
    let fresh = std::fs::read(&written).expect("the written file");
    let _ = std::fs::remove_file(&written);
    // The Nix package builds the server folder on its own, without the web app's tests beside it; the Server check
    // runs this with the whole repository.
    if !fixture().exists() && std::env::var_os("WAYLINE_WRITE_DEMO").is_none() {
        return;
    }
    if std::env::var_os("WAYLINE_WRITE_DEMO").is_some() {
        std::fs::write(fixture(), &fresh).expect("the demo file");
    }
    let kept = std::fs::read(fixture()).expect("tests/visual/fixtures/demo.osm.pbf");
    assert!(
        kept == fresh,
        "the demo town changed: run with WAYLINE_WRITE_DEMO=1 and commit the file"
    );
}
