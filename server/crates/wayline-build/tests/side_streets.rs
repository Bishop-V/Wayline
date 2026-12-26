#![allow(clippy::unwrap_used, reason = "test fixture assertions")]
//! The `side-streets` stage: which streets it takes from the basemap, and where it puts them.

use wayline_build::{
    stage::{Context, Stage as _},
    stages::{BASEMAP_FOLDER, SIDE_STREETS_FILE, SideStreets},
    tiles::{
        ArchiveInfo, LineFeature, TileWriter, encode_line_tile, gzip, read_pmtiles_header, tile_id,
    },
};

fn tile(kind: &str, detail: &str) -> Vec<u8> {
    let feature = LineFeature {
        values: vec![kind.to_owned(), detail.to_owned()],
        lines: vec![vec![[0, 2048], [4096, 2048]]],
    };
    gzip(&encode_line_tile(
        "roads",
        &["kind", "kind_detail"],
        &[feature],
    ))
    .unwrap()
}

fn info(zoom: u8) -> ArchiveInfo {
    ArchiveInfo {
        min_zoom: zoom,
        max_zoom: zoom,
        bounds: [-1.0, -1.0, 1.0, 1.0],
        metadata: serde_json::json!({}),
    }
}

#[test]
fn streets_are_gathered_one_zoom_out_and_other_roads_are_left() {
    let folder = std::env::temp_dir().join(format!("wayline-side-streets-{}", std::process::id()));
    let context = Context {
        extract: folder.join("unused.osm.pbf"),
        work: folder.clone(),
    };
    // Two tiles under one parent, and under another only roads that aren't streets.
    let mut tiles = [
        (tile_id(12, 2048, 2048), tile("minor_road", "residential")),
        (tile_id(12, 2049, 2049), tile("minor_road", "unclassified")),
        (tile_id(12, 100, 100), tile("minor_road", "service")),
        (tile_id(12, 101, 100), tile("major_road", "primary")),
    ];
    tiles.sort_by_key(|(id, _)| *id);
    let basemap = folder.join(BASEMAP_FOLDER).join("area.pmtiles");
    let mut writer = TileWriter::create(&basemap).unwrap();
    for (id, data) in &tiles {
        writer.add(*id, data).unwrap();
    }
    writer.finish(&info(12)).unwrap();

    let stage = SideStreets::new("area.pmtiles".to_owned());
    stage.run(&context).unwrap();

    let output = folder.join(SIDE_STREETS_FILE);
    assert_eq!(read_pmtiles_header(&output).unwrap().max_zoom, 11);
    let mut found = Vec::new();
    wayline_basemap::each_street_tile(&basemap, |tile| {
        found.push((tile.x, tile.y, tile.lines));
        Ok(())
    })
    .unwrap();
    // Each child's line lands in its own quarter of the parent, at half the size.
    assert_eq!(found.len(), 1);
    assert_eq!((found[0].0, found[0].1), (1024, 1024));
    let mut lines = found.remove(0).2;
    lines.sort_unstable();
    assert_eq!(
        lines,
        vec![
            vec![[0, 1024], [2048, 1024]],
            vec![[2048, 3072], [4096, 3072]]
        ]
    );
    std::fs::remove_dir_all(folder).unwrap();
}
