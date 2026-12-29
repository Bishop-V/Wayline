//! The `micro-details` stage: manhole covers, planters, fountains and bike parking, with
//! tag-driven properties, in small `0.05°` grid cells.

mod support;

use std::{
    fs,
    path::{Path, PathBuf},
};

use support::{Object, node, relation, way};
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{MICRO_DETAILS_FOLDER, MicroDetails, micro_details::cell_of},
};

fn square(first: i64, west: f64, south: f64, size: f64) -> [Object; 4] {
    [
        node(first, west, south, &[]),
        node(first + 1, west + size, south, &[]),
        node(first + 2, west + size, south + size, &[]),
        node(first + 3, west, south + size, &[]),
    ]
}

fn run_stage(name: &str, objects: &[Object]) -> (PathBuf, PathBuf) {
    let folder = std::env::temp_dir().join(format!("wayline-micro-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("micro.osm.pbf");
    support::write(&extract, objects);
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    MicroDetails.run(&context).expect("the stage runs");
    let cells = context.work_file(MICRO_DETAILS_FOLDER);
    (folder, cells)
}

fn read_cell(cells: &Path, lon: f64, lat: f64) -> Vec<serde_json::Value> {
    let name = cell_of([lon, lat]);
    let text = fs::read_to_string(cells.join(format!("{name}.json"))).expect("cell");
    let parsed: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
    parsed["features"].as_array().expect("features").clone()
}

fn has_props(features: &[serde_json::Value], expected: serde_json::Value) -> bool {
    features.iter().any(|f| f["properties"] == expected)
}

#[test]
fn manholes_by_utility_and_shape() {
    let mut objects = vec![
        node(1, -114.0701, 51.0451, &[("man_made", "manhole")]),
        node(
            2,
            -114.0702,
            51.0451,
            &[("man_made", "manhole"), ("manhole", "sewer")],
        ),
        node(3, -114.0703, 51.0451, &[("manhole", "drain")]),
        node(4, -114.0704, 51.0451, &[("manhole", "no")]),
        node(
            5,
            -0.1276,
            51.5072,
            &[
                ("man_made", "manhole"),
                ("utility", "water"),
                ("shape", "square"),
            ],
        ),
        node(
            6,
            -0.1277,
            51.5072,
            &[("man_made", "manhole"), ("manhole", "gas")],
        ),
        node(
            7,
            139.7671,
            35.6812,
            &[("man_made", "manhole"), ("manhole", "power")],
        ),
        node(
            8,
            139.7672,
            35.6812,
            &[("man_made", "manhole"), ("utility", "telecom")],
        ),
        node(
            9,
            4.9041,
            52.3676,
            &[
                ("man_made", "manhole"),
                ("substance", "district_heating"),
                ("manhole:shape", "rectangular"),
            ],
        ),
    ];
    objects.extend(square(100, -114.0740, 51.0460, 0.0002));
    objects.push(way(
        200,
        &[100, 101, 102, 103, 100],
        &[("man_made", "manhole"), ("manhole", "sewer")],
    ));

    let (folder, cells) = run_stage("manholes", &objects);
    let manifest: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(cells.join("cells.json")).expect("cells.json"))
            .expect("JSON");
    assert_eq!(manifest["size"], 0.05);

    let calgary = read_cell(&cells, -114.07, 51.045);
    assert!(has_props(&calgary, serde_json::json!({"micro": "manhole"})));
    assert!(has_props(
        &calgary,
        serde_json::json!({"micro": "manhole", "kind": "sewer"})
    ));
    assert!(has_props(
        &calgary,
        serde_json::json!({"micro": "manhole", "kind": "drain"})
    ));
    assert_eq!(calgary.len(), 4);

    let london = read_cell(&cells, -0.1276, 51.5072);
    assert!(has_props(
        &london,
        serde_json::json!({"micro": "manhole", "kind": "water", "shape": "square"})
    ));
    assert!(has_props(
        &london,
        serde_json::json!({"micro": "manhole", "kind": "gas"})
    ));

    let tokyo = read_cell(&cells, 139.7671, 35.6812);
    assert!(has_props(
        &tokyo,
        serde_json::json!({"micro": "manhole", "kind": "power"})
    ));
    assert!(has_props(
        &tokyo,
        serde_json::json!({"micro": "manhole", "kind": "telecom"})
    ));

    let amsterdam = read_cell(&cells, 4.9041, 52.3676);
    assert!(has_props(
        &amsterdam,
        serde_json::json!({"micro": "manhole", "kind": "heating", "shape": "square"})
    ));
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn planters_by_material_foliage_and_geometry() {
    let mut objects = vec![
        node(10, -114.0710, 51.0452, &[("man_made", "planter")]),
        node(
            11,
            -114.0711,
            51.0452,
            &[
                ("man_made", "planter"),
                ("material", "wood"),
                ("flower", "yes"),
                ("shape", "box"),
            ],
        ),
        node(
            12,
            -0.1278,
            51.5073,
            &[
                ("barrier", "planter"),
                ("material", "terracotta"),
                ("natural", "tree"),
            ],
        ),
        node(
            13,
            4.9042,
            52.3677,
            &[
                ("man_made", "planter"),
                ("material", "corten"),
                ("landuse", "flowerbed"),
            ],
        ),
    ];
    objects.extend(square(110, -114.0750, 51.0460, 0.0002));
    objects.extend(square(120, -114.0760, 51.0460, 0.0002));
    objects.extend(square(150, -114.0780, 51.0460, 0.0010));
    objects.extend(square(160, -114.0778, 51.0462, 0.0003));
    objects.extend([
        way(
            201,
            &[110, 111, 112, 113, 110],
            &[("barrier", "planter"), ("material", "wood")],
        ),
        way(
            202,
            &[120, 121, 122, 123, 120],
            &[("man_made", "planter"), ("plant", "flowers")],
        ),
        way(205, &[150, 151, 152, 153, 150], &[]),
        way(206, &[160, 161, 162, 163, 160], &[]),
        relation(
            300,
            &[(205, "outer"), (206, "inner")],
            &[
                ("type", "multipolygon"),
                ("man_made", "planter"),
                ("trees", "yes"),
            ],
        ),
    ]);

    let (folder, cells) = run_stage("planters", &objects);
    let calgary = read_cell(&cells, -114.07, 51.045);
    assert!(has_props(
        &calgary,
        serde_json::json!({"micro": "planter", "material": "wood", "plant": "flowers", "shape": "box"})
    ));
    assert!(calgary.iter().any(|f| {
        f["properties"] == serde_json::json!({"micro": "planter", "material": "wood"})
            && f["geometry"]["type"] == "LineString"
    }));
    assert!(calgary.iter().any(|f| {
        f["properties"] == serde_json::json!({"micro": "planter", "plant": "flowers"})
            && f["geometry"]["type"] == "Polygon"
    }));
    assert!(calgary.iter().any(|f| {
        f["properties"] == serde_json::json!({"micro": "planter", "plant": "tree"})
            && f["geometry"]["type"] == "Polygon"
            && f["geometry"]["coordinates"]
                .as_array()
                .expect("rings")
                .len()
                == 2
    }));

    let london = read_cell(&cells, -0.1278, 51.5073);
    assert!(has_props(
        &london,
        serde_json::json!({"micro": "planter", "material": "terracotta", "plant": "tree", "shape": "box"})
    ));
    let amsterdam = read_cell(&cells, 4.9042, 52.3677);
    assert!(has_props(
        &amsterdam,
        serde_json::json!({"micro": "planter", "material": "metal", "plant": "flowers"})
    ));
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn fountains_by_style_shape_and_lighting() {
    let mut objects = vec![
        node(14, -114.0720, 51.0453, &[("amenity", "fountain")]),
        node(
            15,
            -114.0721,
            51.0453,
            &[
                ("amenity", "fountain"),
                ("fountain", "tiered"),
                ("shape", "octagon"),
                ("lit", "yes"),
            ],
        ),
        node(
            16,
            -0.1279,
            51.5074,
            &[("amenity", "fountain"), ("fountain", "splash_pad")],
        ),
        node(
            17,
            139.7673,
            35.6813,
            &[("amenity", "fountain"), ("drinking_water", "yes")],
        ),
        node(
            18,
            4.9043,
            52.3678,
            &[("amenity", "fountain"), ("fountain", "wall")],
        ),
        node(
            19,
            -114.0722,
            51.0453,
            &[("amenity", "fountain"), ("disused", "yes"), ("lit", "yes")],
        ),
    ];
    objects.extend(square(130, -114.0770, 51.0460, 0.0003));
    objects.push(way(
        203,
        &[130, 131, 132, 133, 130],
        &[("amenity", "fountain"), ("lit", "yes")],
    ));

    let (folder, cells) = run_stage("fountains", &objects);
    let calgary = read_cell(&cells, -114.07, 51.045);
    assert!(has_props(
        &calgary,
        serde_json::json!({"micro": "fountain", "style": "tiered", "shape": "square", "lit": true})
    ));
    assert!(has_props(
        &calgary,
        serde_json::json!({"micro": "fountain", "style": "dry"})
    ));
    assert!(calgary.iter().any(|f| {
        f["properties"] == serde_json::json!({"micro": "fountain", "lit": true})
            && f["geometry"]["type"] == "Polygon"
    }));
    assert!(has_props(
        &read_cell(&cells, -0.1279, 51.5074),
        serde_json::json!({"micro": "fountain", "style": "splash"})
    ));
    assert!(has_props(
        &read_cell(&cells, 139.7673, 35.6813),
        serde_json::json!({"micro": "fountain", "style": "drinking"})
    ));
    assert!(has_props(
        &read_cell(&cells, 4.9043, 52.3678),
        serde_json::json!({"micro": "fountain", "style": "wall"})
    ));
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn bike_parking_and_multi_cell_ways() {
    let objects = vec![
        node(
            20,
            -114.0730,
            51.0454,
            &[("amenity", "bicycle_parking"), ("capacity", "6")],
        ),
        node(
            21,
            -114.0731,
            51.0454,
            &[
                ("amenity", "bicycle_parking"),
                ("bicycle_parking", "stands"),
                ("covered", "yes"),
                ("capacity", "12"),
            ],
        ),
        node(
            22,
            -0.1280,
            51.5075,
            &[
                ("amenity", "bicycle_parking"),
                ("bicycle_parking", "wall_loops"),
                ("capacity", "40"),
            ],
        ),
        node(
            23,
            4.9044,
            52.3679,
            &[
                ("amenity", "bicycle_parking"),
                ("bicycle_parking", "shed"),
                ("covered", "yes"),
            ],
        ),
        node(
            24,
            4.9045,
            52.3679,
            &[
                ("amenity", "bicycle_parking"),
                ("bicycle_parking", "lockers"),
            ],
        ),
        node(
            25,
            4.9046,
            52.3679,
            &[
                ("amenity", "bicycle_parking"),
                ("bicycle_parking", "building"),
            ],
        ),
        node(
            26,
            4.9047,
            52.3679,
            &[
                ("amenity", "bicycle_parking"),
                ("bicycle_parking", "two-tier"),
            ],
        ),
        node(
            27,
            4.9048,
            52.3679,
            &[("amenity", "bicycle_parking"), ("cargo_bike", "yes")],
        ),
        node(
            28,
            4.9049,
            52.3679,
            &[("amenity", "bicycle_parking"), ("access", "private")],
        ),
        node(
            29,
            4.9050,
            52.3679,
            &[("amenity", "bicycle_parking"), ("access", "no")],
        ),
        node(140, -114.0505, 51.0460, &[]),
        node(141, -114.0495, 51.0460, &[]),
        way(
            204,
            &[140, 141],
            &[
                ("amenity", "bicycle_parking"),
                ("bicycle_parking", "stands"),
            ],
        ),
    ];

    let (folder, cells) = run_stage("bike", &objects);
    assert!(has_props(
        &read_cell(&cells, -114.073, 51.045),
        serde_json::json!({"micro": "bicycle_parking", "covered": true, "size": "m"})
    ));
    assert!(has_props(
        &read_cell(&cells, -0.128, 51.5075),
        serde_json::json!({"micro": "bicycle_parking", "style": "wall_loops", "size": "l"})
    ));
    let amsterdam = read_cell(&cells, 4.9044, 52.3679);
    assert_eq!(amsterdam.len(), 5);
    assert!(has_props(
        &amsterdam,
        serde_json::json!({"micro": "bicycle_parking", "style": "shed"})
    ));
    assert!(has_props(
        &amsterdam,
        serde_json::json!({"micro": "bicycle_parking", "style": "cargo"})
    ));

    let west = read_cell(&cells, -114.0505, 51.0460);
    let east = read_cell(&cells, -114.0495, 51.0460);
    assert!(west.iter().any(|f| f["geometry"]["type"] == "LineString"));
    assert!(east.iter().any(|f| f["geometry"]["type"] == "LineString"));
    let _ = fs::remove_dir_all(&folder);
}

#[test]
fn speed_bumps_by_type_bearing_and_geometry() {
    let mut objects = vec![
        // Standalone nodes across multiple cities and calming types.
        node(300, -114.0700, 51.0450, &[("traffic_calming", "bump")]),
        node(301, -114.0701, 51.0450, &[("traffic_calming", "hump")]),
        node(302, -114.0702, 51.0450, &[("traffic_calming", "table")]),
        node(303, -0.1276, 51.5072, &[("traffic_calming", "cushion")]),
        node(
            304,
            139.7671,
            35.6812,
            &[("traffic_calming", "rumble_strip")],
        ),
        node(305, 4.9041, 52.3676, &[("traffic_calming", "dip")]),
        // Horizontal-only / no calming: skipped.
        node(306, -114.0703, 51.0450, &[("traffic_calming", "island")]),
        node(307, -114.0704, 51.0450, &[("traffic_calming", "choker")]),
        node(308, -114.0705, 51.0450, &[("traffic_calming", "no")]),
        // East-West highway with a bump node -> bearing 90.
        node(310, -114.0710, 51.0460, &[]),
        node(311, -114.0705, 51.0460, &[("traffic_calming", "yes")]),
        node(312, -114.0700, 51.0460, &[]),
        way(320, &[310, 311, 312], &[("highway", "residential")]),
        // North-South highway with a mini_bumps node -> bearing 0.
        node(313, -114.0690, 51.0455, &[]),
        node(
            314,
            -114.0690,
            51.0460,
            &[("traffic_calming", "mini_bumps")],
        ),
        node(315, -114.0690, 51.0465, &[]),
        way(321, &[313, 314, 315], &[("highway", "residential")]),
        // Open highway way with rumble_strip -> LineString.
        node(316, -114.0680, 51.0460, &[]),
        node(317, -114.0675, 51.0460, &[]),
        way(
            322,
            &[316, 317],
            &[
                ("highway", "residential"),
                ("traffic_calming", "rumble_strips"),
            ],
        ),
    ];
    // Closed speed table area without highway -> Polygon.
    objects.extend(square(330, -114.0660, 51.0460, 0.0002));
    objects.push(way(
        340,
        &[330, 331, 332, 333, 330],
        &[("traffic_calming", "choked_table")],
    ));

    let (folder, cells) = run_stage("bumps", &objects);
    let calgary = read_cell(&cells, -114.07, 51.045);
    assert!(has_props(
        &calgary,
        serde_json::json!({"micro": "speed_bump"})
    ));
    assert!(has_props(
        &calgary,
        serde_json::json!({"micro": "speed_bump", "style": "hump"})
    ));
    assert!(has_props(
        &calgary,
        serde_json::json!({"micro": "speed_bump", "style": "table"})
    ));
    assert!(has_props(
        &calgary,
        serde_json::json!({"micro": "speed_bump", "bearing": 90})
    ));
    assert!(has_props(
        &calgary,
        serde_json::json!({"micro": "speed_bump", "bearing": 0})
    ));
    assert!(calgary.iter().any(|f| {
        f["properties"] == serde_json::json!({"micro": "speed_bump", "style": "rumble_strip"})
            && f["geometry"]["type"] == "LineString"
    }));
    assert!(calgary.iter().any(|f| {
        f["properties"] == serde_json::json!({"micro": "speed_bump", "style": "table"})
            && f["geometry"]["type"] == "Polygon"
    }));
    assert_eq!(calgary.len(), 7, "island, choker and no are skipped");

    assert!(has_props(
        &read_cell(&cells, -0.1276, 51.5072),
        serde_json::json!({"micro": "speed_bump", "style": "cushion"})
    ));
    assert!(has_props(
        &read_cell(&cells, 139.7671, 35.6812),
        serde_json::json!({"micro": "speed_bump", "style": "rumble_strip"})
    ));
    assert!(has_props(
        &read_cell(&cells, 4.9041, 52.3676),
        serde_json::json!({"micro": "speed_bump", "style": "dip"})
    ));
    let _ = fs::remove_dir_all(&folder);
}
