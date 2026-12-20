//! The `street-markings` stage: lane layouts, which side people drive on, and the grid cells it
//! writes from an extract.

mod support;

use std::{collections::BTreeMap, fs};

use support::{node, way};
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{
        STREET_MARKINGS_FOLDER, StreetMarkings,
        street_markings::{Road, draws_lane_lines, drives_left, lane_arrow, lane_layout},
    },
};

fn tags(list: &[(&str, &str)]) -> BTreeMap<String, String> {
    list.iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect()
}

#[test]
fn lane_layouts_follow_the_tags() {
    let two_way = lane_layout(&tags(&[("highway", "primary"), ("lanes", "4")])).expect("a layout");
    assert_eq!(
        (two_way.forward, two_way.backward, two_way.road),
        (2, 2, Road::Major)
    );
    assert!(draws_lane_lines(&two_way));
    let one_way = lane_layout(&tags(&[
        ("highway", "secondary"),
        ("oneway", "-1"),
        ("turn:lanes", "left|through"),
    ]))
    .expect("a layout");
    assert_eq!(
        (one_way.lanes, one_way.forward, one_way.backward),
        (2, 0, 2)
    );
    // Lanes are read the way JavaScript's parseInt reads them.
    let odd =
        lane_layout(&tags(&[("highway", "residential"), ("lanes", " 3;4")])).expect("a layout");
    assert_eq!(odd.lanes, 3);
    for refused in [
        &[("highway", "service"), ("lanes", "2")][..],
        &[
            ("highway", "primary"),
            ("lanes", "2"),
            ("junction", "roundabout"),
        ],
        &[("highway", "primary"), ("lanes", "17")],
        &[("highway", "primary")],
    ] {
        assert!(lane_layout(&tags(refused)).is_none(), "{refused:?}");
    }
    assert!(!draws_lane_lines(
        &lane_layout(&tags(&[("highway", "residential"), ("lanes", "2")])).expect("a layout")
    ));
    assert_eq!(lane_arrow("slight_left;through"), ["left", "through"]);
    assert!(lane_arrow("none").is_empty());
}

#[test]
fn knows_which_side_people_drive_on() {
    for (place, left) in [
        ([139.69, 35.68], true),
        ([-0.12, 51.5], true),
        ([151.2, -33.87], true),
        ([36.82, -1.29], true),
        ([-114.07, 51.05], false),
        ([2.35, 48.86], false),
        ([-46.63, -23.55], false),
        ([0.0, 0.0], false),
    ] {
        assert_eq!(drives_left(place), left, "{place:?}");
    }
}

#[test]
fn the_stage_writes_cells_of_markings() {
    let folder = std::env::temp_dir().join(format!("wayline-markings-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("streets.osm.pbf");
    // A four-lane road 400 m long in Nairobi, with a cross street at each end, a crosswalk point
    // in the middle, and turn lanes into its east end.
    support::write(
        &extract,
        &[
            node(1, 36.8200, -1.2900, &[]),
            node(2, 36.8218, -1.2900, &[("highway", "crossing")]),
            node(3, 36.8236, -1.2900, &[]),
            node(4, 36.8200, -1.2910, &[]),
            node(5, 36.8200, -1.2890, &[]),
            node(6, 36.8236, -1.2910, &[]),
            node(7, 36.8236, -1.2890, &[]),
            way(
                10,
                &[1, 2, 3],
                &[
                    ("highway", "primary"),
                    ("lanes", "4"),
                    ("turn:lanes:forward", "left|through"),
                ],
            ),
            way(11, &[4, 1, 5], &[("highway", "residential")]),
            way(12, &[6, 3, 7], &[("highway", "residential")]),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let cells_folder = context.work_file(STREET_MARKINGS_FOLDER);
    let manifest: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(cells_folder.join("cells.json")).expect("cells.json"),
    )
    .expect("JSON");
    assert_eq!(manifest["size"], 0.05);
    let cells = manifest["cells"].as_array().expect("cells");
    assert!(!cells.is_empty());
    let mut kinds = Vec::new();
    for cell in cells {
        let text = fs::read_to_string(
            cells_folder.join(format!("{}.json", cell.as_str().expect("a name"))),
        )
        .expect("a cell");
        let collection: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
        for feature in collection["features"].as_array().expect("features") {
            kinds.push(
                feature["properties"]["marking"]
                    .as_str()
                    .expect("a kind")
                    .to_owned(),
            );
        }
    }
    assert!(kinds.contains(&"lanes".to_owned()), "{kinds:?}");
    assert!(kinds.contains(&"crossing".to_owned()), "{kinds:?}");
    assert_eq!(
        kinds.iter().filter(|kind| *kind == "arrow").count(),
        2,
        "{kinds:?}"
    );
    assert!(!context.work_file("street-markings.buckets").exists());
    let _ = fs::remove_dir_all(&folder);
}
