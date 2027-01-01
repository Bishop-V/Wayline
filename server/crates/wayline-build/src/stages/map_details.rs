//! The `map-details` stage: the small details the basemap leaves out (traffic lights, parking
//! lots, parking aisles, public restrooms and numbered or named station entrances) in grid cells the web map loads around the view.
//!
//! It follows `scripts/prepare-map-details.mjs`, which it replaces for the cells, and keeps the
//! same rules: signals that don't control an ordinary junction are left out, and the signal nodes
//! within a short walk of each other become one point for the junction; lots underground, on a
//! roof or in a garage are left out; restrooms only staff or residents can use are left out, and
//! one mapped as a building or an area becomes a point in its middle. Each feature goes in the
//! cell of its first point. Areas come from closed ways and from multipolygon relations, whose
//! rings are joined from their member ways. The regional file the Android app and offline packs
//! read still comes from the script.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use osmpbf::{Element, ElementReader, RelMemberType};

use super::indoor::facilities::{SKIPPED_TOILET_ACCESS, flags_json, toilet_flags};
use super::street_markings;
use crate::{
    stage::{Context, Stage, replace_folder, write_atomically},
    tiles::js_round,
};

/// The folder of grid cells, inside the work folder; served beside the web app at
/// `/maps/map-details/`.
pub const MAP_DETAILS_FOLDER: &str = "site/maps/map-details";

/// Grid cells in degrees; the web map reads the size from `cells.json`.
pub const CELL_SIZE: f64 = 0.25;

/// Signals that don't control an ordinary junction: fire station exits, flashing beacons and
/// motorway ramp meters.
const SKIPPED_SIGNALS: [&str; 5] = [
    "emergency",
    "blinker",
    "ramp_meter",
    "lane_control",
    "level_crossing",
];
/// Lots underground or in a parking garage are drawn by the building, if at all.
const SKIPPED_PARKING: [&str; 3] = ["underground", "multi-storey", "rooftop"];
/// Signal nodes closer than this belong to one junction, as on each approach of a divided road.
const JUNCTION_METRES: f64 = 35.0;
const METRES_PER_DEGREE: f64 = 111_195.0;

/// A point as the extract stores it, in ten-millionths of a degree.
pub(super) type Fixed = [i32; 2];
pub(super) type Ring = Vec<[f64; 2]>;
/// A polygon: its outer ring, then its holes.
pub(super) type Polygon = Vec<Ring>;

pub(super) fn degrees([lon, lat]: Fixed) -> [f64; 2] {
    [f64::from(lon) / 1e7, f64::from(lat) / 1e7]
}

/// Rounded to five decimals, as JavaScript's `Math.round(value * 1e5) / 1e5` does.
fn round(value: f64) -> f64 {
    js_round(value * 1e5) / 1e5
}

fn round_point([lon, lat]: [f64; 2]) -> [f64; 2] {
    [round(lon), round(lat)]
}

/// The grid cell a point is in, named `x_y`.
pub fn cell_of([lon, lat]: [f64; 2]) -> String {
    format!(
        "{}_{}",
        (lon / CELL_SIZE).floor() as i64,
        (lat / CELL_SIZE).floor() as i64
    )
}

/// One point for each signalled junction: the middle of the signal nodes that lie within a short
/// walk of each other, in the order the script gives them.
pub fn signal_junctions(points: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let mut parent: Vec<usize> = (0..points.len()).collect();
    fn find(parent: &mut [usize], mut index: usize) -> usize {
        while parent[index] != index {
            parent[index] = parent[parent[index]];
            index = parent[index];
        }
        index
    }
    let cell = JUNCTION_METRES / METRES_PER_DEGREE;
    let mut grid: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    for (index, &[lon, lat]) in points.iter().enumerate() {
        let scale = (lat * std::f64::consts::PI / 180.0).cos();
        let x = (lon * scale / cell).floor() as i64;
        let y = (lat / cell).floor() as i64;
        for dx in -1..=1 {
            for dy in -1..=1 {
                let Some(others) = grid.get(&(x + dx, y + dy)) else {
                    continue;
                };
                for &other in others {
                    let [other_lon, other_lat] = points[other];
                    let distance =
                        ((lon - other_lon) * scale).hypot(lat - other_lat) * METRES_PER_DEGREE;
                    if distance <= JUNCTION_METRES {
                        let root = find(&mut parent, index);
                        let other_root = find(&mut parent, other);
                        parent[root] = other_root;
                    }
                }
            }
        }
        grid.entry((x, y)).or_default().push(index);
    }
    let mut order: Vec<usize> = Vec::new();
    let mut groups: HashMap<usize, Vec<[f64; 2]>> = HashMap::new();
    for (index, point) in points.iter().enumerate() {
        let root = find(&mut parent, index);
        let group = groups.entry(root).or_default();
        if group.is_empty() {
            order.push(root);
        }
        group.push(*point);
    }
    order
        .into_iter()
        .map(|root| {
            let group = &groups[&root];
            let count = group.len() as f64;
            let lon = group.iter().fold(0.0, |sum, [lon, _]| sum + lon);
            let lat = group.iter().fold(0.0, |sum, [_, lat]| sum + lat);
            [round(lon / count), round(lat / count)]
        })
        .collect()
}

/// The middle of a ring: the mean of its points, the closing point left out.
pub(super) fn middle(ring: &[[f64; 2]]) -> Option<[f64; 2]> {
    let points = if ring.len() > 1 {
        &ring[..ring.len() - 1]
    } else {
        ring
    };
    if points.is_empty() {
        return None;
    }
    let count = points.len() as f64;
    let lon = points.iter().fold(0.0, |sum, [lon, _]| sum + lon);
    let lat = points.iter().fold(0.0, |sum, [_, lat]| sum + lat);
    Some([lon / count, lat / count])
}

/// The details in one grid cell, kept in the order the script writes them.
#[derive(Debug, Default)]
struct Cell {
    parking: Vec<Vec<Polygon>>,
    aisles: Vec<Ring>,
    signals: Vec<[f64; 2]>,
    /// Each with who it is for and what it has.
    toilets: Vec<([f64; 2], u8)>,
    /// Each with its number, or else its name.
    exits: Vec<([f64; 2], &'static str, String)>,
    toilet_keys: HashSet<(u8, i64)>,
}

/// A number as JavaScript's JSON writes it.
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

fn feature(detail: &str, geometry: &str, coordinates: &str) -> String {
    toilet_feature(detail, geometry, coordinates, 0)
}

fn toilet_feature(detail: &str, geometry: &str, coordinates: &str, flags: u8) -> String {
    let flags = flags_json(flags);
    format!(
        r#"{{"type":"Feature","properties":{{"detail":"{detail}"{flags}}},"geometry":{{"type":"{geometry}","coordinates":{coordinates}}}}}"#
    )
}

impl Cell {
    /// The cell as a GeoJSON feature collection, or nothing when it holds no details.
    fn to_json(&self) -> Option<String> {
        let mut features = Vec::new();
        for polygons in &self.parking {
            features.push(match polygons.as_slice() {
                [one] => feature("parking", "Polygon", &polygon_json(one)),
                many => {
                    let list: Vec<String> = many.iter().map(polygon_json).collect();
                    feature("parking", "MultiPolygon", &format!("[{}]", list.join(",")))
                }
            });
        }
        for line in &self.aisles {
            features.push(feature("parking_aisle", "LineString", &line_json(line)));
        }
        for point in signal_junctions(&self.signals) {
            features.push(feature("traffic_signals", "Point", &point_json(point)));
        }
        for (point, flags) in &self.toilets {
            let at = point_json(*point);
            features.push(toilet_feature("toilets", "Point", &at, *flags));
        }
        for (point, key, value) in &self.exits {
            let at = point_json(*point);
            let value = serde_json::Value::from(value.as_str());
            features.push(format!(
                r#"{{"type":"Feature","properties":{{"detail":"station_exit","{key}":{value}}},"geometry":{{"type":"Point","coordinates":{at}}}}}"#
            ));
        }
        (!features.is_empty()).then(|| {
            format!(
                r#"{{"type":"FeatureCollection","features":[{}]}}"#,
                features.join(",")
            ) + "\n"
        })
    }
}

/// Builds the map details.
#[derive(Debug, Clone, Copy)]
pub struct MapDetails;

impl Stage for MapDetails {
    fn name(&self) -> &'static str {
        "map-details"
    }

    fn version(&self) -> u32 {
        4
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(MAP_DETAILS_FOLDER)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let cells = read_details(&context.extract)?;
        write_cells(&cells, &context.work_file(MAP_DETAILS_FOLDER))
    }
}

fn tag<'a>(tags: &BTreeMap<&str, &'a str>, key: &str) -> &'a str {
    tags.get(key).copied().unwrap_or_default()
}

/// What a way or relation is, for this stage.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Parking,
    Aisle,
    /// With its [`toilet_flags`].
    Toilets(u8),
}

/// The kind of a way or relation from its tags, when it is one this stage draws. `area` is
/// whether its shape would be an area (a closed way that isn't `area=no`, or a relation).
fn kind_of(tags: &BTreeMap<&str, &str>, area: bool) -> Option<Kind> {
    if tag(tags, "amenity") == "toilets" {
        return (area && !SKIPPED_TOILET_ACCESS.contains(&tag(tags, "access")))
            .then(|| Kind::Toilets(toilet_flags(|key| tags.get(key).copied())));
    }
    if tag(tags, "highway") == "service"
        && tag(tags, "service") == "parking_aisle"
        && tag(tags, "area") != "yes"
    {
        return Some(Kind::Aisle);
    }
    if tag(tags, "amenity") == "parking"
        && area
        && !SKIPPED_PARKING.contains(&tag(tags, "parking"))
        && tag(tags, "location") != "underground"
    {
        return Some(Kind::Parking);
    }
    None
}

/// A multipolygon's member way, and whether it is an inner ring.
pub(super) type Member = (i64, bool);

/// What the stage needs from the extract before it has the node positions.
#[derive(Default)]
struct Wanted {
    /// Ways drawn by themselves: id, kind and nodes, in the extract's order.
    ways: Vec<(i64, Kind, Vec<i64>)>,
    /// Multipolygons: id, kind and member ways.
    relations: Vec<(i64, Kind, Vec<Member>)>,
    /// The nodes of every way in either list.
    member_ways: HashMap<i64, Vec<i64>>,
}

fn read_details(extract: &Path) -> anyhow::Result<BTreeMap<String, Cell>> {
    let open = || {
        ElementReader::from_path(extract).with_context(|| format!("opening {}", extract.display()))
    };
    let mut wanted = Wanted::default();

    // The multipolygons first, so their member ways can be kept on the next pass.
    open()?
        .for_each(|element| {
            let Element::Relation(relation) = element else {
                return;
            };
            let tags: BTreeMap<&str, &str> = relation.tags().collect();
            if !matches!(tag(&tags, "type"), "multipolygon" | "boundary") {
                return;
            }
            let Some(kind) = kind_of(&tags, true).filter(|kind| *kind != Kind::Aisle) else {
                return;
            };
            let members: Vec<Member> = relation
                .members()
                .filter(|member| member.member_type == RelMemberType::Way)
                .map(|member| (member.member_id, member.role().is_ok_and(|r| r == "inner")))
                .collect();
            if !members.is_empty() {
                wanted.relations.push((relation.id(), kind, members));
            }
        })
        .context("reading the extract's relations")?;
    let relation_ways: HashSet<i64> = wanted
        .relations
        .iter()
        .flat_map(|(_, _, members)| members.iter().map(|(id, _)| *id))
        .collect();

    // Then the ways, and the signal and restroom nodes, which come first in an extract.
    let mut point_nodes: Vec<(i64, Kind, Fixed)> = Vec::new();
    let mut exit_nodes: Vec<(Fixed, &'static str, String)> = Vec::new();
    let mut node = |id: i64, at: Fixed, tags: &mut dyn Iterator<Item = (&str, &str)>| {
        let tags: BTreeMap<&str, &str> = tags.collect();
        if tag(&tags, "amenity") == "toilets" {
            if !SKIPPED_TOILET_ACCESS.contains(&tag(&tags, "access")) {
                let flags = toilet_flags(|key| tags.get(key).copied());
                point_nodes.push((id, Kind::Toilets(flags), at));
            }
        } else if matches!(
            tag(&tags, "railway"),
            "subway_entrance" | "train_station_entrance"
        ) {
            // An exit nobody has numbered or named can't be told to anyone.
            let label = ["ref", "name"]
                .into_iter()
                .find(|key| !tag(&tags, key).trim().is_empty());
            if let Some(key) = label {
                exit_nodes.push((at, key, tag(&tags, key).trim().to_owned()));
            }
        } else if tag(&tags, "highway") == "traffic_signals"
            && !SKIPPED_SIGNALS.contains(&tag(&tags, "traffic_signals"))
        {
            point_nodes.push((id, Kind::Aisle, at));
        }
    };
    open()?
        .for_each(|element| match element {
            Element::Node(n) => node(
                n.id(),
                [n.decimicro_lon(), n.decimicro_lat()],
                &mut n.tags(),
            ),
            Element::DenseNode(n) => node(
                n.id(),
                [n.decimicro_lon(), n.decimicro_lat()],
                &mut n.tags(),
            ),
            Element::Way(way) => {
                let id = way.id();
                let tags: BTreeMap<&str, &str> = way.tags().collect();
                let refs: Vec<i64> = way.refs().collect();
                let closed = refs.len() >= 4 && refs.first() == refs.last();
                let area = closed && tag(&tags, "area") != "no";
                // Parking beside a street is drawn with the street, not as a lot.
                let bay = street_markings::is_bay(|key| tags.get(key).copied());
                let kind = kind_of(&tags, area).filter(|kind| !(bay && *kind == Kind::Parking));
                if kind.is_some() || relation_ways.contains(&id) {
                    wanted.member_ways.insert(id, refs.clone());
                }
                if let Some(kind) = kind {
                    wanted.ways.push((id, kind, refs));
                }
            }
            Element::Relation(_) => {}
        })
        .context("reading the extract's ways")?;

    // Then the positions of the ways' nodes.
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
        .context("reading the extract's nodes")?;

    let mut cells: BTreeMap<String, Cell> = BTreeMap::new();
    // Nodes, then ways, then relations, as Osmium's export writes them.
    for (id, kind, at) in point_nodes {
        let point = degrees(at);
        let target = cells.entry(cell_of(point)).or_default();
        match kind {
            Kind::Toilets(flags) => {
                if target.toilet_keys.insert((0, id)) {
                    target.toilets.push((round_point(point), flags));
                }
            }
            _ => target.signals.push(point),
        }
    }
    for (at, key, value) in exit_nodes {
        let point = degrees(at);
        let target = cells.entry(cell_of(point)).or_default();
        target.exits.push((round_point(point), key, value));
    }
    for (id, kind, refs) in &wanted.ways {
        let Some(line) = line_of(refs, &positions) else {
            continue;
        };
        let target = cells.entry(cell_of(line[0])).or_default();
        match kind {
            Kind::Aisle => target.aisles.push(line),
            Kind::Parking => target.parking.push(vec![vec![line]]),
            Kind::Toilets(flags) => {
                if let Some(point) = middle(&line)
                    && target.toilet_keys.insert((1, *id))
                {
                    target.toilets.push((round_point(point), *flags));
                }
            }
        }
    }
    for (id, kind, members) in &wanted.relations {
        let Some(polygons) = assemble(members, &wanted.member_ways, &positions) else {
            continue;
        };
        let first = polygons[0][0][0];
        let target = cells.entry(cell_of(first)).or_default();
        match kind {
            Kind::Parking => target.parking.push(polygons),
            Kind::Toilets(flags) => {
                if let Some(point) = middle(&polygons[0][0])
                    && target.toilet_keys.insert((2, *id))
                {
                    target.toilets.push((round_point(point), *flags));
                }
            }
            Kind::Aisle => {}
        }
    }
    Ok(cells)
}

/// A way's points, with repeated points dropped; nothing when a node is missing or fewer than
/// two points are left.
pub(super) fn line_of(refs: &[i64], positions: &HashMap<i64, Fixed>) -> Option<Ring> {
    let mut line: Ring = Vec::with_capacity(refs.len());
    for id in refs {
        let point = degrees(*positions.get(id)?);
        if line.last() != Some(&point) {
            line.push(point);
        }
    }
    (line.len() >= 2).then_some(line)
}

/// Joins a multipolygon's member ways into closed rings, and puts each inner ring in the outer
/// ring that holds it. Nothing when a ring can't be closed or there is no outer ring.
pub(super) fn assemble(
    members: &[Member],
    ways: &HashMap<i64, Vec<i64>>,
    positions: &HashMap<i64, Fixed>,
) -> Option<Vec<Polygon>> {
    let mut outer: Vec<Ring> = Vec::new();
    let mut inner: Vec<Ring> = Vec::new();
    for role_inner in [false, true] {
        let mut open: Vec<Vec<i64>> = members
            .iter()
            .filter(|(_, is_inner)| *is_inner == role_inner)
            .map(|(id, _)| ways.get(id).cloned())
            .collect::<Option<_>>()?;
        while !open.is_empty() {
            let mut ring = open.remove(0);
            while ring.first() != ring.last() || ring.len() < 4 {
                let end = *ring.last()?;
                let next = open
                    .iter()
                    .position(|way| way.first() == Some(&end) || way.last() == Some(&end))?;
                let mut way = open.remove(next);
                if way.first() != Some(&end) {
                    way.reverse();
                }
                ring.extend(way.into_iter().skip(1));
            }
            let line = line_of(&ring, positions)?;
            if line.len() < 4 {
                return None;
            }
            if role_inner {
                inner.push(line);
            } else {
                outer.push(line);
            }
        }
    }
    if outer.is_empty() {
        return None;
    }
    let mut polygons: Vec<Polygon> = outer.into_iter().map(|ring| vec![ring]).collect();
    for ring in inner {
        if let Some(polygon) = polygons
            .iter_mut()
            .find(|polygon| contains(&polygon[0], ring[0]))
        {
            polygon.push(ring);
        }
    }
    Some(polygons)
}

/// Whether a point lies inside a ring, by the even-odd rule.
fn contains(ring: &[[f64; 2]], [x, y]: [f64; 2]) -> bool {
    let mut inside = false;
    let mut previous = ring[ring.len() - 1];
    for &[xi, yi] in ring {
        let [xj, yj] = previous;
        if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
            inside = !inside;
        }
        previous = [xi, yi];
    }
    inside
}

fn write_cells(cells: &BTreeMap<String, Cell>, output: &Path) -> anyhow::Result<()> {
    replace_folder(output, |folder| {
        fs::create_dir_all(folder)?;
        let mut names = Vec::new();
        let (mut parking, mut aisles, mut signals, mut toilets, mut exits) = (0, 0, 0, 0, 0);
        for (name, cell) in cells {
            let Some(text) = cell.to_json() else {
                continue;
            };
            fs::write(folder.join(format!("{name}.json")), text)?;
            names.push(name.clone());
            parking += cell.parking.len();
            aisles += cell.aisles.len();
            signals += signal_junctions(&cell.signals).len();
            toilets += cell.toilets.len();
            exits += cell.exits.len();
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
            parking,
            aisles,
            signals,
            toilets,
            exits,
            "wrote map detail cells"
        );
        Ok(())
    })
}
