//! The `micro-details` stage: manhole covers, planters, fountains and bike parking, with
//! tag-driven properties, in small `0.05°` grid cells.

mod support;

use std::fs;

use support::{node, relation, way};
use wayline_build::{
    stage::{Context, Stage as _},
    stages::{MICRO_DETAILS_FOLDER, MicroDetails, micro_details::cell_of},
};

#[test]
fn micro_details_stage_classifies_tags_across_cities() {
    let folder = std::env::temp_dir().join(format!("wayline-micro-details-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).expect("a folder");
    let extract = folder.join("micro.osm.pbf");
    let square = |first: i64, west: f64, south: f64, size: f64| {
        [
            node(first, west, south, &[]),
            node(first + 1, west + size, south, &[]),
            node(first + 2, west + size, south + size, &[]),
            node(first + 3, west, south + size, &[]),
        ]
    };

    let mut objects = vec![
        // Manholes across several cities and utility types.
        node(1, -114.0701, 51.0451, &[("man_made", "manhole")]),
        node(
            2,
            -114.0702,
            51.0451,
            &[("man_made", "manhole"), ("manhole", "sewer")],
        ),
        node(3, -114.0703, 51.0451, &[("manhole", "drain")]),
        node(
            4,
            -0.1276,
            51.5072,
            &[
                ("man_made", "manhole"),
                ("utility", "water"),
                ("shape", "square"),
            ],
        ),
        node(
            5,
            -0.1277,
            51.5072,
            &[("man_made", "manhole"), ("manhole", "gas")],
        ),
        node(
            6,
            139.7671,
            35.6812,
            &[("man_made", "manhole"), ("manhole", "power")],
        ),
        node(
            7,
            139.7672,
            35.6812,
            &[("man_made", "manhole"), ("utility", "telecom")],
        ),
        node(
            8,
            4.9041,
            52.3676,
            &[
                ("man_made", "manhole"),
                ("substance", "district_heating"),
                ("manhole:shape", "rectangular"),
            ],
        ),
        // Explicitly not a manhole: skipped.
        node(9, -114.0704, 51.0451, &[("manhole", "no")]),
        // Planters (points, materials, foliage, barrier).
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
        // Fountains (classic, tiered, splash, drinking, wall, dry, lit, square).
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
        // Bike parking (styles, covered, capacity buckets, skipped private/no).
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
    ];

    // Closed-way manhole -> Point at middle.
    objects.extend(square(100, -114.0740, 51.0460, 0.0002));
    // Closed barrier=planter without area=yes -> LineString.
    objects.extend(square(110, -114.0750, 51.0460, 0.0002));
    // Closed man_made=planter -> Polygon.
    objects.extend(square(120, -114.0760, 51.0460, 0.0002));
    // Closed fountain -> Polygon.
    objects.extend(square(130, -114.0770, 51.0460, 0.0003));
    // Open bike rack way crossing a 0.05° cell boundary (-114.05).
    objects.push(node(140, -114.0505, 51.0460, &[]));
    objects.push(node(141, -114.0495, 51.0460, &[]));
    // Multipolygon planter with hole.
    objects.extend(square(150, -114.0780, 51.0460, 0.0010));
    objects.extend(square(160, -114.0778, 51.0462, 0.0003));

    objects.extend([
        way(
            200,
            &[100, 101, 102, 103, 100],
            &[("man_made", "manhole"), ("manhole", "sewer")],
        ),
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
        way(
            203,
            &[130, 131, 132, 133, 130],
            &[("amenity", "fountain"), ("lit", "yes")],
        ),
        way(
            204,
            &[140, 141],
            &[
                ("amenity", "bicycle_parking"),
                ("bicycle_parking", "stands"),
            ],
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

    support::write(&extract, &objects);
    let context = Context {
        extract,
        work: folder.join("work"),
    };
    MicroDetails.run(&context).expect("the stage runs");

    let cells_folder = context.work_file(MICRO_DETAILS_FOLDER);
    let manifest: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(cells_folder.join("cells.json")).expect("cells.json"),
    )
    .expect("JSON");
    assert_eq!(manifest["size"], 0.05);

    let read_cell = |lon: f64, lat: f64| -> Vec<serde_json::Value> {
        let name = cell_of([lon, lat]);
        let text = fs::read_to_string(cells_folder.join(format!("{name}.json"))).expect("cell");
        let parsed: serde_json::Value = serde_json::from_str(&text).expect("GeoJSON");
        parsed["features"].as_array().expect("features").clone()
    };

    let calgary = read_cell(-114.07, 51.045);
    assert!(
        calgary
            .iter()
            .any(|f| f["properties"] == serde_json::json!({"micro": "manhole"}))
    );
    assert!(
        calgary
            .iter()
            .any(|f| f["properties"] == serde_json::json!({"micro": "manhole", "kind": "sewer"}))
    );
    assert!(
        calgary
            .iter()
            .any(|f| f["properties"] == serde_json::json!({"micro": "manhole", "kind": "drain"}))
    );
    assert_eq!(
        calgary
            .iter()
            .filter(|f| f["properties"]["micro"] == "manhole" && f["geometry"]["type"] == "Point")
            .count(),
        4,
        "3 manhole nodes + 1 closed-way manhole converted to Point; manhole=no skipped"
    );
    assert!(calgary.iter().any(|f| f["properties"]
        == serde_json::json!({"micro": "planter", "material": "wood", "plant": "flowers", "shape": "box"})));
    assert!(calgary.iter().any(|f| f["properties"]
        == serde_json::json!({"micro": "planter", "material": "wood"})
        && f["geometry"]["type"] == "LineString"));
    assert!(calgary.iter().any(|f| f["properties"]
        == serde_json::json!({"micro": "planter", "plant": "flowers"})
        && f["geometry"]["type"] == "Polygon"));
    assert!(calgary.iter().any(|f| {
        f["properties"] == serde_json::json!({"micro": "planter", "plant": "tree"})
            && f["geometry"]["type"] == "Polygon"
            && f["geometry"]["coordinates"]
                .as_array()
                .expect("rings")
                .len()
                == 2
    }));
    assert!(calgary.iter().any(|f| f["properties"]
        == serde_json::json!({"micro": "fountain", "style": "tiered", "shape": "square", "lit": true})));
    assert!(
        calgary
            .iter()
            .any(|f| f["properties"] == serde_json::json!({"micro": "fountain", "style": "dry"}))
    );
    assert!(calgary.iter().any(|f| f["properties"]
        == serde_json::json!({"micro": "fountain", "lit": true})
        && f["geometry"]["type"] == "Polygon"));
    assert!(calgary.iter().any(|f| f["properties"]
        == serde_json::json!({"micro": "bicycle_parking", "covered": true, "size": "m"})));

    let london = read_cell(-0.1276, 51.5072);
    assert!(london.iter().any(|f| f["properties"]
        == serde_json::json!({"micro": "manhole", "kind": "water", "shape": "square"})));
    assert!(
        london
            .iter()
            .any(|f| f["properties"] == serde_json::json!({"micro": "manhole", "kind": "gas"}))
    );
    assert!(london.iter().any(|f| f["properties"]
        == serde_json::json!({"micro": "planter", "material": "terracotta", "plant": "tree", "shape": "box"})));
    assert!(london.iter().any(|f| f["properties"] == serde_json::json!({"micro": "fountain", "style": "splash"})));
    assert!(london.iter().any(|f| f["properties"]
        == serde_json::json!({"micro": "bicycle_parking", "style": "wall_loops", "size": "l"})));

    let tokyo = read_cell(139.7671, 35.6812);
    assert!(
        tokyo
            .iter()
            .any(|f| f["properties"] == serde_json::json!({"micro": "manhole", "kind": "power"}))
    );
    assert!(
        tokyo
            .iter()
            .any(|f| f["properties"] == serde_json::json!({"micro": "manhole", "kind": "telecom"}))
    );
    assert!(
        tokyo
            .iter()
            .any(|f| f["properties"]
                == serde_json::json!({"micro": "fountain", "style": "drinking"}))
    );

    let amsterdam = read_cell(4.9041, 52.3676);
    assert!(amsterdam.iter().any(|f| f["properties"]
        == serde_json::json!({"micro": "manhole", "kind": "heating", "shape": "square"})));
    assert!(amsterdam.iter().any(|f| f["properties"]
        == serde_json::json!({"micro": "planter", "material": "metal", "plant": "flowers"})));
    assert!(
        amsterdam
            .iter()
            .any(|f| f["properties"] == serde_json::json!({"micro": "fountain", "style": "wall"}))
    );
    assert!(amsterdam.iter().any(
        |f| f["properties"] == serde_json::json!({"micro": "bicycle_parking", "style": "shed"})
    ));
    assert!(
        amsterdam.iter().any(|f| f["properties"]
            == serde_json::json!({"micro": "bicycle_parking", "style": "lockers"}))
    );
    assert!(
        amsterdam.iter().any(|f| f["properties"]
            == serde_json::json!({"micro": "bicycle_parking", "style": "building"}))
    );
    assert!(
        amsterdam.iter().any(|f| f["properties"]
            == serde_json::json!({"micro": "bicycle_parking", "style": "two_tier"}))
    );
    assert!(
        amsterdam.iter().any(|f| f["properties"]
            == serde_json::json!({"micro": "bicycle_parking", "style": "cargo"}))
    );
    assert_eq!(
        amsterdam
            .iter()
            .filter(|f| f["properties"]["micro"] == "bicycle_parking")
            .count(),
        5,
        "private and access=no bike parking skipped"
    );

    // Multi-cell bike rack way appears in both cells spanning -114.05.
    let west = read_cell(-114.0505, 51.0460);
    let east = read_cell(-114.0495, 51.0460);
    assert!(
        west.iter().any(|f| f["geometry"]["type"] == "LineString"
            && f["properties"]["micro"] == "bicycle_parking")
    );
    assert!(
        east.iter().any(|f| f["geometry"]["type"] == "LineString"
            && f["properties"]["micro"] == "bicycle_parking")
    );

    let _ = fs::remove_dir_all(&folder);
}
