//! Writes street tiles from basemap tiles on disk, and says how long each took and how big it is.
//!
//! `cargo run --release -p wayline-streets --example tiles -- basemap/ out/ [markings.json]`:
//! `basemap/` holds unpacked tiles named `15-x-y.mvt`; every tile whose surroundings are there is
//! written to `out/16/x/y.pbf`. `markings.json` is a list of features from the street markings.

use std::{collections::HashMap, fs, io::Write as _, path::Path, time::Instant};

use wayline_streets::{
    Crossing, Line, Point, Walk, Ways, shapes,
    tile::{Frame, read, write},
};

/// A place on the map, in fractions of the world.
fn world(point: &serde_json::Value) -> Point {
    let lon = point[0].as_f64().unwrap_or_default();
    let lat = point[1].as_f64().unwrap_or_default().to_radians();
    [
        lon / 360.0 + 0.5,
        0.5 - lat.tan().asinh() / std::f64::consts::TAU,
    ]
}

/// Adds a feature of the street markings.
fn mark(ways: &mut Ways, frame: Frame, feature: &serde_json::Value) {
    let coordinates = feature["geometry"]["coordinates"].as_array();
    let line: Line = coordinates
        .map(|all| all.iter().map(|p| frame.metres(world(p))).collect())
        .unwrap_or_default();
    if !line.iter().any(|[x, y]| x.abs().max(y.abs()) < 320.0) {
        return;
    }
    let said = |key: &str| feature["properties"][key].as_str().map(str::to_owned);
    match said("marking").as_deref() {
        Some("sidewalk") => ways.sidewalks.push(Walk {
            line,
            surface: said("surface"),
        }),
        Some(kind) if kind.starts_with("crossing") => ways.crossings.push(Crossing {
            line,
            style: said("style"),
        }),
        _ => {}
    }
}

/// Unpacked basemap tiles, by place.
type Basemap = HashMap<(u32, u32), Vec<u8>>;

/// One tile, or nothing when what is around it isn't there.
fn tile(basemap: &Basemap, marked: &[serde_json::Value], x: u32, y: u32) -> Option<Vec<u8>> {
    let frame = Frame::new(x, y);
    let mut ways = Ways::default();
    for (tx, ty) in frame.sources() {
        read(&mut ways, frame, basemap.get(&(tx, ty))?, tx, ty).ok()?;
    }
    marked
        .iter()
        .for_each(|feature| mark(&mut ways, frame, feature));
    Some(write(&shapes(&ways), frame))
}

#[allow(clippy::print_stdout, reason = "a program that reports")]
fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut basemap = Basemap::new();
    for entry in fs::read_dir(&args[0])? {
        let path = entry?.path();
        let name = path.file_stem().unwrap_or_default().to_string_lossy();
        let numbers: Vec<u32> = name.split('-').filter_map(|n| n.parse().ok()).collect();
        basemap.insert((numbers[1], numbers[2]), fs::read(&path)?);
    }
    let marked: Vec<serde_json::Value> = match args.get(2) {
        Some(file) => serde_json::from_slice(&fs::read(file)?)?,
        None => Vec::new(),
    };
    let mut done: Vec<(f64, usize)> = Vec::new();
    let places = basemap
        .keys()
        .flat_map(|(x, y)| [0, 1, 2, 3].map(|k| (x * 2 + k % 2, y * 2 + k / 2)));
    for (x, y) in places {
        let start = Instant::now();
        let Some(bytes) = tile(&basemap, &marked, x, y) else {
            continue;
        };
        let took = start.elapsed().as_secs_f64() * 1000.0;
        let mut packed = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(6));
        packed.write_all(&bytes)?;
        done.push((took, packed.finish()?.len()));
        let folder = Path::new(&args[1]).join(format!("16/{x}"));
        fs::create_dir_all(&folder)?;
        fs::write(folder.join(format!("{y}.pbf")), bytes)?;
    }
    done.sort_by(|a, b| a.0.total_cmp(&b.0));
    let whole: f64 = done.iter().map(|d| d.0).sum();
    let at = |share: usize| done.get(done.len() * share / 100).map_or(0.0, |d| d.0);
    println!(
        "{} tiles, {whole:.0} ms: middle {:.1} ms, 95 in 100 under {:.1} ms, slowest {:.1} ms; packed {} KB in all, largest {} KB",
        done.len(),
        at(50),
        at(95),
        done.last().map_or(0.0, |d| d.0),
        done.iter().map(|d| d.1).sum::<usize>() / 1024,
        done.iter().map(|d| d.1).max().unwrap_or_default() / 1024,
    );
    Ok(())
}
