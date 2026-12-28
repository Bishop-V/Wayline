//! Writes the street tiles of an area, and says how long each took and how big it is.
//!
//! `cargo run --release -p wayline-streets --example tiles -- map.pmtiles street-markings/
//! west,south,east,north out/`: every tile in the box is written to `out/16/x/y.pbf`, unpacked.

use std::{fs, io, path::Path, time::Instant};

use anyhow::Context as _;
use wayline_streets::{StreetTiles, tile::ZOOM};

/// The column and row of the tile a place is in.
#[allow(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "tiles of the world"
)]
fn tile_at(lon: f64, lat: f64) -> (u32, u32) {
    let across = f64::from(1_u32 << ZOOM);
    let down = 0.5 - lat.to_radians().tan().asinh() / std::f64::consts::TAU;
    (
        ((lon / 360.0 + 0.5) * across) as u32,
        (down * across) as u32,
    )
}

#[allow(clippy::print_stdout, reason = "a program that reports")]
fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [basemap, markings, area, out] = &args[..] else {
        anyhow::bail!("tiles map.pmtiles street-markings/ west,south,east,north out/");
    };
    let tiles = StreetTiles::open(Path::new(basemap), Some(Path::new(markings)))?;
    let sides: Vec<f64> = area.split(',').filter_map(|n| n.parse().ok()).collect();
    let [west, south, east, north] = sides[..] else {
        anyhow::bail!("the area is west,south,east,north in degrees");
    };
    let ((left, top), (right, bottom)) = (tile_at(west, north), tile_at(east, south));
    let mut done: Vec<(f64, usize)> = Vec::new();
    for (x, y) in (left..=right).flat_map(|x| (top..=bottom).map(move |y| (x, y))) {
        let start = Instant::now();
        let packed = tiles.tile(x, y)?;
        done.push((start.elapsed().as_secs_f64() * 1000.0, packed.len()));
        let folder = Path::new(out).join(format!("{ZOOM}/{x}"));
        fs::create_dir_all(&folder)?;
        let mut file = fs::File::create(folder.join(format!("{y}.pbf")))?;
        io::copy(&mut flate2::read::GzDecoder::new(&packed[..]), &mut file)?;
    }
    done.sort_by(|a, b| a.0.total_cmp(&b.0));
    let at = |share: usize| done.get(done.len() * share / 100).map_or(0.0, |d| d.0);
    println!(
        "{} tiles: middle {:.1} ms, 95 in 100 under {:.1} ms, slowest {:.1} ms; packed {} KB in all, largest {} KB",
        done.len(),
        at(50),
        at(95),
        done.last().context("no tiles in the area")?.0,
        done.iter().map(|d| d.1).sum::<usize>() / 1024,
        done.iter().map(|d| d.1).max().unwrap_or_default() / 1024,
    );
    Ok(())
}
