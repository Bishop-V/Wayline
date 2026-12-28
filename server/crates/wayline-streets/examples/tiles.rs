//! Writes street tiles from basemap tiles on disk, and says how long each took and how big it is.
//!
//! `cargo run --release -p wayline-streets --example tiles -- basemap/ out/ [markings.json]`:
//! `basemap/` holds unpacked tiles named `15-x-y.mvt`; every tile whose surroundings are there is
//! written to `out/16/x/y.pbf`. `markings.json` is a list of features from the street markings.

use std::{collections::HashMap, fs, io::Write as _, path::Path, time::Instant};

use wayline_streets::{
    Crossing, Line, Ways, shapes,
    tile::{Frame, read, write},
};

#[allow(clippy::print_stdout, reason = "a program that reports")]
fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut basemap = HashMap::new();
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
    let world = |point: &serde_json::Value| {
        let (lon, lat) = (
            point[0].as_f64().unwrap_or_default(),
            point[1].as_f64().unwrap_or_default().to_radians(),
        );
        [
            lon / 360.0 + 0.5,
            0.5 - lat.tan().asinh() / std::f64::consts::TAU,
        ]
    };
    let mut done: Vec<(f64, usize, usize)> = Vec::new();
    for (x, y) in basemap.keys() {
        for (x, y) in [0, 1, 2, 3].map(|k| (x * 2 + k % 2, y * 2 + k / 2)) {
            let frame = Frame::new(x, y);
            if frame.sources().iter().any(|t| !basemap.contains_key(t)) {
                continue;
            }
            let start = Instant::now();
            let mut ways = Ways::default();
            for (tx, ty) in frame.sources() {
                read(&mut ways, frame, &basemap[&(tx, ty)], tx, ty)?;
            }
            for feature in &marked {
                let line: Line = feature["geometry"]["coordinates"]
                    .as_array()
                    .map(|all| all.iter().map(|p| frame.metres(world(p))).collect())
                    .unwrap_or_default();
                if !line.iter().any(|[x, y]| x.abs().max(y.abs()) < 320.0) {
                    continue;
                }
                match feature["properties"]["marking"].as_str() {
                    Some("sidewalk") => ways.sidewalks.push(line),
                    Some(kind) if kind.starts_with("crossing") => ways.crossings.push(Crossing {
                        line,
                        style: feature["properties"]["style"].as_str().map(str::to_owned),
                    }),
                    _ => {}
                }
            }
            let bytes = write(&shapes(&ways), frame);
            let took = start.elapsed().as_secs_f64() * 1000.0;
            let mut packed = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::new(6));
            packed.write_all(&bytes)?;
            done.push((took, bytes.len(), packed.finish()?.len()));
            let folder = Path::new(&args[1]).join(format!("16/{x}"));
            fs::create_dir_all(&folder)?;
            fs::write(folder.join(format!("{y}.pbf")), bytes)?;
        }
    }
    done.sort_by(|a, b| a.0.total_cmp(&b.0));
    let (n, whole): (usize, f64) = (done.len(), done.iter().map(|d| d.0).sum());
    println!(
        "{n} tiles, {whole:.0} ms: middle {:.1} ms, slowest {:.1} ms; packed {} KB in all, largest {} KB",
        done[n / 2].0,
        done[n - 1].0,
        done.iter().map(|d| d.2).sum::<usize>() / 1024,
        done.iter().map(|d| d.2).max().unwrap_or_default() / 1024,
    );
    Ok(())
}
