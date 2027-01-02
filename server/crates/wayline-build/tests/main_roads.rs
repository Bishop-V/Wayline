//! The `main-roads` stage: which roads it keeps, how ways join, and the archive it writes.

mod support;

use std::fs;

use support::{node, way};
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{
        MAIN_ROADS_FILE, MainRoads,
        main_roads::{Route, encode_roads, join_ways, shield, shield_layers, tiles_at_zoom},
    },
    tiles::tile_id,
};

#[test]
fn ways_that_share_ends_join_in_either_direction() {
    let lines = join_ways(&[
        vec![-109.0, 50.0, -108.0, 50.0],
        vec![-107.0, 50.0, -108.0, 50.0],
        vec![-110.0, 50.0, -109.0, 50.0],
        vec![-111.0, 50.0, -110.0, 50.0],
        vec![-100.0, 40.0, -99.0, 40.0],
    ]);
    assert_eq!(lines.len(), 2);
    let long = lines
        .iter()
        .find(|line| line.len() == 10)
        .expect("the joined line");
    let xs: Vec<i64> = long
        .chunks(2)
        .map(|point| ((point[0] - 0.5) * 360.0).round() as i64)
        .collect();
    assert!(
        xs == [-111, -110, -109, -108, -107] || xs == [-107, -108, -109, -110, -111],
        "{xs:?}"
    );
}

#[test]
fn primary_roads_start_at_zoom_seven_and_lines_cross_the_antimeridian() {
    let motorway = join_ways(&[vec![10.0, 50.0, 12.0, 50.5]]);
    let primary = join_ways(&[vec![10.0, 51.0, 12.0, 51.5]]);
    let lines = vec![motorway, Vec::new(), primary];
    let at_six = tiles_at_zoom(&lines, 6);
    assert!(
        at_six
            .values()
            .all(|classes| classes.iter().all(|(class, _)| *class == 0))
    );
    let at_seven = tiles_at_zoom(&lines, 7);
    assert!(
        at_seven
            .values()
            .any(|classes| classes.iter().any(|(class, _)| *class == 2))
    );
    // A tile's layer names both classes with the basemap's kinds.
    let (_, classes) = at_seven
        .iter()
        .find(|(_, classes)| !classes.is_empty())
        .expect("a tile");
    let tile = encode_roads(classes);
    let text = String::from_utf8_lossy(&tile);
    assert!(text.contains("roads") && text.contains("kind_detail"));

    let across = join_ways(&[vec![179.5, 51.0, 179.99, 51.2, -179.99, 51.3]]);
    let tiles = tiles_at_zoom(&[Vec::new(), across, Vec::new()], 5);
    let columns: Vec<u32> = tiles.keys().map(|(x, _)| *x).collect();
    assert!(columns.contains(&0) && columns.contains(&31), "{columns:?}");
}

#[test]
fn a_shield_shows_the_number_of_the_first_route() {
    assert_eq!(shield("2;201"), Some("2"));
    assert_eq!(shield("I 95"), Some("95"));
    assert_eq!(shield("I-495"), Some("495"));
    assert_eq!(shield("1A"), Some("1A"));
    assert_eq!(shield("HR"), None);
    assert_eq!(shield("M"), None);
    assert_eq!(shield(""), None);
}

#[test]
fn numbered_highways_get_a_shields_layer_of_their_own() {
    let route = Route {
        class: 0,
        number: "201".to_owned(),
        lines: join_ways(&[vec![-113.5, 51.0, -113.4, 51.02]]),
    };
    let layers = shield_layers(&[route]);
    assert_eq!(layers.len(), 1);
    let layer = layers.into_values().next().expect("a tile");
    let text = String::from_utf8_lossy(&layer);
    for word in ["shields", "shield_text", "201", "kind", "highway"] {
        assert!(text.contains(word), "{word}");
    }
}

#[test]
fn the_stage_keeps_main_roads_from_the_extract() {
    let folder = std::env::temp_dir().join(format!("wayline-main-roads-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("roads.osm.pbf");
    support::write(
        &extract,
        &[
            node(1, -113.5, 51.0, &[]),
            node(2, -113.4, 51.02, &[]),
            node(3, -113.3, 51.0, &[]),
            node(4, 36.8, -1.3, &[]),
            node(5, 36.9, -1.2, &[]),
            node(6, 139.7, 35.6, &[]),
            node(7, 139.8, 35.7, &[]),
            way(10, &[1, 2], &[("highway", "trunk")]),
            way(11, &[3, 2], &[("highway", "trunk"), ("ref", "1")]),
            way(12, &[4, 5], &[("highway", "motorway")]),
            // Not a main road, an area, and a way whose node isn't in the extract.
            way(13, &[6, 7], &[("highway", "secondary")]),
            way(
                14,
                &[4, 5, 6, 4],
                &[("highway", "primary"), ("area", "yes")],
            ),
            way(15, &[6, 99], &[("highway", "primary")]),
            way(16, &[4, 5], &[("highway", "primary"), ("ref", "A104")]),
            way(17, &[4, 5], &[("highway", "primary")]),
        ],
    );
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    MainRoads::FROM_EXTRACT
        .run(&context)
        .expect("the stage runs");
    let archive = fs::read(context.work_file(MAIN_ROADS_FILE)).expect("the archive");
    assert_eq!(&archive[..8], b"PMTiles\x03");
    // Clustered, gzip, gzip, vector tiles, zooms 3 to 8.
    assert_eq!(&archive[96..102], &[1, 2, 2, 1, 3, 8]);
    let tiles = u64::from_le_bytes(archive[72..80].try_into().expect("eight bytes"));
    // Two places, the trunk road in Alberta and the motorway in Nairobi, one tile each at six zooms.
    assert_eq!(tiles, 12, "{tiles}");
    assert_eq!(
        MainRoads::FROM_EXTRACT.release_files(&context),
        vec![context.work_file(MAIN_ROADS_FILE)]
    );
    assert!(tile_id(8, 0, 0) > tile_id(7, 127, 127));
    let street = vec![
        (0, vec![vec![[0, 0], [9, 9]]]),
        (3, vec![vec![[0, 0], [9, 9]]]),
    ];
    let text = String::from_utf8_lossy(&encode_roads(&street)).into_owned();
    // The street comes first, so the motorway draws over it.
    let place = |name: &str| text.find(name).expect("the class");
    assert!(place("primary_street") < place("motorway"));
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn with_source_copies_local_pmtiles_archive() {
    use wayline_build::tiles::{ArchiveInfo, Tile, write_pmtiles};

    let folder =
        std::env::temp_dir().join(format!("wayline-main-roads-pmtiles-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("folder");
    let source = folder.join("wide-main-roads.pmtiles");
    write_pmtiles(
        &source,
        vec![Tile {
            z: 3,
            x: 1,
            y: 2,
            data: b"roads-tile".to_vec(),
        }],
        &ArchiveInfo {
            min_zoom: 3,
            max_zoom: 8,
            bounds: [-130.0, 25.0, -50.0, 70.0],
            metadata: serde_json::json!({ "name": "wide main roads" }),
        },
    )
    .expect("write archive");
    let context = Context {
        extract: folder.join("missing.osm.pbf"),
        work: folder.join("work"),
    };
    let stage = MainRoads::with_source(source.display().to_string());
    wayline_build::stage::Stage::prepare(&stage, &context).expect("prepare");
    assert_eq!(
        wayline_build::stage::Stage::inputs(&stage, &context).len(),
        2
    );
    wayline_build::stage::Stage::run(&stage, &context).expect("run");
    assert_eq!(
        fs::read(context.work_file(MAIN_ROADS_FILE)).expect("output"),
        fs::read(&source).expect("source")
    );
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn with_source_reads_separate_osm_pbf() {
    let folder =
        std::env::temp_dir().join(format!("wayline-main-roads-pbf-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("folder");
    let separate = folder.join("wider.osm.pbf");
    support::write(
        &separate,
        &[
            node(1, 2.3, 48.8, &[]),
            node(2, 2.4, 48.9, &[]),
            way(10, &[1, 2], &[("highway", "motorway")]),
        ],
    );
    let context = Context {
        extract: folder.join("unused.osm.pbf"),
        work: folder.join("work"),
    };
    let stage = MainRoads::with_source(separate.display().to_string());
    wayline_build::stage::Stage::prepare(&stage, &context).expect("prepare");
    wayline_build::stage::Stage::run(&stage, &context).expect("run");
    let archive = fs::read(context.work_file(MAIN_ROADS_FILE)).expect("output");
    assert_eq!(&archive[..8], b"PMTiles\x03");
    let tiles = u64::from_le_bytes(archive[72..80].try_into().expect("eight bytes"));
    assert!(tiles >= 6, "expected tiles across zooms 3..=8, got {tiles}");
    let _ = fs::remove_dir_all(&folder);
}
