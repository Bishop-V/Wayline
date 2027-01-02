//! The `main-roads` stage: motorways, trunk roads and primary roads for the zoomed-out map, as
//! a small PMTiles archive the web app draws in place of the basemap's main roads below
//! `overviewHighwayZoom` (`src/map-style.ts`).
//!
//! It follows the previous Node implementation: motorways and trunk roads
//! from zoom 3, primary roads from 7, up to zoom 8, in a `roads` layer with the basemap's
//! `kind` and `kind_detail`. The basemap numbers no road below zoom 7, so the zoom 6 tiles also
//! hold a `shields` layer: the numbered motorways and trunk roads with their `shield_text` and
//! `kind`. Ways of one class that share an end are joined first, so a highway
//! split into hundreds of ways simplifies as a few long lines. It reads the extract itself, so
//! no outside program is needed.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use osmpbf::{Element, ElementReader};

use crate::{
    fetch::download_cached,
    stage::{Context, RemoveFileOnDrop, Stage, write_atomically},
    tiles::{
        ArchiveInfo, EXTENT, LineFeature, Tile, clip_line, encode_line_tile, gzip, js_round,
        lat_of, lon_of, project, read_pmtiles_header, simplify, write_pmtiles,
    },
};

/// Where the archive goes, inside the work folder. Files under `site/` are served beside the
/// web app, at the same path under its root.
pub const MAIN_ROADS_FILE: &str = "site/maps/main-roads.pmtiles";
/// Where the stage records its configured source, so changing it triggers a rebuild.
const SOURCE_RECORD_FILE: &str = "main-roads-source.json";
/// Folder where a remote main-roads source is downloaded.
const INPUT_FOLDER: &str = "main-roads-input";

/// The road classes, bigger ones first, with the zoom each appears from. They are OpenStreetMap
/// highway values, but for `primary_street`, a primary road that carries no route number.
pub const MAIN_ROAD_CLASSES: [(&str, u8); 4] = [
    ("motorway", 3),
    ("trunk", 3),
    ("primary", 7),
    ("primary_street", 7),
];
/// The one zoom whose tiles carry route numbers.
const SHIELD_ZOOM: u8 = 6;
const PRIMARY: usize = 2;
const PRIMARY_STREET: usize = 3;
/// The archive's zooms.
pub const MIN_ZOOM: u8 = 3;
/// The archive's highest zoom; the map scales it up from there.
pub const MAX_ZOOM: u8 = 8;
/// Lines continue this far past each tile edge, in tile units, so joins and round caps don't
/// show at the seams.
const BUFFER: f64 = 64.0;
/// Douglas-Peucker tolerance in screen pixels at each zoom.
const TOLERANCE_PIXELS: f64 = 0.6;

/// Builds the main roads archive from `data.extract`, or from a separate `.osm.pbf` or
/// `.pmtiles` source.
#[derive(Debug, Clone, Default)]
pub struct MainRoads {
    source: Option<String>,
}

impl MainRoads {
    /// Builds `main-roads` from the sync's extract.
    pub const FROM_EXTRACT: Self = Self { source: None };

    /// Builds `main-roads` from a separate `.osm.pbf` extract or pre-built `.pmtiles` archive.
    pub fn with_source(source: String) -> Self {
        Self {
            source: Some(source),
        }
    }

    fn is_archive(source: &str) -> bool {
        let without_fragment = source.split('#').next().unwrap_or(source);
        let without_query = without_fragment
            .split('?')
            .next()
            .unwrap_or(without_fragment);
        without_query
            .rsplit_once('.')
            .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("pmtiles"))
    }

    fn remote_file_name(source: &str) -> &'static str {
        if Self::is_archive(source) {
            "main-roads.pmtiles"
        } else {
            "main-roads.osm.pbf"
        }
    }

    fn resolved_source(&self, context: &Context) -> PathBuf {
        match &self.source {
            None => context.extract.clone(),
            Some(src) if src.starts_with("https://") => context
                .work_file(INPUT_FOLDER)
                .join(Self::remote_file_name(src)),
            Some(src) => PathBuf::from(src),
        }
    }
}

impl Stage for MainRoads {
    fn name(&self) -> &'static str {
        "main-roads"
    }

    fn version(&self) -> u32 {
        3
    }

    fn prepare(&self, context: &Context) -> anyhow::Result<()> {
        let Some(src) = &self.source else {
            return Ok(());
        };
        if src.starts_with("https://") {
            let folder = context.work_file(INPUT_FOLDER);
            download_cached(src, &folder, Self::remote_file_name(src), "source.json")?;
        }
        let path = context.work_file(SOURCE_RECORD_FILE);
        let text = serde_json::to_vec_pretty(&serde_json::json!({ "source": src }))?;
        if fs::read(&path).ok().as_deref() != Some(text.as_slice()) {
            fs::create_dir_all(&context.work)?;
            write_atomically(&path, |part| {
                fs::write(part, &text)?;
                Ok(())
            })?;
        }
        Ok(())
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        match &self.source {
            None => vec![context.extract.clone()],
            Some(_) => vec![
                context.work_file(SOURCE_RECORD_FILE),
                self.resolved_source(context),
            ],
        }
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(MAIN_ROADS_FILE)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let input = self.resolved_source(context);
        let output = context.work_file(MAIN_ROADS_FILE);
        if self.source.as_deref().is_some_and(Self::is_archive) {
            copy_archive(&input, &output)?;
            return Ok(());
        }
        let (ways, numbered) = read_ways(&input)?;
        let routes: Vec<Route> = numbered
            .iter()
            .map(|((class, number), ways)| Route {
                class: *class,
                number: number.clone(),
                lines: join_ways(ways),
            })
            .collect();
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
        let (tiles, bytes) = write_main_roads(&lines, &routes, &output)?;
        tracing::info!(tiles, bytes, "wrote the main roads");
        Ok(())
    }
}

fn copy_archive(source: &Path, output: &Path) -> anyhow::Result<()> {
    let header = read_pmtiles_header(source)?;
    let folder = output.parent().context("main-roads output has no folder")?;
    fs::create_dir_all(folder).with_context(|| format!("creating {}", folder.display()))?;
    let mut part = output.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    let _ = fs::remove_file(&part);
    let _ = fs::remove_file(output);
    let mut cleanup = RemoveFileOnDrop::new(part.clone());
    if fs::hard_link(source, output).is_err() {
        fs::copy(source, &part)
            .with_context(|| format!("copying {} to {}", source.display(), part.display()))?;
        fs::File::open(&part)
            .and_then(|file| file.sync_all())
            .with_context(|| format!("flushing {}", part.display()))?;
        fs::rename(&part, output)
            .with_context(|| format!("moving {} into place", output.display()))?;
    }
    cleanup.disarm();
    tracing::info!(
        source = %source.display(),
        min_zoom = header.min_zoom,
        max_zoom = header.max_zoom,
        bytes = fs::metadata(output).map(|meta| meta.len()).unwrap_or(0),
        "copied the main roads archive"
    );
    Ok(())
}

/// A way as longitude, latitude pairs in single precision, as the Node script kept them: far
/// less memory, and still within a metre or two, much finer than zoom 8 shows.
pub type PackedLine = Vec<f32>;

/// The number a highway's shield shows, from its `ref`: "2" of "2;201", "95" of "I 95".
#[must_use]
pub fn shield(reference: &str) -> Option<&str> {
    let first = reference.split(';').next()?.trim();
    let number = first.rsplit([' ', '-']).next()?;
    (number.len() <= 4 && number.starts_with(|c: char| c.is_ascii_digit())).then_some(number)
}

/// The motorway and trunk ways of each class and route number.
type Numbered = BTreeMap<(usize, String), Vec<PackedLine>>;

/// The ways of each class, in `MAIN_ROAD_CLASSES` order, as the Node script's Osmium export
/// gave them: closed ways included, `area=yes` left out, repeated points dropped, and ways with
/// a node missing from the extract skipped.
/// Motorways and trunk roads with a route number come a second time, by that number.
fn read_ways(extract: &std::path::Path) -> anyhow::Result<([Vec<PackedLine>; 4], Numbered)> {
    let class_of = |highway: &str| {
        MAIN_ROAD_CLASSES
            .iter()
            .position(|(name, _)| *name == highway)
    };
    let mut ways: Vec<(usize, Option<String>, Vec<i64>)> = Vec::new();
    ElementReader::from_path(extract)
        .with_context(|| format!("opening {}", extract.display()))?
        .for_each(|element| {
            if let Element::Way(way) = element {
                let mut class = None;
                let mut area = false;
                let mut reference = None;
                for (key, value) in way.tags() {
                    match key {
                        "highway" => class = class_of(value),
                        "area" => area = value == "yes",
                        "ref" => reference = Some(value).filter(|value| !value.trim().is_empty()),
                        _ => {}
                    }
                }
                if class == Some(PRIMARY) && reference.is_none() {
                    class = Some(PRIMARY_STREET);
                }
                if let Some(class) = class
                    && !area
                {
                    let number = reference.filter(|_| class < PRIMARY).and_then(shield);
                    ways.push((class, number.map(str::to_owned), way.refs().collect()));
                }
            }
        })
        .context("reading the extract's roads")?;

    let wanted: HashSet<i64> = ways
        .iter()
        .flat_map(|(_, _, refs)| refs.iter().copied())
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

    let mut classes: [Vec<PackedLine>; 4] = Default::default();
    let mut numbered = Numbered::new();
    let mut incomplete = 0_usize;
    'ways: for (class, number, refs) in ways {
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
            let packed: PackedLine = line
                .iter()
                .flat_map(|(lon, lat)| [*lon as f32, *lat as f32])
                .collect();
            if let Some(number) = number {
                numbered
                    .entry((class, number))
                    .or_default()
                    .push(packed.clone());
            }
            classes[class].push(packed);
        }
    }
    if incomplete > 0 {
        tracing::info!(
            ways = incomplete,
            "left out roads with nodes outside the extract"
        );
    }
    Ok((classes, numbered))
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

/// The `kind` the basemap gives a class.
fn kind_of(class: usize) -> &'static str {
    if MAIN_ROAD_CLASSES[class].0 == "motorway" {
        "highway"
    } else {
        "major_road"
    }
}

/// One tile's `roads` layer: a multi-line feature per class.
pub fn encode_roads(classes: &[(usize, TileLines)]) -> Vec<u8> {
    let mut classes: Vec<&(usize, TileLines)> = classes.iter().collect();
    // The map draws them in this order, so the bigger roads lie on top.
    classes.sort_by_key(|(class, _)| std::cmp::Reverse(*class));
    let features: Vec<LineFeature> = classes
        .iter()
        .map(|(class, lines)| {
            let name = MAIN_ROAD_CLASSES[*class].0;
            LineFeature {
                values: vec![kind_of(*class).to_owned(), name.to_owned()],
                lines: lines.clone(),
            }
        })
        .collect();
    encode_line_tile("roads", &["kind", "kind_detail"], &features)
}

/// The projected lines of one route number on roads of one class.
#[derive(Debug)]
pub struct Route {
    /// The class's index in `MAIN_ROAD_CLASSES`.
    pub class: usize,
    pub number: String,
    pub lines: Vec<Vec<f64>>,
}

/// Each tile's `shields` layer at `SHIELD_ZOOM`: a multi-line feature per route.
#[must_use]
pub fn shield_layers(routes: &[Route]) -> HashMap<(u32, u32), Vec<u8>> {
    let mut features: HashMap<(u32, u32), Vec<LineFeature>> = HashMap::new();
    for route in routes {
        // Tiled as motorways are, which every zoom of the archive holds.
        for (key, classes) in tiles_at_zoom(std::slice::from_ref(&route.lines), SHIELD_ZOOM) {
            features
                .entry(key)
                .or_default()
                .extend(classes.into_iter().map(|(_, lines)| LineFeature {
                    values: vec![route.number.clone(), kind_of(route.class).to_owned()],
                    lines,
                }));
        }
    }
    features
        .into_iter()
        .map(|(key, features)| {
            let layer = encode_line_tile("shields", &["shield_text", "kind"], &features);
            (key, layer)
        })
        .collect()
}

/// Writes the archive from projected lines, one list per class. Gives the number of tiles and
/// the archive's size.
pub fn write_main_roads(
    lines: &[Vec<Vec<f64>>],
    routes: &[Route],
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
    let mut shields = shield_layers(routes);
    for zoom in MIN_ZOOM..=MAX_ZOOM {
        for ((x, y), classes) in tiles_at_zoom(lines, zoom) {
            let mut data = encode_roads(&classes);
            // A vector tile is its layers one after another.
            if zoom == SHIELD_ZOOM {
                data.extend(shields.remove(&(x, y)).unwrap_or_default());
            }
            tiles.push(Tile {
                z: zoom,
                x,
                y,
                data: gzip(&data)?,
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
                }, {
                    "id": "shields",
                    "minzoom": SHIELD_ZOOM,
                    "maxzoom": SHIELD_ZOOM,
                    "fields": { "shield_text": "String", "kind": "String" },
                }],
            }),
        },
    )
}
