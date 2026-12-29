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
            if let Some(kind) = match_manhole_token(token) {
                return Some(kind);
            }
        }
    }
    None
}

fn match_manhole_token(token: &str) -> Option<&'static str> {
    match token {
        "sewer" | "sewage" | "wastewater" => Some("sewer"),
        "drain" | "rainwater" | "stormwater" | "surface_water" => Some("drain"),
        "water" | "drinking_water" => Some("water"),
        "gas" => Some("gas"),
        "power" | "electricity" | "electric" => Some("power"),
        "telecom" | "telecommunications" | "telephone" | "fibre" | "fiber" | "cable" => {
            Some("telecom")
        }
        "heating" | "district_heating" | "heat" | "steam" => Some("heating"),
        _ => None,
    }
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
            if let Some(material) = match_planter_material(token) {
                return Some(material);
            }
        }
    }
    None
}

fn match_planter_material(token: &str) -> Option<&'static str> {
    match token {
        "wood" | "timber" => Some("wood"),
        "brick" | "terracotta" | "clay" | "ceramic" => Some("terracotta"),
        "metal" | "steel" | "iron" | "aluminium" | "aluminum" | "corten" | "bronze" | "copper" => {
            Some("metal")
        }
        _ => None,
    }
}

fn is_flower_planter(tags: &BTreeMap<&str, &str>) -> bool {
    let flower = norm(tags, "flower");
    let has_flower = !flower.is_empty() && flower != "no";
    norm(tags, "landuse") == "flowerbed"
        || has_flower
        || matches!(first_token(&norm(tags, "plant")), "flowers" | "flower")
        || first_token(&norm(tags, "planter")) == "flower"
}

fn is_tree_planter(tags: &BTreeMap<&str, &str>) -> bool {
    norm(tags, "natural") == "tree"
        || norm(tags, "trees") == "yes"
        || first_token(&norm(tags, "plant")) == "tree"
        || !norm(tags, "leaf_type").is_empty()
}

fn planter_plant(tags: &BTreeMap<&str, &str>) -> Option<&'static str> {
    if is_flower_planter(tags) {
        return Some("flowers");
    }
    is_tree_planter(tags).then_some("tree")
}

fn planter_shape(tags: &BTreeMap<&str, &str>) -> Option<&'static str> {
    let shape = norm(tags, "shape");
    let boxy = matches!(
        first_token(&shape),
        "square" | "rectangle" | "rectangular" | "box"
    );
    (boxy || norm(tags, "barrier") == "planter").then_some("box")
}

fn is_dry_fountain(tags: &BTreeMap<&str, &str>) -> bool {
    norm(tags, "disused") == "yes"
        || first_token(&norm(tags, "fountain")) == "dry"
        || norm(tags, "operational_status") == "closed"
}

fn fountain_style(tags: &BTreeMap<&str, &str>) -> Option<&'static str> {
    if is_dry_fountain(tags) {
        return Some("dry");
    }
    let fountain = norm(tags, "fountain");
    let mapped = match first_token(&fountain) {
        "splash_pad" | "floor" | "interactive" | "jet" | "ground" | "nozzle" => Some("splash"),
        "tiered" | "decorative" | "monumental" | "sculptural" => Some("tiered"),
        "wall" => Some("wall"),
        "drinking" | "bubbler" | "nasone" | "wallace" => Some("drinking"),
        _ => None,
    };
    mapped.or_else(|| (norm(tags, "drinking_water") == "yes").then_some("drinking"))
}

fn fountain_shape(
    tags: &BTreeMap<&str, &str>,
    style: Option<&'static str>,
) -> Option<&'static str> {
    if !matches!(style, None | Some("tiered")) {
        return None;
    }
    let shape = norm(tags, "shape");
    matches!(
        first_token(&shape),
        "square" | "rectangle" | "rectangular" | "octagon" | "octagonal"
    )
    .then_some("square")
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
    SpeedBump {
        style: Option<&'static str>,
        bearing: Option<u16>,
    },
}

fn speed_bump_style(tags: &BTreeMap<&str, &str>) -> Option<Option<&'static str>> {
    let raw = norm(tags, "traffic_calming");
    for token in raw.split(';').map(str::trim) {
        match token {
            "hump" | "dynamic_bump" => return Some(Some("hump")),
            "table" | "choked_table" | "raised_crossing" => return Some(Some("table")),
            "cushion" | "double_cushion" => return Some(Some("cushion")),
            "rumble_strip" | "rumble_strips" => return Some(Some("rumble_strip")),
            "dip" | "double_dip" => return Some(Some("dip")),
            "bump" | "mini_bumps" | "yes" => return Some(None),
            _ => {}
        }
    }
    None
}

fn manhole_from_tags(tags: &BTreeMap<&str, &str>) -> Option<Kind> {
    let manhole_tag = norm(tags, "manhole");
    let tagged =
        norm(tags, "man_made") == "manhole" || (!manhole_tag.is_empty() && manhole_tag != "no");
    tagged.then(|| Kind::Manhole {
        kind: manhole_kind(tags),
        shape: manhole_shape(tags),
    })
}

fn planter_from_tags(tags: &BTreeMap<&str, &str>, is_point: bool) -> Option<Kind> {
    let tagged = norm(tags, "man_made") == "planter" || norm(tags, "barrier") == "planter";
    tagged.then(|| Kind::Planter {
        material: planter_material(tags),
        plant: planter_plant(tags),
        shape: is_point.then(|| planter_shape(tags)).flatten(),
    })
}

fn fountain_from_tags(tags: &BTreeMap<&str, &str>, is_point: bool) -> Option<Kind> {
    if norm(tags, "amenity") != "fountain" {
        return None;
    }
    let style = fountain_style(tags);
    let lit = norm(tags, "lit") == "yes" && style != Some("dry");
    Some(Kind::Fountain {
        style,
        shape: is_point.then(|| fountain_shape(tags, style)).flatten(),
        lit,
    })
}

fn bike_from_tags(tags: &BTreeMap<&str, &str>) -> Option<Kind> {
    if norm(tags, "amenity") != "bicycle_parking" {
        return None;
    }
    let access = norm(tags, "access");
    if SKIPPED_BIKE_ACCESS.contains(&first_token(&access)) {
        return None;
    }
    let style = bike_style(tags);
    let enclosed = matches!(style, Some("shed" | "lockers" | "building"));
    let covered = norm(tags, "covered") == "yes" && !enclosed;
    Some(Kind::BikeParking {
        style,
        covered,
        size: bike_size(tags),
    })
}

fn speed_bump_from_tags(tags: &BTreeMap<&str, &str>) -> Option<Kind> {
    speed_bump_style(tags).map(|style| Kind::SpeedBump {
        style,
        bearing: None,
    })
}

fn append_opt(out: &mut String, key: &str, value: Option<&str>) {
    if let Some(val) = value {
        out.push_str(&format!(r#","{key}":"{val}""#));
    }
}

fn append_flag(out: &mut String, key: &str, value: bool) {
    if value {
        out.push_str(&format!(r#","{key}":true"#));
    }
}

fn append_u16(out: &mut String, key: &str, value: Option<u16>) {
    if let Some(val) = value {
        out.push_str(&format!(r#","{key}":{val}"#));
    }
}

impl Kind {
    fn from_tags(tags: &BTreeMap<&str, &str>, is_point: bool) -> Option<Self> {
        manhole_from_tags(tags)
            .or_else(|| planter_from_tags(tags, is_point))
            .or_else(|| fountain_from_tags(tags, is_point))
            .or_else(|| bike_from_tags(tags))
            .or_else(|| speed_bump_from_tags(tags))
    }

    fn properties_json(&self) -> String {
        let mut out = String::new();
        match self {
            Self::Manhole { kind, shape } => {
                out.push_str(r#""micro":"manhole""#);
                append_opt(&mut out, "kind", *kind);
                append_opt(&mut out, "shape", *shape);
            }
            Self::Planter {
                material,
                plant,
                shape,
            } => {
                out.push_str(r#""micro":"planter""#);
                append_opt(&mut out, "material", *material);
                append_opt(&mut out, "plant", *plant);
                append_opt(&mut out, "shape", *shape);
            }
            Self::Fountain { style, shape, lit } => {
                out.push_str(r#""micro":"fountain""#);
                append_opt(&mut out, "style", *style);
                append_opt(&mut out, "shape", *shape);
                append_flag(&mut out, "lit", *lit);
            }
            Self::BikeParking {
                style,
                covered,
                size,
            } => {
                out.push_str(r#""micro":"bicycle_parking""#);
                append_opt(&mut out, "style", *style);
                append_flag(&mut out, "covered", *covered);
                append_opt(&mut out, "size", *size);
            }
            Self::SpeedBump { style, bearing } => {
                out.push_str(r#""micro":"speed_bump""#);
                append_opt(&mut out, "style", *style);
                append_u16(&mut out, "bearing", *bearing);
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
            Self::SpeedBump { .. } => 4,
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
        2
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

type Neighbors = (Option<i64>, Option<i64>);

#[derive(Default)]
struct Wanted {
    ways: Vec<(Kind, bool, Vec<i64>)>,
    relations: Vec<(Kind, Vec<Member>)>,
    member_ways: HashMap<i64, Vec<i64>>,
    bump_neighbors: HashMap<i64, Neighbors>,
    extra_nodes: HashSet<i64>,
}

fn open_reader(extract: &Path) -> anyhow::Result<ElementReader<std::io::BufReader<fs::File>>> {
    ElementReader::from_path(extract).with_context(|| format!("opening {}", extract.display()))
}

fn read_relations(extract: &Path, wanted: &mut Wanted) -> anyhow::Result<HashSet<i64>> {
    open_reader(extract)?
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
    Ok(wanted
        .relations
        .iter()
        .flat_map(|(_, members)| members.iter().map(|(id, _)| *id))
        .collect())
}

fn way_is_area(tags: &BTreeMap<&str, &str>, refs: &[i64]) -> bool {
    let closed = refs.len() >= 4 && refs.first() == refs.last();
    if !closed || norm(tags, "area") == "no" {
        return false;
    }
    if norm(tags, "area") == "yes" {
        return true;
    }
    let has_tc = !norm(tags, "traffic_calming").is_empty() && !tags.contains_key("highway");
    norm(tags, "man_made") == "planter"
        || norm(tags, "amenity") == "fountain"
        || norm(tags, "amenity") == "bicycle_parking"
        || has_tc
}

fn should_keep_way(kind: &Kind, closed: bool, is_area: bool) -> bool {
    match kind {
        Kind::Manhole { .. } => closed,
        Kind::Fountain { .. } => is_area,
        _ => true,
    }
}

fn record_bump_neighbors(refs: &[i64], bump_nodes: &HashSet<i64>, wanted: &mut Wanted) {
    for (i, &node_id) in refs.iter().enumerate() {
        if !bump_nodes.contains(&node_id) || wanted.bump_neighbors.contains_key(&node_id) {
            continue;
        }
        let prev = i.checked_sub(1).map(|idx| refs[idx]);
        let next = refs.get(i + 1).copied();
        if let Some(id) = prev {
            wanted.extra_nodes.insert(id);
        }
        if let Some(id) = next {
            wanted.extra_nodes.insert(id);
        }
        wanted.bump_neighbors.insert(node_id, (prev, next));
    }
}

fn road_bearing(center: [f64; 2], prev: Option<[f64; 2]>, next: Option<[f64; 2]>) -> Option<u16> {
    let [lon1, lat1] = prev.unwrap_or(center);
    let [lon2, lat2] = next.unwrap_or(center);
    if lon1 == lon2 && lat1 == lat2 {
        return None;
    }
    let dx = (lon2 - lon1) * center[1].to_radians().cos();
    let dy = lat2 - lat1;
    let deg = dx.atan2(dy).to_degrees().rem_euclid(180.0).round() as u16;
    Some(deg % 180)
}

fn collect_node(
    id: i64,
    at: Fixed,
    tags: &mut dyn Iterator<Item = (&str, &str)>,
    point_nodes: &mut Vec<(i64, Kind, Fixed)>,
    bump_nodes: &mut HashSet<i64>,
) {
    let tags: BTreeMap<&str, &str> = tags.collect();
    if let Some(kind) = Kind::from_tags(&tags, true) {
        if matches!(kind, Kind::SpeedBump { .. }) {
            bump_nodes.insert(id);
        }
        point_nodes.push((id, kind, at));
    }
}

fn read_nodes_and_ways(
    extract: &Path,
    relation_ways: &HashSet<i64>,
    wanted: &mut Wanted,
) -> anyhow::Result<Vec<(i64, Kind, Fixed)>> {
    let mut point_nodes: Vec<(i64, Kind, Fixed)> = Vec::new();
    let mut bump_nodes: HashSet<i64> = HashSet::new();
    open_reader(extract)?
        .for_each(|element| match element {
            Element::Node(n) => {
                collect_node(
                    n.id(),
                    [n.decimicro_lon(), n.decimicro_lat()],
                    &mut n.tags(),
                    &mut point_nodes,
                    &mut bump_nodes,
                );
            }
            Element::DenseNode(n) => {
                collect_node(
                    n.id(),
                    [n.decimicro_lon(), n.decimicro_lat()],
                    &mut n.tags(),
                    &mut point_nodes,
                    &mut bump_nodes,
                );
            }
            Element::Way(way) => {
                let id = way.id();
                let tags: BTreeMap<&str, &str> = way.tags().collect();
                let refs: Vec<i64> = way.refs().collect();
                if tags.contains_key("highway") && !bump_nodes.is_empty() {
                    record_bump_neighbors(&refs, &bump_nodes, wanted);
                }
                let closed = refs.len() >= 4 && refs.first() == refs.last();
                let is_area = way_is_area(&tags, &refs);
                let kind = Kind::from_tags(&tags, false);
                if kind.is_some() || relation_ways.contains(&id) {
                    wanted.member_ways.insert(id, refs.clone());
                }
                if let Some(kind) = kind.filter(|k| should_keep_way(k, closed, is_area)) {
                    wanted.ways.push((kind, is_area, refs));
                }
            }
            Element::Relation(_) => {}
        })
        .context("reading the extract's ways and nodes")?;
    Ok(point_nodes)
}

fn read_positions(extract: &Path, wanted: &Wanted) -> anyhow::Result<HashMap<i64, Fixed>> {
    let mut needed: HashSet<i64> = wanted.member_ways.values().flatten().copied().collect();
    needed.extend(&wanted.extra_nodes);
    let mut positions: HashMap<i64, Fixed> = HashMap::with_capacity(needed.len());
    open_reader(extract)?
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
    Ok(positions)
}

fn bump_bearing(
    id: i64,
    point: [f64; 2],
    wanted: &Wanted,
    positions: &HashMap<i64, Fixed>,
) -> Option<u16> {
    let &(prev_id, next_id) = wanted.bump_neighbors.get(&id)?;
    let prev = prev_id.and_then(|nid| positions.get(&nid).copied().map(degrees));
    let next = next_id.and_then(|nid| positions.get(&nid).copied().map(degrees));
    road_bearing(point, prev, next)
}

fn push_way(
    kind: &Kind,
    is_area: bool,
    refs: &[i64],
    positions: &HashMap<i64, Fixed>,
    cells: &mut BTreeMap<String, Cell>,
    counts: &mut [usize; 5],
) {
    let Some(line) = line_of(refs, positions) else {
        return;
    };
    if matches!(kind, Kind::Manhole { .. }) {
        let Some(point) = middle(&line) else {
            return;
        };
        let json = feature_json(kind, "Point", &point_json(round_point(point)));
        cells.entry(cell_of(point)).or_default().features.push(json);
        counts[kind.count_kind()] += 1;
        return;
    }
    let target_cells = cells_of_points(line.iter().copied());
    let json = if is_area {
        feature_json(kind, "Polygon", &polygon_json(&vec![line]))
    } else {
        feature_json(kind, "LineString", &line_json(&line))
    };
    for cell in target_cells {
        cells.entry(cell).or_default().features.push(json.clone());
    }
    counts[kind.count_kind()] += 1;
}

fn push_relation(
    kind: &Kind,
    members: &[Member],
    wanted: &Wanted,
    positions: &HashMap<i64, Fixed>,
    cells: &mut BTreeMap<String, Cell>,
    counts: &mut [usize; 5],
) {
    let Some(polygons) = assemble(members, &wanted.member_ways, positions) else {
        return;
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

fn read_micro_details(extract: &Path) -> anyhow::Result<(BTreeMap<String, Cell>, [usize; 5])> {
    let mut wanted = Wanted::default();
    let relation_ways = read_relations(extract, &mut wanted)?;
    let point_nodes = read_nodes_and_ways(extract, &relation_ways, &mut wanted)?;
    let positions = read_positions(extract, &wanted)?;

    let mut cells: BTreeMap<String, Cell> = BTreeMap::new();
    let mut counts = [0usize; 5];
    for (id, mut kind, at) in point_nodes {
        let point = degrees(at);
        if let Kind::SpeedBump { bearing, .. } = &mut kind {
            *bearing = bump_bearing(id, point, &wanted, &positions);
        }
        let json = feature_json(&kind, "Point", &point_json(round_point(point)));
        cells.entry(cell_of(point)).or_default().features.push(json);
        counts[kind.count_kind()] += 1;
    }
    for (kind, is_area, refs) in &wanted.ways {
        push_way(kind, *is_area, refs, &positions, &mut cells, &mut counts);
    }
    for (kind, members) in &wanted.relations {
        push_relation(kind, members, &wanted, &positions, &mut cells, &mut counts);
    }
    Ok((cells, counts))
}

fn write_cells(
    cells: &BTreeMap<String, Cell>,
    counts: [usize; 5],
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
            speed_bumps = counts[4],
            "wrote micro detail cells"
        );
        Ok(())
    })
}
