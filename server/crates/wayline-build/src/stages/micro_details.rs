//! The `micro-details` stage: manhole covers, planters, fountains and bike parking in small
//! `0.05°` grid cells the web map loads close to street level.
//!
//! Each feature carries a compact set of tag-derived properties so the map can draw distinct
//! simple graphics for utility kinds, planter materials and foliage, fountain styles and lighting,
//! and bike parking styles, cover and capacity. Coordinates keep six decimals (~11 cm precision).
//! Each feature is written into every cell that any of its vertices touches, so the loader needs
//! no margin.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use osmpbf::{Element, ElementReader, RelMemberType};

use super::map_details::{Fixed, Member, Polygon, assemble, degrees, line_of, middle};
use crate::{
    stage::{Context, Stage, replace_folder, write_atomically},
    tiles::js_round,
};

/// The folder of grid cells, inside the work folder; served beside the web app at
/// `/maps/micro-details/`.
pub const MICRO_DETAILS_FOLDER: &str = "site/maps/micro-details";

/// Small grid cells in degrees: micro-details show only close to street level.
pub const CELL_SIZE: f64 = 0.05;

const SKIPPED_BIKE_ACCESS: [&str; 2] = ["private", "no"];

/// The grid cell a point is in, named `x_y`.
pub fn cell_of([lon, lat]: [f64; 2]) -> String {
    format!(
        "{}_{}",
        (lon / CELL_SIZE).floor() as i64,
        (lat / CELL_SIZE).floor() as i64
    )
}

/// Rounded to six decimals (~11 cm), keeping close-up placement crisp.
fn round6(value: f64) -> f64 {
    js_round(value * 1e6) / 1e6
}

fn round_point([lon, lat]: [f64; 2]) -> [f64; 2] {
    [round6(lon), round6(lat)]
}

fn number(value: f64) -> String {
    if value == 0.0 {
        "0".to_owned()
    } else {
        format!("{value}")
    }
}

fn point_json([x, y]: [f64; 2]) -> String {
    format!("[{},{}]", number(x), number(y))
}

fn line_json(points: &[[f64; 2]]) -> String {
    let inner: Vec<String> = points.iter().map(|p| point_json(round_point(*p))).collect();
    format!("[{}]", inner.join(","))
}

fn polygon_json(polygon: &Polygon) -> String {
    let rings: Vec<String> = polygon.iter().map(|ring| line_json(ring)).collect();
    format!("[{}]", rings.join(","))
}

fn cells_of_points(points: impl IntoIterator<Item = [f64; 2]>) -> BTreeSet<String> {
    points.into_iter().map(cell_of).collect()
}

fn norm(tags: &BTreeMap<&str, &str>, key: &str) -> String {
    tags.get(key)
        .map(|value| value.trim().to_ascii_lowercase())
        .unwrap_or_default()
}

fn first_token(value: &str) -> &str {
    value
        .split(';')
        .map(str::trim)
        .find(|part| !part.is_empty())
        .unwrap_or("")
}

fn manhole_kind(tags: &BTreeMap<&str, &str>) -> Option<&'static str> {
    for key in ["manhole", "utility", "substance"] {
        let raw = norm(tags, key);
        for token in raw.split(';').map(str::trim) {
            match token {
                "sewer" | "sewage" | "wastewater" => return Some("sewer"),
                "drain" | "rainwater" | "stormwater" | "surface_water" => return Some("drain"),
                "water" | "drinking_water" => return Some("water"),
                "gas" => return Some("gas"),
                "power" | "electricity" | "electric" => return Some("power"),
                "telecom" | "telecommunications" | "telephone" | "fibre" | "fiber" | "cable" => {
                    return Some("telecom");
                }
                "heating" | "district_heating" | "heat" | "steam" => return Some("heating"),
                _ => {}
            }
        }
    }
    None
}

fn manhole_shape(tags: &BTreeMap<&str, &str>) -> Option<&'static str> {
    for key in ["shape", "manhole:shape"] {
        let raw = norm(tags, key);
        if matches!(first_token(&raw), "square" | "rectangle" | "rectangular") {
            return Some("square");
        }
    }
    None
}

fn planter_material(tags: &BTreeMap<&str, &str>) -> Option<&'static str> {
    for key in ["material", "surface"] {
        let raw = norm(tags, key);
        for token in raw.split(';').map(str::trim) {
            match token {
                "wood" | "timber" => return Some("wood"),
                "brick" | "terracotta" | "clay" | "ceramic" => return Some("terracotta"),
                "metal" | "steel" | "iron" | "aluminium" | "aluminum" | "corten" | "bronze"
                | "copper" => return Some("metal"),
                _ => {}
            }
        }
    }
    None
}

fn planter_plant(tags: &BTreeMap<&str, &str>) -> Option<&'static str> {
    let landuse = norm(tags, "landuse");
    let flower = norm(tags, "flower");
    let plant = norm(tags, "plant");
    let planter = norm(tags, "planter");
    if landuse == "flowerbed"
        || (!flower.is_empty() && flower != "no")
        || matches!(first_token(&plant), "flowers" | "flower")
        || first_token(&planter) == "flower"
    {
        return Some("flowers");
    }
    let natural = norm(tags, "natural");
    let trees = norm(tags, "trees");
    let leaf_type = norm(tags, "leaf_type");
    if natural == "tree" || trees == "yes" || first_token(&plant) == "tree" || !leaf_type.is_empty()
    {
        return Some("tree");
    }
    None
}

fn planter_shape(tags: &BTreeMap<&str, &str>) -> Option<&'static str> {
    let shape = norm(tags, "shape");
    if matches!(
        first_token(&shape),
        "square" | "rectangle" | "rectangular" | "box"
    ) || norm(tags, "barrier") == "planter"
    {
        return Some("box");
    }
    None
}

fn fountain_style(tags: &BTreeMap<&str, &str>) -> Option<&'static str> {
    let disused = norm(tags, "disused");
    let fountain = norm(tags, "fountain");
    let status = norm(tags, "operational_status");
    if disused == "yes" || first_token(&fountain) == "dry" || status == "closed" {
        return Some("dry");
    }
    match first_token(&fountain) {
        "splash_pad" | "floor" | "interactive" | "jet" | "ground" | "nozzle" => {
            return Some("splash");
        }
        "tiered" | "decorative" | "monumental" | "sculptural" => return Some("tiered"),
        "wall" => return Some("wall"),
        "drinking" | "bubbler" | "nasone" | "wallace" => return Some("drinking"),
        _ => {}
    }
    if norm(tags, "drinking_water") == "yes" {
        return Some("drinking");
    }
    None
}

fn fountain_shape(
    tags: &BTreeMap<&str, &str>,
    style: Option<&'static str>,
) -> Option<&'static str> {
    if !matches!(style, None | Some("tiered")) {
        return None;
    }
    let shape = norm(tags, "shape");
    if matches!(
        first_token(&shape),
        "square" | "rectangle" | "rectangular" | "octagon" | "octagonal"
    ) {
        return Some("square");
    }
    None
}

fn bike_style(tags: &BTreeMap<&str, &str>) -> Option<&'static str> {
    let bp = norm(tags, "bicycle_parking");
    let token = first_token(&bp);
    if norm(tags, "cargo_bike") == "yes" || matches!(token, "cargo" | "cargo_bike") {
        return Some("cargo");
    }
    match token {
        "wall_loops" | "wave" | "ground_slots" | "handlebar_holder" | "safe_loops" | "rack" => {
            Some("wall_loops")
        }
        "shed" => Some("shed"),
        "lockers" => Some("lockers"),
        "building" => Some("building"),
        "two-tier" | "two_tier" => Some("two_tier"),
        _ => None,
    }
}

fn bike_size(tags: &BTreeMap<&str, &str>) -> Option<&'static str> {
    let capacity: u32 = tags.get("capacity")?.trim().parse().ok()?;
    if capacity >= 30 {
        Some("l")
    } else if capacity >= 10 {
        Some("m")
    } else {
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Kind {
    Manhole {
        kind: Option<&'static str>,
        shape: Option<&'static str>,
    },
    Planter {
        material: Option<&'static str>,
        plant: Option<&'static str>,
        shape: Option<&'static str>,
    },
    Fountain {
        style: Option<&'static str>,
        shape: Option<&'static str>,
        lit: bool,
    },
    BikeParking {
        style: Option<&'static str>,
        covered: bool,
        size: Option<&'static str>,
    },
}

impl Kind {
    fn from_tags(tags: &BTreeMap<&str, &str>, is_point: bool) -> Option<Self> {
        let manhole_tag = norm(tags, "manhole");
        if norm(tags, "man_made") == "manhole" || (!manhole_tag.is_empty() && manhole_tag != "no") {
            return Some(Self::Manhole {
                kind: manhole_kind(tags),
                shape: manhole_shape(tags),
            });
        }
        if norm(tags, "man_made") == "planter" || norm(tags, "barrier") == "planter" {
            return Some(Self::Planter {
                material: planter_material(tags),
                plant: planter_plant(tags),
                shape: is_point.then(|| planter_shape(tags)).flatten(),
            });
        }
        if norm(tags, "amenity") == "fountain" {
            let style = fountain_style(tags);
            let lit = norm(tags, "lit") == "yes" && style != Some("dry");
            return Some(Self::Fountain {
                style,
                shape: is_point.then(|| fountain_shape(tags, style)).flatten(),
                lit,
            });
        }
        if norm(tags, "amenity") == "bicycle_parking" {
            let access = norm(tags, "access");
            if SKIPPED_BIKE_ACCESS.contains(&first_token(&access)) {
                return None;
            }
            let style = bike_style(tags);
            let enclosed = matches!(style, Some("shed" | "lockers" | "building"));
            let covered = norm(tags, "covered") == "yes" && !enclosed;
            return Some(Self::BikeParking {
                style,
                covered,
                size: bike_size(tags),
            });
        }
        None
    }

    fn properties_json(&self) -> String {
        let mut out = String::new();
        match self {
            Self::Manhole { kind, shape } => {
                out.push_str(r#""micro":"manhole""#);
                if let Some(k) = kind {
                    out.push_str(&format!(r#","kind":"{k}""#));
                }
                if let Some(s) = shape {
                    out.push_str(&format!(r#","shape":"{s}""#));
                }
            }
            Self::Planter {
                material,
                plant,
                shape,
            } => {
                out.push_str(r#""micro":"planter""#);
                if let Some(m) = material {
                    out.push_str(&format!(r#","material":"{m}""#));
                }
                if let Some(p) = plant {
                    out.push_str(&format!(r#","plant":"{p}""#));
                }
                if let Some(s) = shape {
                    out.push_str(&format!(r#","shape":"{s}""#));
                }
            }
            Self::Fountain { style, shape, lit } => {
                out.push_str(r#""micro":"fountain""#);
                if let Some(st) = style {
                    out.push_str(&format!(r#","style":"{st}""#));
                }
                if let Some(s) = shape {
                    out.push_str(&format!(r#","shape":"{s}""#));
                }
                if *lit {
                    out.push_str(r#","lit":true"#);
                }
            }
            Self::BikeParking {
                style,
                covered,
                size,
            } => {
                out.push_str(r#""micro":"bicycle_parking""#);
                if let Some(st) = style {
                    out.push_str(&format!(r#","style":"{st}""#));
                }
                if *covered {
                    out.push_str(r#","covered":true"#);
                }
                if let Some(sz) = size {
                    out.push_str(&format!(r#","size":"{sz}""#));
                }
            }
        }
        out
    }

    fn count_kind(&self) -> usize {
        match self {
            Self::Manhole { .. } => 0,
            Self::Planter { .. } => 1,
            Self::Fountain { .. } => 2,
            Self::BikeParking { .. } => 3,
        }
    }
}

fn feature_json(kind: &Kind, geometry_type: &str, coordinates: &str) -> String {
    format!(
        r#"{{"type":"Feature","properties":{{{}}},"geometry":{{"type":"{geometry_type}","coordinates":{coordinates}}}}}"#,
        kind.properties_json()
    )
}

#[derive(Debug, Default)]
struct Cell {
    features: Vec<String>,
}

impl Cell {
    fn to_json(&self) -> Option<String> {
        (!self.features.is_empty()).then(|| {
            format!(
                r#"{{"type":"FeatureCollection","features":[{}]}}"#,
                self.features.join(",")
            ) + "\n"
        })
    }
}

/// Builds the micro-details.
#[derive(Debug, Clone, Copy)]
pub struct MicroDetails;

impl Stage for MicroDetails {
    fn name(&self) -> &'static str {
        "micro-details"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(MICRO_DETAILS_FOLDER)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let (cells, counts) = read_micro_details(&context.extract)?;
        write_cells(&cells, counts, &context.work_file(MICRO_DETAILS_FOLDER))
    }
}

#[derive(Default)]
struct Wanted {
    ways: Vec<(Kind, bool, Vec<i64>)>,
    relations: Vec<(Kind, Vec<Member>)>,
    member_ways: HashMap<i64, Vec<i64>>,
}

fn read_micro_details(extract: &Path) -> anyhow::Result<(BTreeMap<String, Cell>, [usize; 4])> {
    let open = || {
        ElementReader::from_path(extract).with_context(|| format!("opening {}", extract.display()))
    };
    let mut wanted = Wanted::default();

    // Pass 1: multipolygon/boundary relations for planters, fountains and bike parking.
    open()?
        .for_each(|element| {
            let Element::Relation(relation) = element else {
                return;
            };
            let tags: BTreeMap<&str, &str> = relation.tags().collect();
            if !matches!(norm(&tags, "type").as_str(), "multipolygon" | "boundary") {
                return;
            }
            let Some(kind) = Kind::from_tags(&tags, false) else {
                return;
            };
            if matches!(kind, Kind::Manhole { .. }) {
                return;
            }
            let members: Vec<Member> = relation
                .members()
                .filter(|member| member.member_type == RelMemberType::Way)
                .map(|member| (member.member_id, member.role().is_ok_and(|r| r == "inner")))
                .collect();
            if !members.is_empty() {
                wanted.relations.push((kind, members));
            }
        })
        .context("reading the extract's relations")?;
    let relation_ways: HashSet<i64> = wanted
        .relations
        .iter()
        .flat_map(|(_, members)| members.iter().map(|(id, _)| *id))
        .collect();

    // Pass 2: point nodes and ways.
    let mut point_nodes: Vec<(Kind, Fixed)> = Vec::new();
    let mut collect_node = |at: Fixed, tags: &mut dyn Iterator<Item = (&str, &str)>| {
        let tags: BTreeMap<&str, &str> = tags.collect();
        if let Some(kind) = Kind::from_tags(&tags, true) {
            point_nodes.push((kind, at));
        }
    };
    open()?
        .for_each(|element| match element {
            Element::Node(n) => {
                collect_node([n.decimicro_lon(), n.decimicro_lat()], &mut n.tags());
            }
            Element::DenseNode(n) => {
                collect_node([n.decimicro_lon(), n.decimicro_lat()], &mut n.tags());
            }
            Element::Way(way) => {
                let id = way.id();
                let tags: BTreeMap<&str, &str> = way.tags().collect();
                let refs: Vec<i64> = way.refs().collect();
                let closed = refs.len() >= 4 && refs.first() == refs.last();
                let area_no = norm(&tags, "area") == "no";
                let area_yes = norm(&tags, "area") == "yes";
                let is_area = closed
                    && !area_no
                    && (norm(&tags, "man_made") == "planter"
                        || norm(&tags, "amenity") == "fountain"
                        || norm(&tags, "amenity") == "bicycle_parking"
                        || area_yes);
                let kind = Kind::from_tags(&tags, false);
                if kind.is_some() || relation_ways.contains(&id) {
                    wanted.member_ways.insert(id, refs.clone());
                }
                if let Some(kind) = kind {
                    if matches!(kind, Kind::Manhole { .. }) {
                        if closed {
                            wanted.ways.push((kind, true, refs));
                        }
                    } else if matches!(kind, Kind::Fountain { .. }) {
                        if is_area {
                            wanted.ways.push((kind, true, refs));
                        }
                    } else {
                        wanted.ways.push((kind, is_area, refs));
                    }
                }
            }
            Element::Relation(_) => {}
        })
        .context("reading the extract's ways and nodes")?;

    // Pass 3: positions of nodes referenced by kept ways and relations.
    let needed: HashSet<i64> = wanted.member_ways.values().flatten().copied().collect();
    let mut positions: HashMap<i64, Fixed> = HashMap::with_capacity(needed.len());
    open()?
        .for_each(|element| match element {
            Element::Node(n) if needed.contains(&n.id()) => {
                positions.insert(n.id(), [n.decimicro_lon(), n.decimicro_lat()]);
            }
            Element::DenseNode(n) if needed.contains(&n.id()) => {
                positions.insert(n.id(), [n.decimicro_lon(), n.decimicro_lat()]);
            }
            _ => {}
        })
        .context("reading the extract's node positions")?;

    let mut cells: BTreeMap<String, Cell> = BTreeMap::new();
    let mut counts = [0usize; 4];

    for (kind, at) in point_nodes {
        let point = degrees(at);
        let json = feature_json(&kind, "Point", &point_json(round_point(point)));
        cells.entry(cell_of(point)).or_default().features.push(json);
        counts[kind.count_kind()] += 1;
    }

    for (kind, is_area, refs) in &wanted.ways {
        let Some(line) = line_of(refs, &positions) else {
            continue;
        };
        if matches!(kind, Kind::Manhole { .. }) {
            let Some(point) = middle(&line) else {
                continue;
            };
            let json = feature_json(kind, "Point", &point_json(round_point(point)));
            cells.entry(cell_of(point)).or_default().features.push(json);
            counts[kind.count_kind()] += 1;
            continue;
        }
        let target_cells = cells_of_points(line.iter().copied());
        let json = if *is_area {
            let poly = vec![line];
            feature_json(kind, "Polygon", &polygon_json(&poly))
        } else {
            feature_json(kind, "LineString", &line_json(&line))
        };
        for cell in target_cells {
            cells.entry(cell).or_default().features.push(json.clone());
        }
        counts[kind.count_kind()] += 1;
    }

    for (kind, members) in &wanted.relations {
        let Some(polygons) = assemble(members, &wanted.member_ways, &positions) else {
            continue;
        };
        let target_cells = cells_of_points(
            polygons
                .iter()
                .flat_map(|poly| poly.iter())
                .flat_map(|ring| ring.iter().copied()),
        );
        let json = match polygons.as_slice() {
            [one] => feature_json(kind, "Polygon", &polygon_json(one)),
            many => {
                let list: Vec<String> = many.iter().map(polygon_json).collect();
                feature_json(kind, "MultiPolygon", &format!("[{}]", list.join(",")))
            }
        };
        for cell in target_cells {
            cells.entry(cell).or_default().features.push(json.clone());
        }
        counts[kind.count_kind()] += 1;
    }

    Ok((cells, counts))
}

fn write_cells(
    cells: &BTreeMap<String, Cell>,
    counts: [usize; 4],
    output: &Path,
) -> anyhow::Result<()> {
    replace_folder(output, |folder| {
        fs::create_dir_all(folder)?;
        let mut names = Vec::new();
        for (name, cell) in cells {
            let Some(text) = cell.to_json() else {
                continue;
            };
            fs::write(folder.join(format!("{name}.json")), text)?;
            names.push(name.clone());
        }
        write_atomically(&folder.join("cells.json"), |part| {
            let list = serde_json::to_string(&names)?;
            fs::write(
                part,
                format!(r#"{{"size":{CELL_SIZE},"cells":{list}}}"#) + "\n",
            )?;
            Ok(())
        })?;
        tracing::info!(
            cells = names.len(),
            manholes = counts[0],
            planters = counts[1],
            fountains = counts[2],
            bike_parking = counts[3],
            "wrote micro detail cells"
        );
        Ok(())
    })
}
