//! The `street-markings` stage: lane lines, lane arrows and crosswalks mapped only as a point on
//! the road, for the closest zooms, in small grid cells the web map loads around the view.
//!
//! It follows `scripts/prepare-street-markings.mjs`, which it replaces for the cells, and gives
//! the same features: lane counts from `lanes`, arrows from `turn:lanes`, and lines that stop
//! short of every junction, so they end at the crosswalk or the cross street. Only roads with
//! lane tags are kept in full; junctions come from the nodes those roads share with every other
//! road. Which side people drive on comes from country outlines bundled with the build
//! (`data/left-driving.json`, the places `@rapideditor/country-coder` marks as driving on the
//! left). The regional file the Android app and offline packs read still comes from the script.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, OpenOptions},
    io::Write as _,
    path::{Path, PathBuf},
    sync::OnceLock,
};

use anyhow::Context as _;
use osmpbf::{Element, ElementReader};

use crate::{
    stage::{Context, Stage, replace_folder, write_atomically},
    tiles::js_round,
};

/// The folder of grid cells, inside the work folder; served beside the web app at
/// `/maps/street-markings/`.
pub const STREET_MARKINGS_FOLDER: &str = "site/maps/street-markings";

const METRES_PER_DEGREE: f64 = 111_195.0;
const EARTH_CIRCUMFERENCE: f64 = 40_075_016.686;
/// Small grid cells in degrees: markings show only at street level, where a view covers a few.
pub const CELL_SIZE: f64 = 0.05;
/// Lines along a street end this far before a junction, at least.
const JUNCTION_CLEARANCE: f64 = 2.5;
/// Junction nodes closer than this along a road belong to one junction.
const JUNCTION_SPAN: f64 = 30.0;
/// A crosswalk this close to a junction is where the lines stop.
const CROSSWALK_REACH: f64 = 30.0;
/// Lane lines shorter than this are left out.
const SHORTEST_LINE: f64 = 12.0;
const MAX_LANES: i64 = 8;

/// The kind of road a lane road draws as, which sets its drawn width.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Road {
    /// Residential and other local streets.
    Local,
    /// Primary, secondary and tertiary roads.
    Major,
    /// Motorways and trunk roads.
    Highway,
}

impl Road {
    fn of(highway: &str) -> Option<Self> {
        Some(match highway {
            "motorway" | "trunk" => Self::Highway,
            "primary" | "secondary" | "tertiary" => Self::Major,
            "residential" | "unclassified" | "living_street" | "road" => Self::Local,
            _ => return None,
        })
    }

    fn name(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Major => "major",
            Self::Highway => "highway",
        }
    }

    /// Road fill width at map zoom 18 in CSS pixels, as `roadWidth` in `src/map-detail.ts`.
    fn pixels_18(self) -> f64 {
        match self {
            Self::Local => 21.0,
            Self::Major => 29.0,
            Self::Highway => 32.0,
        }
    }

    /// The drawn width in metres on the ground at `lat`, from zoom 17 on.
    fn drawn_width(self, lat: f64) -> f64 {
        self.pixels_18() * EARTH_CIRCUMFERENCE * (lat * std::f64::consts::PI / 180.0).cos()
            / (512.0 * f64::from(1_u32 << 18))
    }
}

/// Roads that make a junction where they meet a street.
fn is_junction_road(highway: &str) -> bool {
    Road::of(highway).is_some()
        || matches!(
            highway,
            "busway"
                | "motorway_link"
                | "trunk_link"
                | "primary_link"
                | "secondary_link"
                | "tertiary_link"
        )
}

/// How many lanes a road has each way, and its turn lanes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaneLayout {
    /// The kind of road.
    pub road: Road,
    /// Every lane.
    pub lanes: i64,
    /// Lanes in the way's own direction.
    pub forward: i64,
    /// Lanes against it.
    pub backward: i64,
    /// Shared turn lanes in the middle.
    pub both: i64,
    /// `turn:lanes` values for the forward lanes.
    pub forward_turns: Option<Vec<String>>,
    /// `turn:lanes` values for the backward lanes.
    pub backward_turns: Option<Vec<String>>,
}

/// `Number.parseInt(value, 10)`, for lane counts between 1 and 16.
fn count(value: Option<&String>) -> Option<i64> {
    let text = value?.trim_start();
    let (negative, digits) = match text.as_bytes().first() {
        Some(b'-') => (true, &text[1..]),
        Some(b'+') => (false, &text[1..]),
        _ => (false, text),
    };
    let end = digits
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(digits.len());
    let number: i64 = digits[..end].get(..end.min(6))?.parse().ok()?;
    let number = if negative { -number } else { number };
    (1..=16).contains(&number).then_some(number)
}

fn turn_list(value: Option<&String>) -> Option<Vec<String>> {
    value
        .filter(|value| !value.is_empty())
        .map(|value| value.split('|').map(str::to_owned).collect())
}

fn len(list: Option<&Vec<String>>) -> Option<i64> {
    list.map(|list| i64::try_from(list.len()).unwrap_or(i64::MAX))
}

/// The road's lanes from its tags, or nothing for roads without lane tags, roundabouts and roads
/// that aren't public streets.
pub fn lane_layout(tags: &BTreeMap<String, String>) -> Option<LaneLayout> {
    let get = |key: &str| tags.get(key);
    let road = Road::of(get("highway")?)?;
    if get("area").map(String::as_str) == Some("yes")
        || matches!(
            get("junction").map(String::as_str),
            Some("roundabout" | "circular")
        )
    {
        return None;
    }
    let oneway = get("oneway").map(String::as_str);
    let reversed = oneway == Some("-1");
    let one_way = reversed
        || matches!(oneway, Some("yes" | "1" | "true"))
        || (get("highway").map(String::as_str) == Some("motorway") && oneway != Some("no"));
    if one_way {
        let turns = turn_list(get("turn:lanes"));
        let lanes = count(get("lanes")).or(len(turns.as_ref()))?;
        return Some(if reversed {
            LaneLayout {
                road,
                lanes,
                forward: 0,
                backward: lanes,
                both: 0,
                forward_turns: None,
                backward_turns: turns,
            }
        } else {
            LaneLayout {
                road,
                lanes,
                forward: lanes,
                backward: 0,
                both: 0,
                forward_turns: turns,
                backward_turns: None,
            }
        });
    }
    let forward_turns = turn_list(get("turn:lanes:forward"));
    let backward_turns = turn_list(get("turn:lanes:backward"));
    let mut forward = count(get("lanes:forward")).or(len(forward_turns.as_ref()));
    let mut backward = count(get("lanes:backward")).or(len(backward_turns.as_ref()));
    let both = count(get("lanes:both_ways")).unwrap_or(0);
    let lanes = count(get("lanes")).or(match (forward, backward) {
        (Some(f), Some(b)) if f != 0 && b != 0 => Some(f + b + both),
        _ => None,
    });
    let lanes = lanes.filter(|lanes| *lanes != 0)?;
    match (forward, backward) {
        (None, None) => {
            let half = (lanes - both).div_euclid(2);
            forward = Some(half);
            backward = Some(half);
        }
        (None, Some(b)) => forward = Some((lanes - both - b).max(0)),
        (Some(f), None) => backward = Some((lanes - both - f).max(0)),
        _ => {}
    }
    let (forward, backward) = (forward.unwrap_or(0), backward.unwrap_or(0));
    if forward + backward + both != lanes {
        return Some(LaneLayout {
            road,
            lanes,
            forward: 0,
            backward: 0,
            both: 0,
            forward_turns: None,
            backward_turns: None,
        });
    }
    Some(LaneLayout {
        road,
        lanes,
        forward,
        backward,
        both,
        forward_turns,
        backward_turns,
    })
}

/// Whether the road gets lane lines: main roads with two lanes or more, local streets only
/// when they are wider.
pub fn draws_lane_lines(layout: &LaneLayout) -> bool {
    layout.lanes >= if layout.road == Road::Local { 3 } else { 2 } && layout.lanes <= MAX_LANES
}

/// The arrow painted in one lane, from its `turn:lanes` value: some of left, through and right.
pub fn lane_arrow(value: &str) -> Vec<&'static str> {
    let parts: HashSet<&str> = value
        .split(';')
        .filter_map(|part| match part.trim() {
            "left" | "slight_left" | "sharp_left" => Some("left"),
            "through" => Some("through"),
            "right" | "slight_right" | "sharp_right" => Some("right"),
            _ => None,
        })
        .collect();
    ["left", "through", "right"]
        .into_iter()
        .filter(|part| parts.contains(part))
        .collect()
}

/// Where the middle of lane `index`, counted from the left as drivers see it, lies across the
/// road, from -1 at its left edge to 1 at its right.
fn lane_centre(layout: &LaneLayout, others: i64, index: usize, left: bool) -> f64 {
    let before = if left { 0 } else { others + layout.both };
    #[allow(clippy::cast_precision_loss, reason = "a few lanes")]
    let position = (before as f64 + index as f64 + 0.5) / layout.lanes as f64;
    -1.0 + 2.0 * position
}

type Ring = Vec<[f64; 2]>;

/// Arrow shapes: a lane is 1 wide, and the arrow runs from y = 0 to its tip at y = 1.75.
fn arrow_shape(parts: &[&str]) -> Vec<Ring> {
    let shaft = vec![[-0.08, 0.0], [0.08, 0.0], [0.08, 1.25], [-0.08, 1.25]];
    let low_shaft = vec![[-0.08, 0.0], [0.08, 0.0], [0.08, 1.04], [-0.08, 1.04]];
    let straight_head = vec![[-0.27, 1.2], [0.27, 1.2], [0.0, 1.75]];
    let left_arm = vec![[-0.2, 0.86], [0.08, 0.86], [0.08, 1.04], [-0.2, 1.04]];
    let left_head = vec![[-0.2, 0.68], [-0.2, 1.22], [-0.46, 0.95]];
    let mirror = |ring: &Ring| ring.iter().rev().map(|[x, y]| [-x, *y]).collect::<Ring>();
    let through = parts.contains(&"through");
    let mut rings = vec![if through { shaft } else { low_shaft }];
    if through {
        rings.push(straight_head);
    }
    if parts.contains(&"left") {
        rings.extend([left_arm.clone(), left_head.clone()]);
    }
    if parts.contains(&"right") {
        rings.extend([mirror(&left_arm), mirror(&left_head)]);
    }
    rings
}

fn round6(value: f64) -> f64 {
    js_round(value * 1e6) / 1e6
}

/// A local flat projection in metres around `origin`, good for the length of one street.
#[derive(Debug, Clone, Copy)]
struct Projection {
    lon0: f64,
    lat0: f64,
    scale: f64,
}

impl Projection {
    fn new([lon0, lat0]: [f64; 2]) -> Self {
        Self {
            lon0,
            lat0,
            scale: (lat0 * std::f64::consts::PI / 180.0).cos() * METRES_PER_DEGREE,
        }
    }
    fn to(self, [lon, lat]: [f64; 2]) -> [f64; 2] {
        [
            (lon - self.lon0) * self.scale,
            (lat - self.lat0) * METRES_PER_DEGREE,
        ]
    }
    fn from(self, [x, y]: [f64; 2]) -> [f64; 2] {
        [
            round6(self.lon0 + x / self.scale),
            round6(self.lat0 + y / METRES_PER_DEGREE),
        ]
    }
}

/// The point and unit direction at `distance` along a line in metres.
fn along(points: &[[f64; 2]], distances: &[f64], distance: f64) -> ([f64; 2], [f64; 2]) {
    let mut i = 1;
    while i < points.len() - 1 && distances[i] < distance {
        i += 1;
    }
    let [x0, y0] = points[i - 1];
    let [x1, y1] = points[i];
    let mut length = distances[i] - distances[i - 1];
    if length == 0.0 || length.is_nan() {
        length = 1.0;
    }
    let t = ((distance - distances[i - 1]) / length).clamp(0.0, 1.0);
    (
        [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t],
        [(x1 - x0) / length, (y1 - y0) / length],
    )
}

/// The part of a line between two distances along it.
fn slice(points: &[[f64; 2]], distances: &[f64], start: f64, end: f64) -> Vec<[f64; 2]> {
    let mut out = vec![along(points, distances, start).0];
    for (i, point) in points.iter().enumerate() {
        if distances[i] > start && distances[i] < end {
            out.push(*point);
        }
    }
    out.push(along(points, distances, end).0);
    out
}

/// Joins overlapping spans.
fn merge(spans: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    let mut sorted: Vec<[f64; 2]> = spans
        .into_iter()
        .filter(|[start, end]| end > start)
        .collect();
    sorted.sort_by(|a, b| a[0].total_cmp(&b[0]));
    let mut out: Vec<[f64; 2]> = Vec::new();
    for span in sorted {
        match out.last_mut() {
            Some(last) if span[0] <= last[1] => last[1] = last[1].max(span[1]),
            _ => out.push(span),
        }
    }
    out
}

/// One marking, as GeoJSON written the way the Node script wrote it.
#[derive(Debug, Clone, PartialEq)]
pub enum Marking {
    /// A crosswalk mapped only as a point, drawn across the road.
    Crossing(Vec<[f64; 2]>),
    /// Lane lines along a clear stretch of road.
    Lanes {
        /// Lanes on the road.
        lanes: i64,
        /// The kind of road.
        road: Road,
        /// The stretch.
        line: Vec<[f64; 2]>,
    },
    /// The arrow in one turn lane.
    Arrow {
        /// The kind of road.
        road: Road,
        /// One ring per part of the arrow.
        rings: Vec<Ring>,
    },
}

/// A number as JavaScript's JSON writes it.
fn number(value: f64) -> String {
    if value == 0.0 {
        "0".to_owned()
    } else {
        format!("{value}")
    }
}

fn points_json(points: &[[f64; 2]]) -> String {
    let inner: Vec<String> = points
        .iter()
        .map(|[x, y]| format!("[{},{}]", number(*x), number(*y)))
        .collect();
    format!("[{}]", inner.join(","))
}

impl Marking {
    /// The kind, as the `marking` property says it.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Crossing(_) => "crossing",
            Self::Lanes { .. } => "lanes",
            Self::Arrow { .. } => "arrow",
        }
    }

    /// The feature as one line of GeoJSON.
    pub fn to_json(&self) -> String {
        match self {
            Self::Crossing(line) => format!(
                r#"{{"type":"Feature","properties":{{"marking":"crossing"}},"geometry":{{"type":"LineString","coordinates":{}}}}}"#,
                points_json(line)
            ),
            Self::Lanes { lanes, road, line } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"lanes","lanes":{lanes},"road":"{}"}},"geometry":{{"type":"LineString","coordinates":{}}}}}"#,
                road.name(),
                points_json(line)
            ),
            Self::Arrow { road, rings } => {
                let polygons: Vec<String> = rings
                    .iter()
                    .map(|ring| format!("[{}]", points_json(ring)))
                    .collect();
                format!(
                    r#"{{"type":"Feature","properties":{{"marking":"arrow","road":"{}"}},"geometry":{{"type":"MultiPolygon","coordinates":[{}]}}}}"#,
                    road.name(),
                    polygons.join(",")
                )
            }
        }
    }

    fn points(&self) -> Box<dyn Iterator<Item = &[f64; 2]> + '_> {
        match self {
            Self::Crossing(line) | Self::Lanes { line, .. } => Box::new(line.iter()),
            Self::Arrow { rings, .. } => Box::new(rings.iter().flatten()),
        }
    }

    /// Every grid cell its bounding box touches, so a long road shows in each cell it crosses.
    pub fn cells(&self) -> Vec<String> {
        let (mut west, mut south, mut east, mut north) = (
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        );
        for [x, y] in self.points() {
            west = west.min(*x);
            east = east.max(*x);
            south = south.min(*y);
            north = north.max(*y);
        }
        let mut cells = Vec::new();
        #[allow(clippy::cast_possible_truncation, reason = "grid cells")]
        let range =
            |a: f64, b: f64| (a / CELL_SIZE).floor() as i64..=(b / CELL_SIZE).floor() as i64;
        for x in range(west, east) {
            for y in range(south, north) {
                cells.push(format!("{x}_{y}"));
            }
        }
        cells
    }
}

/// What the markings of a road need to know about its nodes.
pub trait Lookups {
    /// Whether three or more road ends meet at the node.
    fn junction(&self, id: i64) -> bool;
    /// 1 for a crosswalk mapped as a point, 2 for one mapped as a footway across the road.
    fn crossing(&self, id: i64) -> u8;
    /// Whether people drive on the left at the point.
    fn drives_left(&mut self, point: [f64; 2]) -> bool;
}

/// The markings of one road: lane lines that stop short of each junction, an arrow in each turn
/// lane before the junction it leads to, and a crosswalk across the road wherever one is mapped
/// only as a point. `drawn` holds crosswalk nodes already drawn, so a node shared by two roads
/// gets one.
#[allow(
    clippy::too_many_lines,
    reason = "kept as one piece to match the Node script"
)]
pub fn way_markings(
    coordinates: &[[f64; 2]],
    nodes: &[i64],
    tags: &BTreeMap<String, String>,
    lookups: &mut impl Lookups,
    drawn: &mut HashSet<i64>,
) -> Vec<Marking> {
    let yes = |key: &str| tags.get(key).is_some_and(|value| value != "no");
    let Some(layout) = lane_layout(tags) else {
        return Vec::new();
    };
    if coordinates.len() < 2 || yes("bridge") || yes("tunnel") || yes("covered") {
        return Vec::new();
    }
    let projection = Projection::new(coordinates[0]);
    let points: Vec<[f64; 2]> = coordinates
        .iter()
        .map(|point| projection.to(*point))
        .collect();
    let mut distances = vec![0.0];
    for i in 1..points.len() {
        let step = (points[i][0] - points[i - 1][0]).hypot(points[i][1] - points[i - 1][1]);
        distances.push(distances[i - 1] + step);
    }
    let length = distances[distances.len() - 1];
    if length == 0.0 {
        return Vec::new();
    }
    let lat0 = coordinates[0][1];
    let width = layout.road.drawn_width(lat0);
    let mut markings = Vec::new();

    let inner = nodes.len().saturating_sub(2);
    for (i, id) in nodes.iter().enumerate().skip(1).take(inner) {
        if lookups.crossing(*id) != 1 || drawn.contains(id) {
            continue;
        }
        let (Some(before), Some(after), Some(&[x, y])) =
            (points.get(i - 1), points.get(i + 1), points.get(i))
        else {
            continue;
        };
        drawn.insert(*id);
        let (dx, dy) = (after[0] - before[0], after[1] - before[1]);
        let mut norm = dx.hypot(dy);
        if norm == 0.0 {
            norm = 1.0;
        }
        let (nx, ny) = (dy / norm * width * 0.55, -dx / norm * width * 0.55);
        markings.push(Marking::Crossing(vec![
            projection.from([x - nx, y - ny]),
            projection.from([x + nx, y + ny]),
        ]));
    }

    let reach = (Road::Major.drawn_width(lat0) / 2.0 + JUNCTION_CLEARANCE).max(5.0);
    let at = |i: usize| distances.get(i).copied();
    let mut junctions: Vec<f64> = nodes
        .iter()
        .enumerate()
        .filter(|(_, id)| lookups.junction(**id))
        .filter_map(|(i, _)| at(i))
        .collect();
    let crosswalks: Vec<f64> = nodes
        .iter()
        .enumerate()
        .filter(|(_, id)| lookups.crossing(**id) != 0)
        .filter_map(|(i, _)| at(i))
        .collect();
    junctions.sort_by(f64::total_cmp);
    let mut clusters: Vec<[f64; 2]> = Vec::new();
    for at in junctions {
        match clusters.last_mut() {
            Some(last) if at - last[1] <= JUNCTION_SPAN => last[1] = at,
            _ => clusters.push([at, at]),
        }
    }
    let cuts = merge(
        clusters
            .iter()
            .map(|[first, last]| {
                let (mut start, mut end) = (first - reach, last + reach);
                for at in &crosswalks {
                    if at < first && *at >= first - CROSSWALK_REACH {
                        start = start.min(at - 2.0);
                    }
                    if at > last && *at <= last + CROSSWALK_REACH {
                        end = end.max(at + 2.0);
                    }
                }
                [start.max(0.0), end.min(length)]
            })
            .collect(),
    );
    let mut open: Vec<[f64; 2]> = Vec::new();
    let mut from = 0.0_f64;
    for [start, end] in cuts {
        if start > from {
            open.push([from, start]);
        }
        from = from.max(end);
    }
    if from < length {
        open.push([from, length]);
    }

    if draws_lane_lines(&layout) {
        for [start, end] in &open {
            if end - start < SHORTEST_LINE {
                continue;
            }
            markings.push(Marking::Lanes {
                lanes: layout.lanes,
                road: layout.road,
                line: slice(&points, &distances, *start, *end)
                    .into_iter()
                    .map(|point| projection.from(point))
                    .collect(),
            });
        }
    }

    #[allow(clippy::cast_precision_loss, reason = "a few lanes")]
    let lane_width = width / layout.lanes as f64;
    let arrow_length = (lane_width * 2.4).clamp(2.5, 6.0);
    for forward in [true, false] {
        let (turns, lanes) = if forward {
            (&layout.forward_turns, layout.forward)
        } else {
            (&layout.backward_turns, layout.backward)
        };
        let Some(turns) = turns else { continue };
        if i64::try_from(turns.len()).ok() != Some(lanes) {
            continue;
        }
        let end_node = if forward { nodes.last() } else { nodes.first() };
        if !end_node.is_some_and(|id| lookups.junction(*id)) {
            continue;
        }
        let Some(stretch) = (if forward { open.last() } else { open.first() }) else {
            continue;
        };
        let tip = if forward {
            stretch[1] - 1.5
        } else {
            stretch[0] + 1.5
        };
        let base = if forward {
            tip - arrow_length
        } else {
            tip + arrow_length
        };
        if base < stretch[0] || base > stretch[1] {
            continue;
        }
        let (point, way_direction) = along(&points, &distances, base);
        let travel = if forward {
            way_direction
        } else {
            [-way_direction[0], -way_direction[1]]
        };
        let right = [travel[1], -travel[0]];
        let others = if forward {
            layout.backward
        } else {
            layout.forward
        };
        let left = lookups.drives_left(coordinates[0]);
        for (index, value) in turns.iter().enumerate() {
            let parts = lane_arrow(value);
            if parts.is_empty() {
                continue;
            }
            let offset = lane_centre(&layout, others, index, left) * width / 2.0;
            let place = |[x, y]: [f64; 2]| {
                projection.from([
                    point[0]
                        + right[0] * (offset + x * lane_width)
                        + travel[0] * y * arrow_length / 1.75,
                    point[1]
                        + right[1] * (offset + x * lane_width)
                        + travel[1] * y * arrow_length / 1.75,
                ])
            };
            let rings = arrow_shape(&parts)
                .into_iter()
                .map(|ring| {
                    let first = ring[0];
                    ring.into_iter().chain([first]).map(place).collect()
                })
                .collect();
            markings.push(Marking::Arrow {
                road: layout.road,
                rings,
            });
        }
    }
    markings
}

/// The polygons where people drive on the left, from `data/left-driving.json`.
fn left_driving() -> &'static Vec<Vec<Ring>> {
    static POLYGONS: OnceLock<Vec<Vec<Ring>>> = OnceLock::new();
    POLYGONS.get_or_init(|| {
        serde_json::from_str(include_str!("../../data/left-driving.json")).unwrap_or_default()
    })
}

fn in_ring([x, y]: [f64; 2], ring: &Ring) -> bool {
    let mut inside = false;
    let mut j = ring.len().wrapping_sub(1);
    for i in 0..ring.len() {
        let ([xi, yi], [xj, yj]) = (ring[i], ring[j]);
        if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Whether people drive on the left at a point.
pub fn drives_left(point: [f64; 2]) -> bool {
    left_driving().iter().any(|polygon| {
        polygon.first().is_some_and(|outer| in_ring(point, outer))
            && !polygon.iter().skip(1).any(|hole| in_ring(point, hole))
    })
}

/// Node facts for the roads with lanes.
#[derive(Debug, Default)]
struct Table {
    arms: HashMap<i64, u8>,
    crossing: HashMap<i64, u8>,
    sides: HashMap<(i64, i64), bool>,
}

impl Lookups for Table {
    fn junction(&self, id: i64) -> bool {
        self.arms.get(&id).is_some_and(|arms| *arms >= 3)
    }
    fn crossing(&self, id: i64) -> u8 {
        self.crossing.get(&id).copied().unwrap_or(0)
    }
    fn drives_left(&mut self, [lon, lat]: [f64; 2]) -> bool {
        // As the Node script did: one answer per quarter degree, from the first point asked.
        #[allow(clippy::cast_possible_truncation, reason = "quarter degrees")]
        let key = (js_round(lon * 4.0) as i64, js_round(lat * 4.0) as i64);
        *self
            .sides
            .entry(key)
            .or_insert_with(|| drives_left([lon, lat]))
    }
}

/// Builds the street markings.
#[derive(Debug, Clone, Copy)]
pub struct StreetMarkings;

impl Stage for StreetMarkings {
    fn name(&self) -> &'static str {
        "street-markings"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(STREET_MARKINGS_FOLDER)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let roads = read_roads(&context.extract)?;
        let buckets = context.work_file("street-markings.buckets");
        if buckets.exists() {
            fs::remove_dir_all(&buckets)
                .with_context(|| format!("removing {}", buckets.display()))?;
        }
        fs::create_dir_all(&buckets).with_context(|| format!("creating {}", buckets.display()))?;
        let result = write_cells(roads, &buckets, &context.work_file(STREET_MARKINGS_FOLDER));
        let _ = fs::remove_dir_all(&buckets);
        result
    }
}

/// A road with lanes, as the Node script's Osmium export gave it.
#[derive(Debug)]
struct LaneRoad {
    coordinates: Vec<[f64; 2]>,
    nodes: Vec<i64>,
    tags: BTreeMap<String, String>,
}

/// What the markings need from the extract.
struct Roads {
    lane_roads: Vec<LaneRoad>,
    table: Table,
}

const LANE_KEYS: [&str; 4] = [
    "lanes",
    "turn:lanes",
    "turn:lanes:forward",
    "turn:lanes:backward",
];

fn read_roads(extract: &Path) -> anyhow::Result<Roads> {
    let open = || {
        ElementReader::from_path(extract).with_context(|| format!("opening {}", extract.display()))
    };
    // First, the roads with lane tags and the footways and cycleways that cross roads.
    let mut candidates: Vec<(Vec<i64>, BTreeMap<String, String>)> = Vec::new();
    let mut crossing_ways: Vec<Vec<i64>> = Vec::new();
    open()?
        .for_each(|element| {
            let Element::Way(way) = element else { return };
            let mut lane_tag = false;
            let mut crossing = false;
            for (key, value) in way.tags() {
                lane_tag |= LANE_KEYS.contains(&key);
                crossing |= matches!(key, "footway" | "cycleway") && value == "crossing";
            }
            if crossing {
                crossing_ways.push(way.refs().collect());
            }
            if lane_tag {
                let tags: BTreeMap<String, String> = way
                    .tags()
                    .map(|(k, v)| (k.to_owned(), v.to_owned()))
                    .collect();
                if lane_layout(&tags).is_some() {
                    candidates.push((way.refs().collect(), tags));
                }
            }
        })
        .context("reading the extract's roads with lanes")?;

    let in_table: HashSet<i64> = candidates
        .iter()
        .flat_map(|(refs, _)| refs.iter().copied())
        .collect();
    let wanted: HashSet<i64> = in_table
        .iter()
        .copied()
        .chain(crossing_ways.iter().flatten().copied())
        .collect();

    // Then the nodes' positions and crosswalk points, and every road end that meets them.
    let mut positions: HashMap<i64, [f64; 2]> = HashMap::with_capacity(wanted.len());
    let mut table = Table::default();
    let mut node = |id: i64, lon: f64, lat: f64, tags: &mut dyn Iterator<Item = (&str, &str)>| {
        if !wanted.contains(&id) {
            return;
        }
        positions.insert(id, [lon, lat]);
        if in_table.contains(&id) {
            let (mut highway_crossing, mut not_crossing) = (false, false);
            for (key, value) in tags {
                highway_crossing |= key == "highway" && value == "crossing";
                not_crossing |= key == "crossing" && value == "no";
            }
            if highway_crossing && !not_crossing {
                table.crossing.entry(id).or_insert(1);
            }
        }
    };
    let mut arm_ways: Vec<Vec<i64>> = Vec::new();
    open()?
        .for_each(|element| match element {
            Element::Node(n) => node(n.id(), n.lon(), n.lat(), &mut n.tags()),
            Element::DenseNode(n) => node(n.id(), n.lon(), n.lat(), &mut n.tags()),
            Element::Way(way) => {
                let junction_road = way
                    .tags()
                    .find(|(key, _)| *key == "highway")
                    .is_some_and(|(_, value)| is_junction_road(value));
                if junction_road {
                    let refs: Vec<i64> = way.refs().collect();
                    if refs.iter().any(|id| in_table.contains(id)) {
                        arm_ways.push(refs);
                    }
                }
            }
            Element::Relation(_) => {}
        })
        .context("reading the extract's road nodes")?;

    for ids in &arm_ways {
        let closed = ids.len() > 2 && ids.first() == ids.last();
        for (i, id) in ids.iter().enumerate() {
            if !in_table.contains(id) || (closed && i == ids.len() - 1) {
                continue;
            }
            let ends = if !closed && (i == 0 || i == ids.len() - 1) {
                1
            } else {
                2
            };
            let arms = table.arms.entry(*id).or_insert(0);
            *arms = arms.saturating_add(ends);
        }
    }
    // Footways and cycleways across a road mark its nodes, over a crosswalk point.
    for refs in &crossing_ways {
        let line = line_of(refs, &positions);
        if line.is_none() {
            continue;
        }
        for id in refs {
            if in_table.contains(id) {
                table.crossing.insert(*id, 2);
            }
        }
    }

    let mut lane_roads = Vec::new();
    for (nodes, tags) in candidates {
        if let Some(coordinates) = line_of(&nodes, &positions) {
            lane_roads.push(LaneRoad {
                coordinates,
                nodes,
                tags,
            });
        }
    }
    Ok(Roads { lane_roads, table })
}

/// A way's line, as Osmium's export made it: repeated points dropped, and nothing when a node
/// is missing or fewer than two points are left.
fn line_of(refs: &[i64], positions: &HashMap<i64, [f64; 2]>) -> Option<Vec<[f64; 2]>> {
    let mut line: Vec<[f64; 2]> = Vec::with_capacity(refs.len());
    for id in refs {
        let point = *positions.get(id)?;
        if line.last() != Some(&point) {
            line.push(point);
        }
    }
    (line.len() >= 2).then_some(line)
}

fn write_cells(roads: Roads, buckets: &Path, output: &Path) -> anyhow::Result<()> {
    let Roads {
        lane_roads,
        mut table,
    } = roads;
    let mut drawn = HashSet::new();
    let mut pending: HashMap<String, Vec<String>> = HashMap::new();
    let mut buffered = 0_usize;
    let mut totals: BTreeMap<&str, usize> = BTreeMap::new();
    let flush = |pending: &mut HashMap<String, Vec<String>>| -> anyhow::Result<()> {
        for (cell, list) in pending.drain() {
            let path = buckets.join(format!("{cell}.geojsonseq"));
            let mut file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)
                .with_context(|| format!("writing {}", path.display()))?;
            file.write_all((list.join("\n") + "\n").as_bytes())?;
        }
        Ok(())
    };
    for road in lane_roads {
        for marking in way_markings(
            &road.coordinates,
            &road.nodes,
            &road.tags,
            &mut table,
            &mut drawn,
        ) {
            *totals.entry(marking.kind()).or_default() += 1;
            let text = marking.to_json();
            for cell in marking.cells() {
                pending.entry(cell).or_default().push(text.clone());
                buffered += 1;
            }
        }
        if buffered >= 50_000 {
            flush(&mut pending)?;
            buffered = 0;
        }
    }
    flush(&mut pending)?;

    let mut names: Vec<String> = fs::read_dir(buckets)
        .with_context(|| format!("reading {}", buckets.display()))?
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .collect();
    names.sort();
    replace_folder(output, |folder| {
        fs::create_dir_all(folder)?;
        let mut cells = Vec::new();
        for name in &names {
            let text = fs::read_to_string(buckets.join(name))?;
            let features: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
            let cell = name.trim_end_matches(".geojsonseq").to_owned();
            fs::write(
                folder.join(format!("{cell}.json")),
                format!(
                    r#"{{"type":"FeatureCollection","features":[{}]}}"#,
                    features.join(",")
                ) + "\n",
            )?;
            cells.push(cell);
        }
        write_atomically(&folder.join("cells.json"), |part| {
            let list = serde_json::to_string(&cells)?;
            fs::write(
                part,
                format!(r#"{{"size":{CELL_SIZE},"cells":{list}}}"#) + "\n",
            )?;
            Ok(())
        })?;
        tracing::info!(cells = cells.len(), "wrote street marking cells");
        Ok(())
    })?;
    tracing::info!(
        lanes = totals.get("lanes").copied().unwrap_or(0),
        arrows = totals.get("arrow").copied().unwrap_or(0),
        crossings = totals.get("crossing").copied().unwrap_or(0),
        "prepared street markings"
    );
    Ok(())
}
