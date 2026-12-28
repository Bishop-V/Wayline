//! Tiles worked out from files on disk, as a server does it.

use std::{fs, path::PathBuf};

use crate::{
    StreetTiles, Ways,
    mvt::LayerOut,
    shapes,
    source::HOW,
    tile::{Frame, read, write},
};

/// The basemap tile that the streets are in.
const AT: (u32, u32) = (5178, 11214);
/// The street tile at its north-west corner.
const TILE: (u32, u32) = (AT.0 * 2, AT.1 * 2);

/// A tile with one street from side to side, and the sidewalk north of it.
fn basemap_tile() -> Vec<u8> {
    let mut roads = LayerOut::new("roads");
    let across = |y: i64| vec![vec![[-100, y], [4200, y]]];
    roads.add(false, &across(1000), &[("kind", "minor_road")]);
    let sidewalk = vec![("kind", "path"), ("kind_detail", "sidewalk")];
    roads.add(false, &across(980), &sidewalk);
    let mut tile = Vec::new();
    roads.finish(4096, &mut tile);
    tile
}

/// A folder with a basemap of that tile, and one for street markings.
fn files(name: &str) -> (PathBuf, PathBuf) {
    let folder =
        std::env::temp_dir().join(format!("wayline-streets-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    let basemap = folder.join("map.pmtiles");
    let bounds = [-124.0, 49.0, -122.0, 50.0];
    wayline_basemap::fixture::write_tiles(&basemap, bounds, &[(AT.0, AT.1, &basemap_tile())])
        .expect("a basemap");
    let markings = folder.join("street-markings");
    fs::create_dir_all(&markings).expect("a folder");
    (basemap, markings)
}

fn unpacked(tiles: &StreetTiles, (x, y): (u32, u32)) -> Vec<u8> {
    let packed = tiles.tile(x, y).expect("a tile");
    let mut plain = Vec::new();
    std::io::copy(&mut flate2::read::GzDecoder::new(&packed[..]), &mut plain).expect("gzip");
    plain
}

#[test]
fn a_tile_is_worked_out_from_the_archive_with_nothing_prepared() {
    let (basemap, markings) = files("archive");
    let tiles = StreetTiles::open(&basemap, Some(&markings)).expect("the streets");
    let frame = Frame::new(TILE.0, TILE.1);
    let mut ways = Ways::default();
    read(&mut ways, frame, &basemap_tile(), AT.0, AT.1).expect("the streets");
    let straight = write(&shapes(&ways), frame);
    assert!(straight.windows(8).any(|name| name == b"sidewalk"));
    assert!(tiles.kept(TILE.0, TILE.1).is_none());
    assert_eq!(unpacked(&tiles, TILE), straight);
    assert!(tiles.kept(TILE.0, TILE.1).is_some());
    // Where the map has nothing, neither do the streets.
    assert!(unpacked(&tiles, (TILE.0 + 40, TILE.1)).is_empty());
}

#[test]
fn street_markings_say_what_a_sidewalk_is_made_of_and_change_the_version() {
    let (basemap, markings) = files("markings");
    let before = StreetTiles::open(&basemap, Some(&markings)).expect("the streets");
    assert_eq!(
        before.version(),
        StreetTiles::open(&basemap, Some(&markings))
            .expect("the same streets")
            .version()
    );
    let across = f64::from(1_u32 << 15);
    let lon = |x: f64| ((f64::from(AT.0) + x / 4096.0) / across - 0.5) * 360.0;
    let north = std::f64::consts::PI * (1.0 - 2.0 * (f64::from(AT.1) + 980.0 / 4096.0) / across);
    let lat = north.sinh().atan().to_degrees();
    let cell = |x: f64| {
        #[allow(clippy::cast_possible_truncation, reason = "a grid cell")]
        let at = (x / 0.05).floor() as i64;
        at
    };
    let line = format!("[[{},{lat}],[{},{lat}]]", lon(0.0), lon(4096.0));
    // What isn't known, such as a marking a later data build adds, is left out.
    let text = format!(
        r#"{{"features":[{{"properties":{{"marking":"new"}}}},{{"properties":{{"marking":"path","path":"sidewalk","surface":"brick"}},"geometry":{{"type":"LineString","coordinates":{line}}}}}]}}"#
    );
    for x in cell(lon(0.0))..=cell(lon(4096.0)) {
        fs::write(markings.join(format!("{x}_{}.json", cell(lat))), &text).expect("a cell");
    }
    fs::write(markings.join("cells.json"), r#"{"size":0.05,"cells":[]}"#).expect("the list");
    let after = StreetTiles::open(&basemap, Some(&markings)).expect("the streets");
    assert_ne!(before.version(), after.version());
    let brick = |tiles: &StreetTiles| {
        unpacked(tiles, TILE)
            .windows(5)
            .any(|word| word == b"brick")
    };
    assert!(!brick(&before));
    assert!(brick(&after));
}

#[test]
fn every_part_of_how_streets_are_worked_out_counts_towards_the_version() {
    let sources = fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/src")).expect("the sources");
    for source in sources {
        let path = source.expect("a file").path();
        if !path.to_string_lossy().contains("tests") {
            let text = fs::read_to_string(&path).expect("a source");
            assert!(
                HOW.contains(&text.as_str()),
                "{} isn't in HOW",
                path.display()
            );
        }
    }
}
