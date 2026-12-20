//! The `main-roads` stage: motorways, trunk roads and primary roads for the zoomed-out map, as
//! a small PMTiles archive the web app draws in place of the basemap's main roads below
//! `overviewHighwayZoom` (`src/map-style.ts`).
//!
//! It follows `scripts/prepare-main-roads.mjs`, which it replaces: motorways and trunk roads
//! from zoom 3, primary roads from 7, up to zoom 8, in a `roads` layer with the basemap's
//! `kind` and `kind_detail`. Ways of one class that share an end are joined first, so a highway
//! split into hundreds of ways simplifies as a few long lines. It reads the extract itself, so
//! no outside program is needed.

use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
};

use anyhow::Context as _;
use osmpbf::{Element, ElementReader};

use crate::{
    stage::{Context, Stage},
    tiles::{
        ArchiveInfo, EXTENT, LineFeature, Tile, clip_line, encode_line_tile, gzip, js_round,
        lat_of, lon_of, project, simplify, write_pmtiles,
    },
};

/// Where the archive goes, inside the work folder. Files under `site/` are served beside the
/// web app, at the same path under its root.
pub const MAIN_ROADS_FILE: &str = "site/maps/main-roads.pmtiles";

/// OpenStreetMap highway values, in drawing order, with the zoom each appears from.
pub const MAIN_ROAD_CLASSES: [(&str, u8); 3] = [("motorway", 3), ("trunk", 3), ("primary", 7)];
/// The archive's zooms.
pub const MIN_ZOOM: u8 = 3;
/// The archive's highest zoom; the map scales it up from there.
pub const MAX_ZOOM: u8 = 8;
/// Lines continue this far past each tile edge, in tile units, so joins and round caps don't
/// show at the seams.
const BUFFER: f64 = 64.0;
/// Douglas-Peucker tolerance in screen pixels at each zoom.
const TOLERANCE_PIXELS: f64 = 0.6;

/// Builds the main roads archive.
#[derive(Debug, Clone, Copy)]
pub struct MainRoads;

impl Stage for MainRoads {
    fn name(&self) -> &'static str {
        "main-roads"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(MAIN_ROADS_FILE)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let ways = read_ways(&context.extract)?;
        let mut lines = Vec::new();
        for (index, (name, _)) in MAIN_ROAD_CLASSES.iter().enumerate() {
            let joined = join_ways(&ways[index]);
            tracing::info!(
                class = name,
                ways = ways[index].len(),
                lines = joined.len(),
                "joined ways"
            );
            lines.push(joined);
        }
        let (tiles, bytes) = write_main_roads(&lines, &context.work_file(MAIN_ROADS_FILE))?;
        tracing::info!(tiles, bytes, "wrote the main roads");
        Ok(())
    }
}

/// A way as longitude, latitude pairs in single precision, as the Node script kept them: far
/// less memory, and still within a metre or two, much finer than zoom 8 shows.
pub type PackedLine = Vec<f32>;

/// The ways of each class, in `MAIN_ROAD_CLASSES` order, as the Node script's Osmium export
/// gave them: closed ways included, `area=yes` left out, repeated points dropped, and ways with
/// a node missing from the extract skipped.
fn read_ways(extract: &std::path::Path) -> anyhow::Result<[Vec<PackedLine>; 3]> {
    let class_of = |highway: &str| {
        MAIN_ROAD_CLASSES
            .iter()
            .position(|(name, _)| *name == highway)
    };
    let mut ways: Vec<(usize, Vec<i64>)> = Vec::new();
    ElementReader::from_path(extract)
        .with_context(|| format!("opening {}", extract.display()))?
        .for_each(|element| {
            if let Element::Way(way) = element {
                let mut class = None;
                let mut area = false;
                for (key, value) in way.tags() {
                    match key {
                        "highway" => class = class_of(value),
                        "area" => area = value == "yes",
                        _ => {}
                    }
                }
                if let Some(class) = class
                    && !area
                {
                    ways.push((class, way.refs().collect()));
                }
            }
        })
        .context("reading the extract's roads")?;

    let wanted: HashSet<i64> = ways
        .iter()
        .flat_map(|(_, refs)| refs.iter().copied())
        .collect();
    let mut positions: HashMap<i64, (f64, f64)> = HashMap::with_capacity(wanted.len());
    ElementReader::from_path(extract)
        .with_context(|| format!("opening {}", extract.display()))?
        .for_each(|element| match element {
            Element::Node(node) if wanted.contains(&node.id()) => {
                positions.insert(node.id(), (node.lon(), node.lat()));
            }
            Element::DenseNode(node) if wanted.contains(&node.id()) => {
                positions.insert(node.id(), (node.lon(), node.lat()));
            }
            _ => {}
        })
        .context("reading the extract's road nodes")?;

    let mut classes: [Vec<PackedLine>; 3] = Default::default();
    let mut incomplete = 0_usize;
    'ways: for (class, refs) in ways {
        let mut line: Vec<(f64, f64)> = Vec::with_capacity(refs.len());
        for id in refs {
            let Some(&point) = positions.get(&id) else {
                incomplete += 1;
                continue 'ways;
            };
            if line.last() != Some(&point) {
                line.push(point);
            }
        }
        if line.len() >= 2 {
            #[allow(
                clippy::cast_possible_truncation,
                reason = "single precision on purpose"
            )]
            classes[class].push(
                line.iter()
                    .flat_map(|(lon, lat)| [*lon as f32, *lat as f32])
                    .collect(),
            );
        }
    }
    if incomplete > 0 {
        tracing::info!(
            ways = incomplete,
            "left out roads with nodes outside the extract"
        );
    }
    Ok(classes)
}

/// Joins lines (longitude, latitude pairs) that share an end into longer lines, in either
/// direction, and projects them. Gives x, y pairs in Web Mercator from 0 to 1.
pub fn join_ways(lines: &[PackedLine]) -> Vec<Vec<f64>> {
    let first = |line: &PackedLine| (line[0].to_bits(), line[1].to_bits());
    let last = |line: &PackedLine| {
        let n = line.len();
        (line[n - 2].to_bits(), line[n - 1].to_bits())
    };
    let mut ends: HashMap<(u32, u32), Vec<usize>> = HashMap::new();
    for (index, line) in lines.iter().enumerate() {
        ends.entry(first(line)).or_default().push(index);
        ends.entry(last(line)).or_default().push(index);
    }
    let mut used = vec![false; lines.len()];
    // The unused way that starts or ends at `key`, and whether it runs away from that point.
    let next = |key: (u32, u32), used: &mut Vec<bool>| -> Option<(usize, bool)> {
        let index = *ends
            .get(&key)?
            .iter()
            .find(|candidate| !used[**candidate])?;
        used[index] = true;
        Some((index, first(&lines[index]) == key))
    };
    let mut joined = Vec::new();
    for start in 0..lines.len() {
        if used[start] {
            continue;
        }
        used[start] = true;
        let mut after = Vec::new();
        let mut tail = last(&lines[start]);
        while let Some((index, forward)) = next(tail, &mut used) {
            after.push((index, forward));
            tail = if forward {
                last(&lines[index])
            } else {
                first(&lines[index])
            };
        }
        let mut before = Vec::new();
        let mut head = first(&lines[start]);
        while let Some((index, forward)) = next(head, &mut used) {
            // Walking backwards, so this way runs towards the head when it ends there.
            before.push((index, !forward));
            head = if forward {
                last(&lines[index])
            } else {
                first(&lines[index])
            };
        }
        before.reverse();
        let parts: Vec<(usize, bool)> = before
            .into_iter()
            .chain([(start, true)])
            .chain(after)
            .collect();
        let mut projected = Vec::new();
        for (part, (index, forward)) in parts.iter().enumerate() {
            let line = &lines[*index];
            let points = line.len() / 2;
            for step in usize::from(part > 0)..points {
                let point = if *forward { step } else { points - 1 - step };
                let (x, y) = project(f64::from(line[point * 2]), f64::from(line[point * 2 + 1]));
                projected.extend([x, y]);
            }
        }
        joined.push(projected);
    }
    joined
}

/// Lines in tile units, each at least two points.
pub type TileLines = Vec<Vec<[i32; 2]>>;

/// The lines of each class in one tile, by class index, in class order.
pub type TileClasses = Vec<(usize, TileLines)>;

/// The tiles of one zoom: for each tile, the lines of each class in tile units.
pub fn tiles_at_zoom(lines: &[Vec<Vec<f64>>], zoom: u8) -> HashMap<(u32, u32), TileClasses> {
    let scale = f64::from(1_u32 << zoom);
    let tolerance = TOLERANCE_PIXELS / (256.0 * scale);
    let margin = BUFFER / f64::from(EXTENT);
    let extent = f64::from(EXTENT);
    let mut tiles: HashMap<(u32, u32), TileClasses> = HashMap::new();
    for (class, (_, min_zoom)) in MAIN_ROAD_CLASSES.iter().enumerate() {
        if zoom < *min_zoom {
            continue;
        }
        for line in lines.get(class).into_iter().flatten() {
            let scaled: Vec<f64> = simplify(line, tolerance)
                .iter()
                .map(|v| v * scale)
                .collect();
            // The tiles any segment touches, buffer included, in the order the Node script
            // found them.
            let mut touched: Vec<(i64, i64)> = Vec::new();
            let mut seen = HashSet::new();
            let mut index = 0;
            while index + 3 < scaled.len() {
                let (ax, ay, bx, by) = (
                    scaled[index],
                    scaled[index + 1],
                    scaled[index + 2],
                    scaled[index + 3],
                );
                index += 2;
                #[allow(clippy::cast_possible_truncation, reason = "tile numbers")]
                let (min_x, max_x, min_y, max_y) = (
                    (ax.min(bx) - margin).floor() as i64,
                    (ax.max(bx) + margin).floor() as i64,
                    (ay.min(by) - margin).floor() as i64,
                    (ay.max(by) + margin).floor() as i64,
                );
                #[allow(clippy::cast_possible_truncation, reason = "the scale fits")]
                let top = scale as i64 - 1;
                for x in min_x..=max_x {
                    for y in min_y.max(0)..=max_y.min(top) {
                        if seen.insert((x, y)) {
                            touched.push((x, y));
                        }
                    }
                }
            }
            for (x, y) in touched {
                #[allow(clippy::cast_precision_loss, reason = "tile numbers are small")]
                let local: Vec<f64> = scaled
                    .iter()
                    .enumerate()
                    .map(|(i, v)| (v - if i % 2 == 1 { y as f64 } else { x as f64 }) * extent)
                    .collect();
                let pieces: TileLines = clip_line(&local, -BUFFER, extent + BUFFER)
                    .into_iter()
                    .map(|piece| {
                        let mut points: Vec<[i32; 2]> = Vec::new();
                        for [px, py] in piece {
                            #[allow(clippy::cast_possible_truncation, reason = "tile units")]
                            let point = [js_round(px) as i32, js_round(py) as i32];
                            if points.last() != Some(&point) {
                                points.push(point);
                            }
                        }
                        points
                    })
                    .filter(|piece| piece.len() >= 2)
                    .collect();
                if pieces.is_empty() {
                    continue;
                }
                // Lines that cross the antimeridian land in the tile on the other side.
                #[allow(
                    clippy::cast_possible_truncation,
                    clippy::cast_sign_loss,
                    reason = "wrapped into range"
                )]
                let key = (x.rem_euclid(scale as i64) as u32, y as u32);
                let classes = tiles.entry(key).or_default();
                match classes.iter_mut().find(|(known, _)| *known == class) {
                    Some((_, list)) => list.extend(pieces),
                    None => classes.push((class, pieces)),
                }
            }
        }
    }
    tiles
}

/// One tile's `roads` layer: a multi-line feature per class.
pub fn encode_roads(classes: &[(usize, TileLines)]) -> Vec<u8> {
    let features: Vec<LineFeature> = classes
        .iter()
        .map(|(class, lines)| {
            let name = MAIN_ROAD_CLASSES[*class].0;
            let kind = if name == "motorway" {
                "highway"
            } else {
                "major_road"
            };
            LineFeature {
                values: vec![kind.to_owned(), name.to_owned()],
                lines: lines.clone(),
            }
        })
        .collect();
    encode_line_tile("roads", &["kind", "kind_detail"], &features)
}

/// Writes the archive from projected lines, one list per class. Gives the number of tiles and
/// the archive's size.
pub fn write_main_roads(
    lines: &[Vec<Vec<f64>>],
    output: &std::path::Path,
) -> anyhow::Result<(usize, u64)> {
    let (mut west, mut east, mut north, mut south) = (1.0_f64, 0.0_f64, 1.0_f64, 0.0_f64);
    for line in lines.iter().flatten() {
        for point in line.chunks_exact(2) {
            west = west.min(point[0]);
            east = east.max(point[0]);
            north = north.min(point[1]);
            south = south.max(point[1]);
        }
    }
    let mut tiles = Vec::new();
    for zoom in MIN_ZOOM..=MAX_ZOOM {
        for ((x, y), classes) in tiles_at_zoom(lines, zoom) {
            tiles.push(Tile {
                z: zoom,
                x,
                y,
                data: gzip(&encode_roads(&classes))?,
            });
        }
    }
    let bounds = if west <= east {
        [lon_of(west), lat_of(south), lon_of(east), lat_of(north)]
    } else {
        [-180.0, -85.0, 180.0, 85.0]
    };
    write_pmtiles(
        output,
        tiles,
        &ArchiveInfo {
            min_zoom: MIN_ZOOM,
            max_zoom: MAX_ZOOM,
            bounds,
            metadata: serde_json::json!({
                "name": "Wayline main roads",
                "attribution": "© OpenStreetMap contributors",
                "vector_layers": [{
                    "id": "roads",
                    "minzoom": MIN_ZOOM,
                    "maxzoom": MAX_ZOOM,
                    "fields": { "kind": "String", "kind_detail": "String" },
                }],
            }),
        },
    )
}
