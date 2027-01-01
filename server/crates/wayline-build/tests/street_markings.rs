//! The `street-markings` stage: lane layouts, which side people drive on, and the grid cells it
//! writes from an extract.

mod support;

use std::{collections::BTreeMap, fs};

use support::{node, way};
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{
        STREET_MARKINGS_FOLDER, StreetMarkings,
        street_markings::{
            Road,
            crossings::{
                bike_lane_sides, crossing_style, crosswalk_line, road_width, sidewalk_sides,
                surface_look,
            },
            draws_lane_lines, drives_left, lane_arrow, lane_layout,
            tracks::track,
        },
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
            way(
                11,
                &[4, 1, 5],
                &[("highway", "residential"), ("oneway", "yes")],
            ),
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
    // Only the junction on the one-way street is marked, to keep the map's arrows out of it.
    assert_eq!(
        kinds.iter().filter(|kind| *kind == "junction").count(),
        1,
        "{kinds:?}"
    );
    assert!(!context.work_file("street-markings.buckets").exists());
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn turn_arrows_keep_out_of_a_bike_path_mapped_inside_the_road() {
    // Beside the road, and coming in on it at a slant, each about 4.4 m south of the middle at
    // the arrows.
    for (name, path) in [
        ("beside", [51.049_960_4, 51.049_960_4]),
        ("slanting", [51.049_704, 51.049_972]),
    ] {
        check_arrows_keep_out(name, path);
    }
}

/// `path` is the latitude of a bike path's west and east ends.
fn check_arrows_keep_out(name: &str, [west, east]: [f64; 2]) {
    let folder = std::env::temp_dir().join(format!("wayline-arrows-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("streets.osm.pbf");
    // A one-way street east into a cross street, with a bike path of its own, which is inside the
    // road as the map draws it.
    support::write(
        &extract,
        &[
            node(1, -114.0700, 51.0500, &[]),
            node(2, -114.0680, 51.0500, &[]),
            node(3, -114.0680, 51.0490, &[]),
            node(4, -114.0680, 51.0510, &[]),
            node(5, -114.0700, west, &[]),
            node(6, -114.0680, east, &[]),
            way(
                10,
                &[1, 2],
                &[
                    ("highway", "primary"),
                    ("oneway", "yes"),
                    ("turn:lanes", "left|right"),
                ],
            ),
            way(11, &[3, 2, 4], &[("highway", "residential")]),
            way(12, &[5, 6], &[("highway", "cycleway")]),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let cells_folder = context.work_file(STREET_MARKINGS_FOLDER);
    let mut nearest = f64::MAX;
    let mut arrows = 0;
    for entry in fs::read_dir(&cells_folder).expect("the cells") {
        let text = fs::read_to_string(entry.expect("a cell").path()).expect("a cell");
        let collection: serde_json::Value = serde_json::from_str(&text).expect("JSON");
        for feature in collection["features"].as_array().into_iter().flatten() {
            if feature["properties"]["marking"] != "arrow" {
                continue;
            }
            arrows += 1;
            let polygons = feature["geometry"]["coordinates"]
                .as_array()
                .expect("polygons");
            let points = polygons
                .iter()
                .flat_map(|polygon| polygon.as_array().expect("rings"))
                .flat_map(|ring| ring.as_array().expect("points"));
            for point in points {
                // How far north of the path's middle, at this point along it.
                let east_of = (point[0].as_f64().expect("a longitude") + 114.0700) / 0.002;
                let path = west + (east - west) * east_of;
                let above = point[1].as_f64().expect("a latitude") - path;
                nearest = nearest.min(above * 111_200.0);
            }
        }
    }
    assert!(arrows > 0);
    // Nothing of either arrow is nearer the path's middle than a metre.
    assert!(nearest > 1.0, "{name}: {nearest}");
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn crossing_tags_say_what_is_painted() {
    for (given, expected) in [
        (&[("crossing:markings", "zebra")][..], "zebra"),
        (&[("crossing:markings", "lines")], "lines"),
        (&[("crossing:markings", "ladder:skewed")], "ladder"),
        (&[("crossing:markings", "dashes")], "dashes"),
        (&[("crossing:markings", "dots")], "dots"),
        (&[("crossing:markings", "surface")], "surface"),
        (&[("crossing:markings", "pictograms")], "marked"),
        (&[("crossing:markings", "yes")], "marked"),
        (&[("crossing:markings", "yes;zebra")], "zebra"),
        (
            &[("crossing:markings", "no"), ("crossing_ref", "zebra")],
            "none",
        ),
        (
            &[("crossing:markings", "yes"), ("crossing_ref", "zebra")],
            "zebra",
        ),
        (&[("crossing_ref", "zebra")], "zebra"),
        (&[("crossing", "zebra")], "zebra"),
        (&[("crossing", "marked")], "marked"),
        (&[("crossing", "uncontrolled")], "marked"),
        (&[("crossing", "unmarked")], "none"),
        (&[("crossing", "traffic_signals")], "unknown"),
        (&[], "unknown"),
    ] {
        let tags = tags(given);
        let style = crossing_style(|key| tags.get(key).map(String::as_str));
        assert_eq!(style.name, expected, "{given:?}");
    }
}

#[test]
fn sidewalk_tags_say_which_sides_only_the_road_notes() {
    for (given, expected) in [
        (&[("sidewalk", "both")][..], [true, true]),
        (&[("sidewalk", "left")], [true, false]),
        (&[("sidewalk", "right")], [false, true]),
        (&[("sidewalk:left", "yes")], [true, false]),
        (&[("sidewalk:right", "yes")], [false, true]),
        (&[("sidewalk:both", "yes")], [true, true]),
        (
            &[("sidewalk", "both"), ("sidewalk:left", "separate")],
            [false, true],
        ),
        (&[("sidewalk", "yes")], [false, false]),
        (&[("sidewalk", "no")], [false, false]),
        (&[("sidewalk", "none")], [false, false]),
        (&[("sidewalk", "separate")], [false, false]),
        (&[("sidewalk:both", "separate")], [false, false]),
    ] {
        assert_eq!(sidewalk_sides(&tags(given)), expected, "{given:?}");
    }
}

/// How far a line in longitude and latitude runs, in metres.
fn metres(line: &[serde_json::Value]) -> f64 {
    let number = |at: &serde_json::Value| at.as_f64().expect("a number");
    let point = |at: &serde_json::Value| (number(&at[0]), number(&at[1]));
    line.windows(2)
        .map(|pair| {
            let ((x0, y0), (x1, y1)) = (point(&pair[0]), point(&pair[1]));
            ((x1 - x0) * y0.to_radians().cos() * 111_195.0).hypot((y1 - y0) * 111_195.0)
        })
        .sum()
}

#[test]
fn crosswalks_run_curb_to_curb_once_and_sidewalks_follow_their_side() {
    let folder = std::env::temp_dir().join(format!("wayline-crosswalks-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("streets.osm.pbf");
    // A street running east in Valparaíso, with no lane tags, split where a footway crosses it.
    // The footway reaches well past both curbs, and its node also says it is a crossing. Farther
    // east, an unmarked crossing point.
    support::write(
        &extract,
        &[
            node(1, -71.6200, -33.0400, &[]),
            node(
                2,
                -71.6190,
                -33.0400,
                &[("highway", "crossing"), ("crossing:markings", "zebra")],
            ),
            node(
                3,
                -71.6180,
                -33.0400,
                &[("highway", "crossing"), ("crossing", "unmarked")],
            ),
            node(4, -71.6170, -33.0400, &[]),
            node(5, -71.6190, -33.0402, &[]),
            node(6, -71.6190, -33.0398, &[]),
            way(
                10,
                &[1, 2],
                &[("highway", "residential"), ("sidewalk", "left")],
            ),
            way(11, &[2, 3, 4], &[("highway", "residential")]),
            way(
                12,
                &[5, 2, 6],
                &[
                    ("highway", "footway"),
                    ("footway", "crossing"),
                    ("crossing", "marked"),
                ],
            ),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let cells = context.work_file(STREET_MARKINGS_FOLDER);
    let mut features: Vec<serde_json::Value> = Vec::new();
    for entry in fs::read_dir(&cells).expect("cells") {
        let path = entry.expect("a file").path();
        if path.ends_with("cells.json") {
            continue;
        }
        let cell: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(path).expect("a cell")).expect("GeoJSON");
        features.extend(cell["features"].as_array().expect("features").clone());
    }
    features.sort_by_key(ToString::to_string);
    features.dedup();
    let of = |marking: &str| -> Vec<&serde_json::Value> {
        features
            .iter()
            .filter(|feature| feature["properties"]["marking"] == marking)
            .collect()
    };
    let width = road_width("residential", -33.04).expect("a width");
    let marked = of("crossing");
    assert_eq!(marked.len(), 1, "{features:?}");
    assert_eq!(marked[0]["properties"]["style"], "zebra");
    let line = marked[0]["geometry"]["coordinates"]
        .as_array()
        .expect("a line");
    assert!(
        (metres(line) - width).abs() < 0.3,
        "{} {width}",
        metres(line)
    );
    let unmarked = of("crossing_unmarked");
    assert_eq!(unmarked.len(), 1, "{features:?}");
    assert_eq!(unmarked[0]["properties"]["style"], "none");
    let sidewalks = of("sidewalk");
    assert_eq!(sidewalks.len(), 1, "{features:?}");
    assert_eq!(sidewalks[0]["properties"]["side"], "left");
    // Left of an eastward street is north of it.
    let latitude = sidewalks[0]["geometry"]["coordinates"][0][1]
        .as_f64()
        .expect("a latitude");
    assert!(latitude > -33.04, "north of the street");
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn a_crosswalk_covers_the_road_however_its_path_is_drawn() {
    let east = [1.0, 0.0];
    let ends = |line: Vec<[f64; 2]>| [line[0], *line.last().expect("an end")];
    let close = |line: Vec<[f64; 2]>, expected: [[f64; 2]; 2]| {
        for (point, wanted) in ends(line).iter().zip(expected) {
            assert!(
                (point[0] - wanted[0]).hypot(point[1] - wanted[1]) < 1e-6,
                "{point:?} {wanted:?}"
            );
        }
    };
    // A point on the road: straight across it.
    close(crosswalk_line(east, 8.0, &[]), [[0.0, 4.0], [0.0, -4.0]]);
    // A path across at 45 degrees runs farther between the same curbs.
    let slant = [
        vec![[0.0, 0.0], [20.0, 20.0]],
        vec![[0.0, 0.0], [-20.0, -20.0]],
    ];
    close(
        crosswalk_line(east, 8.0, &slant),
        [[-4.0, -4.0], [4.0, 4.0]],
    );
    // Mapped on one side only, or stopping short of the curb: it still reaches both.
    let one = [vec![[0.0, 0.0], [0.0, 1.0]]];
    close(crosswalk_line(east, 8.0, &one), [[0.0, -4.0], [0.0, 4.0]]);
}

#[test]
fn paths_say_what_they_are_made_of() {
    for (surface, look) in [
        ("concrete:plates", Some("concrete")),
        ("sett", Some("stone")),
        ("bricks", Some("brick")),
        ("fine_gravel", Some("gravel")),
        ("paved", None),
        ("asphalt;concrete", None),
    ] {
        assert_eq!(surface_look(surface), look, "{surface}");
    }

    let folder = std::env::temp_dir().join(format!("wayline-paths-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("paths.osm.pbf");
    let sidewalk = ("footway", "sidewalk");
    support::write(
        &extract,
        &[
            node(1, 7.4400, 46.9200, &[]),
            node(2, 7.4410, 46.9200, &[]),
            way(10, &[1, 2], &[("highway", "footway"), ("surface", "wood")]),
            way(
                11,
                &[1, 2],
                &[("highway", "footway"), sidewalk, ("surface", "asphalt")],
            ),
            // Nothing new to draw: the usual slabs, a crossing, a bridge, no useful surface.
            way(
                12,
                &[1, 2],
                &[("highway", "footway"), sidewalk, ("surface", "concrete")],
            ),
            way(
                13,
                &[1, 2],
                &[
                    ("highway", "footway"),
                    ("footway", "crossing"),
                    ("surface", "asphalt"),
                ],
            ),
            way(
                14,
                &[1, 2],
                &[
                    ("highway", "footway"),
                    ("bridge", "yes"),
                    ("surface", "wood"),
                ],
            ),
            way(
                15,
                &[1, 2],
                &[("highway", "pedestrian"), ("surface", "paved")],
            ),
            way(
                16,
                &[1, 2],
                &[
                    ("highway", "residential"),
                    ("sidewalk", "both"),
                    ("sidewalk:left:surface", "paving_stones"),
                    ("sidewalk:right:surface", "concrete"),
                ],
            ),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let cell = context
        .work_file(STREET_MARKINGS_FOLDER)
        .join("148_938.json");
    let cell = fs::read_to_string(cell).expect("a cell");
    let cell: serde_json::Value = serde_json::from_str(&cell).expect("GeoJSON");
    let mut found: Vec<String> = cell["features"]
        .as_array()
        .expect("features")
        .iter()
        .filter(|feature| feature["properties"]["marking"] != "crossing")
        .map(|feature| {
            let said = |key: &str| {
                feature["properties"][key]
                    .as_str()
                    .unwrap_or("-")
                    .to_owned()
            };
            format!(
                "{} {} {}",
                said("marking"),
                said(if said("path") == "-" { "side" } else { "path" }),
                said("surface")
            )
        })
        .collect();
    found.sort();
    assert_eq!(
        found,
        [
            "path footpath wood",
            "path sidewalk asphalt",
            "sidewalk left stone",
            "sidewalk right -",
        ]
    );
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn explicit_pedestrian_kerbs_are_extracted() {
    let folder = std::env::temp_dir().join(format!("wayline-kerbs-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("kerbs.osm.pbf");
    support::write(
        &extract,
        &[
            node(
                1,
                -123.1200,
                49.2800,
                &[("barrier", "kerb"), ("kerb", "lowered")],
            ),
            node(
                2,
                -123.1201,
                49.2801,
                &[
                    ("highway", "crossing"),
                    ("kerb", "flush"),
                    ("tactile_paving", "yes"),
                ],
            ),
            // Excluded: raised kerb, untagged crossing, indoor or underground lowered kerb.
            node(
                3,
                -123.1202,
                49.2802,
                &[("barrier", "kerb"), ("kerb", "raised")],
            ),
            node(4, -123.1203, 49.2803, &[("highway", "crossing")]),
            node(
                5,
                -123.1204,
                49.2804,
                &[("barrier", "kerb"), ("kerb", "lowered"), ("indoor", "yes")],
            ),
            node(
                6,
                -123.1205,
                49.2805,
                &[("barrier", "kerb"), ("kerb", "flush"), ("layer", "-1")],
            ),
            node(7, -123.1206, 49.2806, &[("traffic_calming", "cushion")]),
            node(8, -123.1207, 49.2807, &[("traffic_calming", "island")]),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let dir = context.work_file(STREET_MARKINGS_FOLDER);
    let mut kerbs = Vec::new();
    let mut bumps = Vec::new();
    for entry in fs::read_dir(&dir).expect("cell dir") {
        let path = entry.expect("entry").path();
        if path.file_name().and_then(|n| n.to_str()) == Some("cells.json") {
            continue;
        }
        let text = fs::read_to_string(&path).expect("cell text");
        let cell: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
        for feature in cell["features"].as_array().expect("features") {
            if feature["properties"]["marking"] == "bump" {
                bumps.push(feature["properties"]["style"].to_string());
            }
            if feature["properties"]["marking"] == "kerb" {
                kerbs.push(format!(
                    "{}:{}",
                    feature["properties"]["kerb"].as_str().unwrap_or(""),
                    feature["properties"]["tactile"].as_bool().unwrap_or(false)
                ));
            }
        }
    }
    kerbs.sort();
    assert_eq!(kerbs, ["flush:true", "lowered:false"]);
    // What slows traffic is kept too, where it is something to draw across the road.
    assert_eq!(bumps, [r#""cushion""#]);
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn tracks_say_what_they_stand_on() {
    let read = |list: &[(&str, &str)]| {
        let tags = tags(list);
        track(|key| tags.get(key).map(String::as_str))
    };
    let raised = read(&[
        ("railway", "light_rail"),
        ("embankment", "yes"),
        ("gauge", "1435"),
    ])
    .expect("a track");
    assert_eq!(
        (raised.stands, raised.service, raised.gauge),
        ("embankment", false, 1435)
    );
    let siding = read(&[
        ("railway", "rail"),
        ("service", "siding"),
        ("gauge", "1000;1435"),
    ])
    .expect("a track");
    assert_eq!(
        (siding.stands, siding.service, siding.gauge),
        ("ground", true, 1435)
    );
    // A tunnel through a hill that is also tagged as a cutting is a tunnel.
    let under = read(&[("railway", "subway"), ("tunnel", "yes"), ("cutting", "yes")]);
    assert_eq!(under.map(|track| track.stands), Some("tunnel"));
    // Nothing for a tram, a track set into the street or a line that is gone.
    assert!(read(&[("railway", "tram")]).is_none());
    assert!(read(&[("railway", "rail"), ("embedded", "yes")]).is_none());
    assert!(read(&[("railway", "abandoned")]).is_none());
}

#[test]
fn bike_lane_sides_follow_cycleway_tags() {
    assert_eq!(
        bike_lane_sides(
            &tags(&[("highway", "secondary"), ("cycleway", "lane")]),
            false
        ),
        [true, true]
    );
    assert_eq!(
        bike_lane_sides(
            &tags(&[
                ("highway", "primary"),
                ("oneway", "yes"),
                ("cycleway", "lane"),
            ]),
            false
        ),
        [false, true]
    );
    assert_eq!(
        bike_lane_sides(
            &tags(&[
                ("highway", "primary"),
                ("oneway", "yes"),
                ("cycleway", "lane"),
            ]),
            true
        ),
        [true, false]
    );
    assert_eq!(
        bike_lane_sides(
            &tags(&[
                ("highway", "primary"),
                ("oneway", "-1"),
                ("cycleway", "lane"),
            ]),
            false
        ),
        [true, false]
    );
    assert_eq!(
        bike_lane_sides(
            &tags(&[
                ("highway", "residential"),
                ("oneway", "yes"),
                ("cycleway", "opposite_lane"),
            ]),
            false
        ),
        [true, false]
    );
    assert_eq!(
        bike_lane_sides(
            &tags(&[
                ("highway", "residential"),
                ("oneway", "yes"),
                ("cycleway", "opposite_lane"),
            ]),
            true
        ),
        [false, true]
    );
    assert_eq!(
        bike_lane_sides(
            &tags(&[
                ("highway", "secondary"),
                ("cycleway:left", "lane"),
                ("cycleway:right", "track"),
            ]),
            false
        ),
        [true, true]
    );
    assert_eq!(
        bike_lane_sides(
            &tags(&[
                ("highway", "secondary"),
                ("cycleway:both", "lane"),
                ("cycleway:left", "no"),
            ]),
            false
        ),
        [false, true]
    );
    for ignored in ["separate", "no", "none", "shared_lane", "shoulder"] {
        assert_eq!(
            bike_lane_sides(
                &tags(&[("highway", "secondary"), ("cycleway", ignored)]),
                false
            ),
            [false, false],
            "{ignored}"
        );
    }
}

#[test]
fn bike_lanes_are_written_to_street_markings_cells() {
    let folder = std::env::temp_dir().join(format!("wayline-bike-lanes-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("bike-lanes.osm.pbf");
    // Vancouver (right-hand driving): a two-way street with cycleway=lane, a one-way street with
    // cycleway=lane, an explicit side override, plus excluded ways (separate, bridge, roundabout).
    support::write(
        &extract,
        &[
            node(1, -123.1200, 49.2800, &[]),
            node(2, -123.1180, 49.2800, &[]),
            node(3, -123.1200, 49.2810, &[]),
            node(4, -123.1180, 49.2810, &[]),
            node(5, -123.1200, 49.2820, &[]),
            node(6, -123.1180, 49.2820, &[]),
            node(7, -123.1200, 49.2830, &[]),
            node(8, -123.1180, 49.2830, &[]),
            node(9, -123.1200, 49.2840, &[]),
            node(10, -123.1180, 49.2840, &[]),
            node(11, -123.1200, 49.2850, &[]),
            node(12, -123.1180, 49.2850, &[]),
            way(
                10,
                &[1, 2],
                &[("highway", "secondary"), ("cycleway", "lane")],
            ),
            way(
                11,
                &[3, 4],
                &[
                    ("highway", "primary"),
                    ("oneway", "yes"),
                    ("cycleway", "lane"),
                ],
            ),
            way(
                12,
                &[5, 6],
                &[
                    ("highway", "residential"),
                    ("cycleway:both", "lane"),
                    ("cycleway:left", "no"),
                ],
            ),
            // Excluded: separate, bridge, roundabout.
            way(
                13,
                &[7, 8],
                &[("highway", "secondary"), ("cycleway", "separate")],
            ),
            way(
                14,
                &[9, 10],
                &[
                    ("highway", "secondary"),
                    ("cycleway", "lane"),
                    ("bridge", "yes"),
                ],
            ),
            way(
                15,
                &[11, 12],
                &[
                    ("highway", "secondary"),
                    ("cycleway", "lane"),
                    ("junction", "roundabout"),
                ],
            ),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let dir = context.work_file(STREET_MARKINGS_FOLDER);
    let mut found = Vec::new();
    for entry in fs::read_dir(&dir).expect("cell dir") {
        let path = entry.expect("entry").path();
        if path.file_name().and_then(|n| n.to_str()) == Some("cells.json") {
            continue;
        }
        let text = fs::read_to_string(&path).expect("cell text");
        let cell: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
        for feature in cell["features"].as_array().expect("features") {
            if feature["properties"]["marking"] == "bike_lane" {
                found.push(format!(
                    "{}:{}",
                    feature["properties"]["road"].as_str().unwrap_or(""),
                    feature["properties"]["side"].as_str().unwrap_or("")
                ));
            }
        }
    }
    found.sort();
    assert_eq!(
        found,
        ["local:right", "major:left", "major:right", "major:right"]
    );
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn cycleway_crossings_are_marked_as_cycle() {
    let folder =
        std::env::temp_dir().join(format!("wayline-bike-crossings-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("bike-crossings.osm.pbf");
    support::write(
        &extract,
        &[
            // East-west road across two north-south cycleway crossings.
            node(1, -123.1200, 49.2800, &[]),
            node(2, -123.1190, 49.2800, &[]),
            node(3, -123.1180, 49.2800, &[]),
            node(4, -123.1170, 49.2800, &[]),
            // Marked cycleway crossing.
            node(5, -123.1190, 49.2799, &[]),
            node(6, -123.1190, 49.2801, &[]),
            // Unmarked cycleway crossing.
            node(7, -123.1180, 49.2799, &[]),
            node(8, -123.1180, 49.2801, &[]),
            way(10, &[1, 2, 3, 4], &[("highway", "primary")]),
            way(
                11,
                &[5, 2, 6],
                &[("highway", "cycleway"), ("cycleway", "crossing")],
            ),
            way(
                12,
                &[7, 3, 8],
                &[
                    ("highway", "cycleway"),
                    ("cycleway", "crossing"),
                    ("crossing", "unmarked"),
                ],
            ),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let dir = context.work_file(STREET_MARKINGS_FOLDER);
    let mut found = Vec::new();
    for entry in fs::read_dir(&dir).expect("cell dir") {
        let path = entry.expect("entry").path();
        if path.file_name().and_then(|n| n.to_str()) == Some("cells.json") {
            continue;
        }
        let text = fs::read_to_string(&path).expect("cell text");
        let cell: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
        for feature in cell["features"].as_array().expect("features") {
            let marking = feature["properties"]["marking"].as_str().unwrap_or("");
            if marking.starts_with("crossing") {
                found.push(format!(
                    "{marking}:{}",
                    feature["properties"]["style"].as_str().unwrap_or("")
                ));
            }
        }
    }
    found.sort();
    assert_eq!(found, ["crossing:cycle", "crossing_unmarked:none"]);
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn painted_bike_paths_and_lanes_say_what_is_on_them() {
    let folder = std::env::temp_dir().join(format!("wayline-bike-paint-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("paint.osm.pbf");
    support::write(
        &extract,
        &[
            node(1, -123.1200, 49.2800, &[]),
            node(2, -123.1180, 49.2800, &[]),
            node(3, -123.1200, 49.2810, &[]),
            node(4, -123.1180, 49.2810, &[]),
            node(5, -123.1200, 49.2820, &[]),
            node(6, -123.1180, 49.2820, &[]),
            node(7, -123.1200, 49.2830, &[]),
            node(8, -123.1180, 49.2830, &[]),
            node(9, -123.1200, 49.2840, &[]),
            node(10, -123.1180, 49.2840, &[]),
            node(11, -123.1200, 49.2850, &[]),
            node(12, -123.1180, 49.2850, &[]),
            way(
                10,
                &[1, 2],
                &[("highway", "cycleway"), ("segregated", "yes")],
            ),
            way(
                11,
                &[3, 4],
                &[
                    ("highway", "path"),
                    ("bicycle", "designated"),
                    ("surface:colour", "red"),
                ],
            ),
            // Nothing said about how it looks, so nothing to keep.
            way(12, &[5, 6], &[("highway", "cycleway")]),
            // What a cycleway is made of, who it is shared with and its lane lines.
            way(
                14,
                &[9, 10],
                &[
                    ("highway", "cycleway"),
                    ("surface", "concrete"),
                    ("foot", "designated"),
                    ("lane_markings", "yes"),
                ],
            ),
            // Another path says only its paint: this would make a bike path of it.
            way(
                15,
                &[11, 12],
                &[
                    ("highway", "path"),
                    ("bicycle", "designated"),
                    ("surface", "concrete"),
                    ("foot", "designated"),
                ],
            ),
            way(
                13,
                &[7, 8],
                &[
                    ("highway", "secondary"),
                    ("cycleway:right", "lane"),
                    ("cycleway:right:surface:colour", "green"),
                    ("cycleway:right:buffer", "yes"),
                ],
            ),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let dir = context.work_file(STREET_MARKINGS_FOLDER);
    let mut found = Vec::new();
    for entry in fs::read_dir(&dir).expect("cell dir") {
        let path = entry.expect("entry").path();
        if path.file_name().and_then(|n| n.to_str()) == Some("cells.json") {
            continue;
        }
        let text = fs::read_to_string(&path).expect("cell text");
        let cell: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
        for feature in cell["features"].as_array().expect("features") {
            let said = &feature["properties"];
            if said["marking"] == "bike_path" || said["marking"] == "bike_lane" {
                let mut said = said.as_object().expect("properties").clone();
                said.retain(|key, _| !matches!(key.as_str(), "road"));
                found.push(serde_json::Value::Object(said).to_string());
            }
        }
    }
    found.sort();
    assert_eq!(
        found,
        [
            r#"{"buffered":true,"colour":"green","marking":"bike_lane","side":"right"}"#,
            r#"{"colour":"red","marking":"bike_path"}"#,
            r#"{"lines":true,"marking":"bike_path","shared":true,"surface":"concrete"}"#,
            r#"{"marking":"bike_path","segregated":true}"#,
        ]
    );
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn parking_mapped_beside_a_street_is_a_bay_and_a_lot_is_not() {
    let folder = std::env::temp_dir().join(format!("wayline-bays-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("bays.osm.pbf");
    support::write(
        &extract,
        &[
            node(1, -123.1200, 49.2800, &[]),
            node(2, -123.1197, 49.2800, &[]),
            node(3, -123.1197, 49.2801, &[]),
            node(4, -123.1200, 49.2801, &[]),
            way(
                10,
                &[1, 2, 3, 4, 1],
                &[("amenity", "parking"), ("parking", "street_side")],
            ),
            way(
                11,
                &[1, 2, 3, 4, 1],
                &[("amenity", "parking"), ("parking", "surface")],
            ),
            way(
                12,
                &[1, 2, 3, 4, 1],
                &[
                    ("amenity", "parking"),
                    ("parking", "lane"),
                    ("bridge", "yes"),
                ],
            ),
            way(
                13,
                &[1, 2, 3, 4, 1],
                &[("amenity", "parking"), ("parking", "lane"), ("area", "no")],
            ),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    StreetMarkings.run(&context).expect("the stage runs");
    let dir = context.work_file(STREET_MARKINGS_FOLDER);
    let mut bays = 0;
    for entry in fs::read_dir(&dir).expect("cell dir") {
        let path = entry.expect("entry").path();
        if path.file_name().and_then(|n| n.to_str()) == Some("cells.json") {
            continue;
        }
        let text = fs::read_to_string(&path).expect("cell text");
        bays += text.matches(r#""marking":"bay""#).count();
    }
    assert_eq!(bays, 1);
    let _ = fs::remove_dir_all(&folder);
}
