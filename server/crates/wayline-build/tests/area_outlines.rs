//! The `area-outlines` stage: city, town, village and neighbourhood outlines for the web app.

mod support;

use std::{collections::BTreeMap, fs};

use support::{node, relation, way};
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{
        AREA_OUTLINES_FILE, AreaOutlines,
        area_outlines::{area_kind, area_name},
    },
};

fn tags(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
        .collect()
}

#[test]
fn kinds_and_names_follow_the_tags() {
    assert_eq!(
        area_kind(&tags(&[("place", "suburb")])),
        Some("neighbourhood")
    );
    assert_eq!(
        area_kind(&tags(&[
            ("boundary", "administrative"),
            ("admin_level", "10")
        ])),
        Some("neighbourhood")
    );
    assert_eq!(area_kind(&tags(&[("place", "town")])), Some("locality"));
    assert_eq!(
        area_kind(&tags(&[
            ("boundary", "administrative"),
            ("admin_level", "8")
        ])),
        Some("locality")
    );
    assert_eq!(
        area_kind(&tags(&[
            ("boundary", "administrative"),
            ("admin_level", "4")
        ])),
        None
    );
    assert_eq!(area_kind(&tags(&[("admin_level", "8")])), None);
    assert_eq!(
        area_name(&tags(&[("name", "City of Springfield")])).as_deref(),
        Some("Springfield")
    );
    assert_eq!(
        area_name(&tags(&[
            ("name", "Ville"),
            ("name:en", "town of Shelbyville")
        ]))
        .as_deref(),
        Some("Shelbyville")
    );
    assert_eq!(area_name(&tags(&[("name", "")])), None);
}

#[test]
fn the_stage_writes_named_outlines_with_their_place() {
    let folder = std::env::temp_dir().join(format!("wayline-area-outlines-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("areas.osm.pbf");
    support::write(
        &extract,
        &[
            node(1, 10.0, 50.0, &[]),
            node(2, 10.01, 50.0, &[]),
            node(3, 10.01, 50.01, &[]),
            node(4, 10.0, 50.01, &[]),
            way(
                10,
                &[1, 2, 3, 4, 1],
                &[
                    ("place", "neighbourhood"),
                    ("name", "Riverside"),
                    ("wikidata", "Q1"),
                ],
            ),
            way(11, &[1, 2, 3, 4, 1], &[("place", "neighbourhood")]),
            way(
                12,
                &[1, 2, 3, 4, 1],
                &[("landuse", "residential"), ("name", "Not an area")],
            ),
            way(
                13,
                &[1, 2, 3, 4, 1],
                &[
                    ("boundary", "administrative"),
                    ("admin_level", "8"),
                    ("name", "Town of Riverton"),
                ],
            ),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    AreaOutlines.run(&context).expect("the stage runs");
    let text = fs::read_to_string(context.work_file(AREA_OUTLINES_FILE)).expect("the file");
    let collection: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
    let features = collection["features"].as_array().expect("features");
    assert_eq!(features.len(), 2, "{text}");
    let neighbourhood = &features[0];
    assert_eq!(neighbourhood["properties"]["osm"], "way/10");
    let place = &neighbourhood["properties"]["place"];
    assert_eq!(place["id"], "osm:way/10");
    assert_eq!(place["name"], "Riverside");
    assert_eq!(place["kind"], "neighbourhood");
    assert_eq!(place["osm"], "way/10");
    assert_eq!(place["wikidata"], "Q1");
    let [x, y] = [
        place["point"][0].as_f64().expect("a longitude"),
        place["point"][1].as_f64().expect("a latitude"),
    ];
    assert!(
        (10.0..=10.01).contains(&x) && (50.0..=50.01).contains(&y),
        "{x} {y}"
    );
    assert_eq!(
        neighbourhood["bbox"],
        serde_json::json!([10, 50, 10.01, 50.01])
    );
    assert_eq!(neighbourhood["geometry"]["type"], "Polygon");
    assert_eq!(
        neighbourhood["geometry"]["coordinates"][0][0],
        serde_json::json!([10, 50])
    );
    let town = &features[1]["properties"]["place"];
    assert_eq!(town["name"], "Riverton");
    assert_eq!(town["kind"], "locality");
    assert!(town.get("wikidata").is_none());
    assert!(text.ends_with("]}\n"));
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn a_park_of_the_same_name_joins_its_neighbourhood() {
    let folder = std::env::temp_dir().join(format!("wayline-area-parks-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("parks.osm.pbf");
    support::write(
        &extract,
        &[
            node(1, 10.0, 50.0, &[]),
            node(2, 10.02, 50.0, &[]),
            node(3, 10.02, 50.02, &[]),
            node(4, 10.0, 50.02, &[]),
            node(5, 10.01, 50.01, &[]),
            node(6, 10.03, 50.01, &[]),
            node(7, 10.03, 50.03, &[]),
            node(8, 10.01, 50.03, &[]),
            node(9, 10.05, 50.05, &[]),
            node(10, 10.06, 50.05, &[]),
            node(11, 10.06, 50.06, &[]),
            node(
                12,
                10.015,
                50.015,
                &[("leisure", "park"), ("name", "Bowness Park")],
            ),
            node(
                13,
                10.5,
                50.5,
                &[("leisure", "park"), ("name", "Bowness Park")],
            ),
            node(
                14,
                10.025,
                50.025,
                &[("leisure", "park"), ("name", "Bowness")],
            ),
            node(15, 10.5, 50.5, &[("leisure", "park"), ("name", "Bowness")]),
            way(
                20,
                &[1, 2, 3, 4, 1],
                &[("place", "neighbourhood"), ("name", "Bowness")],
            ),
            way(
                21,
                &[5, 6, 7, 8, 5],
                &[("leisure", "park"), ("name", "Bowness")],
            ),
            way(
                22,
                &[9, 10, 11, 9],
                &[("leisure", "park"), ("name", "Bowness")],
            ),
            way(23, &[5, 6, 7, 8, 5], &[]),
            relation(
                30,
                &[(23, "outer")],
                &[
                    ("type", "multipolygon"),
                    ("leisure", "garden"),
                    ("name", "Elsewhere"),
                ],
            ),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    AreaOutlines.run(&context).expect("the stage runs");
    let text = fs::read_to_string(context.work_file(AREA_OUTLINES_FILE)).expect("the file");
    let collection: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
    let features = collection["features"].as_array().expect("features");
    assert_eq!(features.len(), 1, "{text}");
    assert_eq!(
        features[0]["properties"]["relatedLandmarks"],
        serde_json::json!(["way/21", "node/14"]),
        "{text}"
    );
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn names_compare_as_the_web_app_compares_them() {
    use wayline_build::stages::area_outlines::normalize;
    assert_eq!(normalize("St. Andrew’s Heights"), "st andrews heights");
    assert_eq!(normalize("  Montréal-Nord "), "montreal nord");
}

#[test]
fn an_area_takes_the_id_of_its_map_label() {
    let folder = std::env::temp_dir().join(format!("wayline-area-labels-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("labels.osm.pbf");
    support::write(
        &extract,
        &[
            node(1, 10.0, 50.0, &[]),
            node(2, 10.02, 50.0, &[]),
            node(3, 10.02, 50.02, &[]),
            node(4, 10.0, 50.02, &[]),
            node(
                5,
                10.001,
                50.019,
                &[("place", "suburb"), ("name", "Hillside")],
            ),
            node(6, 10.5, 50.5, &[("place", "suburb"), ("name", "Hillside")]),
            node(7, 10.01, 50.01, &[("place", "town"), ("name", "Hilltown")]),
            way(
                10,
                &[1, 2, 3, 4, 1],
                &[("place", "neighbourhood"), ("name", "Hillside")],
            ),
            way(
                11,
                &[1, 2, 3, 4, 1],
                &[
                    ("boundary", "administrative"),
                    ("admin_level", "8"),
                    ("name", "Town of Hilltown"),
                ],
            ),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    AreaOutlines.run(&context).expect("the stage runs");
    let text = fs::read_to_string(context.work_file(AREA_OUTLINES_FILE)).expect("the file");
    let collection: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
    let features = collection["features"].as_array().expect("features");
    assert_eq!(features.len(), 2, "{text}");
    let neighbourhood = &features[0]["properties"];
    let id = 5 + (1_i64 << 44);
    assert_eq!(neighbourhood["osm"], "way/10");
    assert_eq!(neighbourhood["place"]["id"], format!("places:{id}"));
    assert_eq!(neighbourhood["place"]["kind"], "neighbourhood");
    assert_eq!(
        neighbourhood["place"]["point"],
        serde_json::json!([10.001, 50.019])
    );
    assert!(neighbourhood["place"].get("osm").is_none(), "{text}");
    assert!(neighbourhood["labelPoint"].is_array(), "{text}");
    let town = &features[1]["properties"];
    assert_eq!(town["place"]["id"], format!("places:{}", 7 + (1_i64 << 44)));
    assert_eq!(town["place"]["name"], "Hilltown");
    assert!(town.get("labelPoint").is_none(), "{text}");
    let _ = fs::remove_dir_all(&folder);
}
