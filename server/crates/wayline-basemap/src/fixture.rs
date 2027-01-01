//! Small basemap archives for tests, behind the `fixture` feature.

use std::{collections::BTreeMap, path::Path};

use crate::{PLACE_ZOOM, tile_at, tile_id};

/// A place to put on the map.
#[derive(Debug, Clone, Copy)]
pub struct Point<'a> {
    /// Its OpenStreetMap node number.
    pub node: u64,
    /// Its name.
    pub name: &'a str,
    /// Its kind.
    pub kind: &'a str,
    /// Longitude.
    pub lon: f64,
    /// Latitude.
    pub lat: f64,
}

fn varint(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push(u8::try_from(value & 0x7f).unwrap_or_default() | 0x80);
        value >>= 7;
    }
    out.push(u8::try_from(value).unwrap_or_default());
}

fn bytes_field(out: &mut Vec<u8>, number: u64, bytes: &[u8]) {
    varint(out, (number << 3) | 2);
    varint(out, bytes.len() as u64);
    out.extend_from_slice(bytes);
}

fn number_field(out: &mut Vec<u8>, number: u64, value: u64) {
    varint(out, number << 3);
    varint(out, value);
}

/// A tile with a `pois` layer of points, given in tile units.
fn tile(points: &[(Point<'_>, u64, u64)]) -> Vec<u8> {
    let mut layer = Vec::new();
    bytes_field(&mut layer, 1, b"pois");
    let mut values: Vec<&str> = Vec::new();
    for (point, x, y) in points {
        let mut tags = Vec::new();
        for (key, value) in [(0_u64, point.name), (1, point.kind)] {
            varint(&mut tags, key);
            varint(&mut tags, values.len() as u64);
            values.push(value);
        }
        let mut geometry = Vec::new();
        for value in [9, x * 2, y * 2] {
            varint(&mut geometry, value);
        }
        let mut feature = Vec::new();
        number_field(&mut feature, 1, (1 << 44) | point.node);
        bytes_field(&mut feature, 2, &tags);
        number_field(&mut feature, 3, 1);
        bytes_field(&mut feature, 4, &geometry);
        bytes_field(&mut layer, 2, &feature);
    }
    for key in ["name", "kind"] {
        bytes_field(&mut layer, 3, key.as_bytes());
    }
    for value in values {
        let mut message = Vec::new();
        bytes_field(&mut message, 1, value.as_bytes());
        bytes_field(&mut layer, 4, &message);
    }
    number_field(&mut layer, 5, 4096);
    let mut tile = Vec::new();
    bytes_field(&mut tile, 3, &layer);
    tile
}

/// Writes an uncompressed archive of these places covering `bounds`.
pub fn write(path: &Path, bounds: [f64; 4], points: &[Point<'_>]) -> std::io::Result<()> {
    let size = f64::from(1_u32 << PLACE_ZOOM);
    let mut tiles: BTreeMap<u64, Vec<(Point<'_>, u64, u64)>> = BTreeMap::new();
    for point in points {
        let (x, y) = tile_at(PLACE_ZOOM, point.lon, point.lat);
        let sin = point.lat.to_radians().sin();
        let fx = (point.lon / 360.0 + 0.5) * size - f64::from(x);
        let fy = (0.5 - ((1.0 + sin) / (1.0 - sin)).ln() / (4.0 * std::f64::consts::PI)) * size
            - f64::from(y);
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "within the tile"
        )]
        let units = |part: f64| (part * 4096.0).clamp(0.0, 4095.0) as u64;
        tiles
            .entry(tile_id(PLACE_ZOOM, x, y))
            .or_default()
            .push((*point, units(fx), units(fy)));
    }
    let tiles = tiles.iter().map(|(id, points)| (*id, tile(points)));
    write_ids(path, bounds, tiles.collect())
}

/// Writes an uncompressed archive of these tiles at zoom 15, each with its column and row.
///
/// # Errors
///
/// When the file can't be written.
pub fn write_tiles(
    path: &Path,
    bounds: [f64; 4],
    tiles: &[(u32, u32, &[u8])],
) -> std::io::Result<()> {
    let tiles = tiles
        .iter()
        .map(|(x, y, tile)| (tile_id(PLACE_ZOOM, *x, *y), tile.to_vec()));
    write_ids(path, bounds, tiles.collect())
}

fn write_ids(path: &Path, bounds: [f64; 4], tiles: BTreeMap<u64, Vec<u8>>) -> std::io::Result<()> {
    let mut data = Vec::new();
    let mut entries = Vec::new();
    for (id, bytes) in tiles {
        entries.push((id, data.len() as u64, bytes.len() as u64));
        data.extend(bytes);
    }
    let mut root = Vec::new();
    varint(&mut root, entries.len() as u64);
    let mut last = 0;
    for (id, ..) in &entries {
        varint(&mut root, id - last);
        last = *id;
    }
    for _ in &entries {
        varint(&mut root, 1);
    }
    for (.., length) in &entries {
        varint(&mut root, *length);
    }
    for (_, offset, _) in &entries {
        varint(&mut root, offset + 1);
    }
    let mut archive = b"PMTiles\x03".to_vec();
    let root_at = 127;
    let data_at = root_at + root.len() as u64;
    for value in [
        root_at,
        root.len() as u64,
        0,
        0,
        0,
        0,
        data_at,
        data.len() as u64,
        0,
        0,
        0,
    ] {
        archive.extend(value.to_le_bytes());
    }
    archive.extend([1, 1, 1, 1, 0, PLACE_ZOOM]);
    for degrees in bounds {
        #[allow(clippy::cast_possible_truncation, reason = "degrees times 1e7 fit")]
        archive.extend(((degrees * 1e7) as i32).to_le_bytes());
    }
    archive.resize(127, 0);
    archive.extend(root);
    archive.extend(data);
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    std::fs::write(path, archive)
}

/// Writes an archive with an empty tile in each of these columns and rows at `zoom`.
///
/// # Errors
///
/// When the file can't be written.
pub fn write_cells(
    path: &Path,
    bounds: [f64; 4],
    zoom: u8,
    cells: &[(u32, u32)],
) -> std::io::Result<()> {
    let tiles = cells.iter().map(|(x, y)| (tile_id(zoom, *x, *y), vec![0]));
    write_ids(path, bounds, tiles.collect())
}

/// Writes an archive whose metadata lists only these layers, with no tiles.
///
/// # Errors
///
/// When the file can't be written.
pub fn write_layers(path: &Path, bounds: [f64; 4], layers: &[&str]) -> std::io::Result<()> {
    write(path, bounds, &[])?;
    let mut archive = std::fs::read(path)?;
    let listed: Vec<String> = layers
        .iter()
        .map(|layer| format!(r#"{{"id":"{layer}"}}"#))
        .collect();
    let metadata = format!(r#"{{"vector_layers":[{}]}}"#, listed.join(","));
    for (at, value) in [(24, archive.len()), (32, metadata.len())] {
        archive[at..at + 8].copy_from_slice(&(value as u64).to_le_bytes());
    }
    archive.extend(metadata.into_bytes());
    std::fs::write(path, archive)
}
