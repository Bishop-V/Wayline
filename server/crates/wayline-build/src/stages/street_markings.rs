//! The `street-markings` stage: lane lines, lane arrows, crosswalks, the sidewalks noted only on
//! their road, what paths and squares are made of and the spots of parking lots, for the closest zooms, in small grid cells the web map loads around the view.
//!
//! Lanes and arrows follow `scripts/prepare-street-markings.mjs`, which the stage replaces for
//! the cells: lane counts from `lanes`, arrows from `turn:lanes`, and lines that stop short of
//! every junction, so they end at the crosswalk or the cross street. A crosswalk runs from curb
//! to curb of the road as the map draws it, whether it is mapped as a point on the road or as a
//! footway across it. Only roads with lane or sidewalk tags are kept in full; junctions come
//! from the nodes those roads share with every other road. Which side people drive on comes from country outlines bundled with the build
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

mod areas;
pub(super) use areas::is_bay;
pub mod crossings;
mod garages;
mod read;
pub mod tracks;

use crossings::{
    DEFAULT_SIDEWALK, Style, bike_lane_sides, crossing_style, crosswalk_line, has_bike_lane_tag,
    lane_paint, offset_line, road_width, sidewalk_sides, sidewalk_surface, surface_look,
};
use read::{Roads, read_roads};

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
/// A sidewalk's line runs this far outside the curb.
const SIDEWALK_GAP: f64 = 1.0;
/// Pieces of sidewalk shorter than this are left out.
const SHORTEST_SIDEWALK: f64 = 3.0;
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
            Self::Local => 36.0,
            Self::Major => 60.0,
            Self::Highway => 62.0,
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
    /// A crosswalk, from curb to curb.
    Crossing {
        /// What is painted.
        style: Style,
        /// Across the road.
        line: Vec<[f64; 2]>,
    },
    /// A sidewalk that only its road's tags note.
    Sidewalk {
        /// `left` or `right` of the road, in the way's direction.
        side: &'static str,
        /// What it is made of, where that isn't the usual concrete.
        surface: Option<&'static str>,
        /// Beside the road.
        line: Vec<[f64; 2]>,
    },
    /// A sidewalk or footpath of its own that says what it is made of.
    Path {
        /// `sidewalk` or `footpath`.
        path: &'static str,
        /// One of the looks of [`crossings::surface_look`].
        surface: &'static str,
        /// The way.
        line: Vec<[f64; 2]>,
    },
    /// Lane lines along a clear stretch of road.
    Lanes {
        /// Lanes on the road.
        lanes: i64,
        /// The kind of road.
        road: Road,
        /// The stretch.
        line: Vec<[f64; 2]>,
    },
    /// An on-street bike lane along one side of a road.
    BikeLane {
        /// `left` or `right`, in the way's direction.
        side: &'static str,
        /// The kind of road.
        road: Road,
        /// The colour it is painted, when the map says.
        colour: Option<&'static str>,
        /// Whether a buffer or a barrier keeps it apart from the traffic.
        buffered: bool,
        /// The stretch.
        line: Vec<[f64; 2]>,
    },
    /// What the map says is painted on a bike path of its own.
    BikePath {
        /// Whether a painted line splits it into a side for walking and a side for bikes.
        segregated: bool,
        /// The colour it is painted, when the map says.
        colour: Option<&'static str>,
        /// Whether people on foot use it too.
        shared: bool,
        /// What it is made of, when the map says.
        surface: Option<&'static str>,
        /// Whether lane lines are painted on it.
        lines: bool,
        /// The way.
        line: Vec<[f64; 2]>,
    },
    /// Where three or more road ends meet on a one-way road, so the map keeps its arrows clear.
    Junction {
        /// The junction.
        point: [f64; 2],
    },
    /// An explicitly mapped lowered or flush pedestrian kerb.
    Kerb {
        /// The kerb position.
        point: [f64; 2],
        /// `lowered` or `flush`.
        kerb: &'static str,
        /// Whether `tactile_paving=yes` is tagged on the kerb node.
        tactile: bool,
    },
    /// Something across a road that slows traffic.
    Bump {
        /// Where it is mapped, on the road.
        point: [f64; 2],
        /// `bump`, `hump`, `table`, `cushion` or `rumble_strip`.
        style: &'static str,
    },
    /// An entrance to a parking garage.
    Garage {
        /// Where it is.
        point: [f64; 2],
        /// The nodes next to it along the lane through it: none, one or two.
        lane: Vec<[f64; 2]>,
    },
    /// The arrow in one turn lane.
    Arrow {
        /// The kind of road.
        road: Road,
        /// One ring per part of the arrow.
        rings: Vec<Ring>,
    },
    /// A paved area for walking, such as a square.
    Plaza {
        /// One of the looks of [`crossings::surface_look`].
        surface: &'static str,
        /// Its outline.
        outline: Ring,
    },
    /// Parking beside a street, mapped as an area of its own: part of the road.
    Bay {
        /// Its outline.
        outline: Ring,
    },
    /// One parking spot.
    Spot {
        /// Its outline.
        outline: Ring,
    },
    /// The lines painted along a parking spot.
    SpotLines {
        /// Each from corner to corner.
        lines: Vec<Vec<[f64; 2]>>,
    },
    /// A railway track with a bed of its own.
    Track {
        /// What it stands on, its gauge and whether it is a siding.
        track: tracks::Track,
        /// Along its middle.
        line: Vec<[f64; 2]>,
    },
    /// An embankment mapped as a line of its own.
    Embankment {
        /// Along its top.
        line: Vec<[f64; 2]>,
    },
    /// The wheelchair sign painted on an accessible parking spot.
    AccessibleSpot {
        /// The middle of the spot.
        point: [f64; 2],
        /// How far the sign turns to line up with the spot, in degrees clockwise from upright.
        turn: i32,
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
            // A name of its own, so that nothing draws stripes where there are none.
            Self::Crossing { style, .. } if style.unmarked() => "crossing_unmarked",
            Self::Crossing { .. } => "crossing",
            Self::Sidewalk { .. } => "sidewalk",
            Self::Path { .. } => "path",
            Self::Lanes { .. } => "lanes",
            Self::BikeLane { .. } => "bike_lane",
            Self::BikePath { .. } => "bike_path",
            Self::Junction { .. } => "junction",
            Self::Kerb { .. } => "kerb",
            Self::Bump { .. } => "bump",
            Self::Arrow { .. } => "arrow",
            Self::Garage { .. } => "garage",
            Self::Plaza { .. } => "plaza",
            Self::Bay { .. } => "bay",
            Self::Spot { .. } => "spot",
            Self::SpotLines { .. } => "spot_lines",
            Self::AccessibleSpot { .. } => "spot_accessible",
            Self::Track { .. } => "track",
            Self::Embankment { .. } => "embankment",
        }
    }

    /// The feature as one line of GeoJSON.
    pub fn to_json(&self) -> String {
        match self {
            Self::Crossing { style, line } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"{}","style":"{}"}},"geometry":{{"type":"LineString","coordinates":{}}}}}"#,
                self.kind(),
                style.name,
                points_json(line)
            ),
            Self::Sidewalk {
                side,
                surface,
                line,
            } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"sidewalk","side":"{side}"{}}},"geometry":{{"type":"LineString","coordinates":{}}}}}"#,
                surface.map_or_else(String::new, |look| format!(r#","surface":"{look}""#)),
                points_json(line)
            ),
            Self::Path {
                path,
                surface,
                line,
            } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"path","path":"{path}","surface":"{surface}"}},"geometry":{{"type":"LineString","coordinates":{}}}}}"#,
                points_json(line)
            ),
            Self::Lanes { lanes, road, line } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"lanes","lanes":{lanes},"road":"{}"}},"geometry":{{"type":"LineString","coordinates":{}}}}}"#,
                road.name(),
                points_json(line)
            ),
            Self::BikeLane {
                side,
                road,
                colour,
                buffered,
                line,
            } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"bike_lane","side":"{side}","road":"{}"{}{}}},"geometry":{{"type":"LineString","coordinates":{}}}}}"#,
                road.name(),
                colour_json(*colour),
                if *buffered { r#","buffered":true"# } else { "" },
                points_json(line)
            ),
            Self::BikePath {
                segregated,
                colour,
                shared,
                surface,
                lines,
                line,
            } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"bike_path"{}{}{}{}{}}},"geometry":{{"type":"LineString","coordinates":{}}}}}"#,
                if *segregated {
                    r#","segregated":true"#
                } else {
                    ""
                },
                colour_json(*colour),
                if *shared { r#","shared":true"# } else { "" },
                surface.map_or_else(String::new, |made| format!(r#","surface":"{made}""#)),
                if *lines { r#","lines":true"# } else { "" },
                points_json(line)
            ),
            Self::Junction { point: [x, y] } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"junction"}},"geometry":{{"type":"Point","coordinates":[{},{}]}}}}"#,
                number(*x),
                number(*y)
            ),
            Self::Kerb {
                point: [x, y],
                kerb,
                tactile,
            } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"kerb","kerb":"{kerb}"{}}},"geometry":{{"type":"Point","coordinates":[{},{}]}}}}"#,
                if *tactile { r#","tactile":true"# } else { "" },
                number(*x),
                number(*y)
            ),
            Self::Bump {
                point: [x, y],
                style,
            } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"bump","style":"{style}"}},"geometry":{{"type":"Point","coordinates":[{},{}]}}}}"#,
                number(*x),
                number(*y)
            ),
            Self::Garage {
                point: [x, y],
                lane,
            } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"garage","lane":{}}},"geometry":{{"type":"Point","coordinates":[{},{}]}}}}"#,
                points_json(lane),
                number(*x),
                number(*y)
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
            Self::Plaza { surface, outline } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"plaza","surface":"{surface}"}},"geometry":{{"type":"Polygon","coordinates":[{}]}}}}"#,
                points_json(outline)
            ),
            Self::Bay { outline } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"bay"}},"geometry":{{"type":"Polygon","coordinates":[{}]}}}}"#,
                points_json(outline)
            ),
            Self::Spot { outline } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"spot"}},"geometry":{{"type":"Polygon","coordinates":[{}]}}}}"#,
                points_json(outline)
            ),
            Self::SpotLines { lines } => {
                let lines: Vec<String> = lines.iter().map(|line| points_json(line)).collect();
                format!(
                    r#"{{"type":"Feature","properties":{{"marking":"spot_lines"}},"geometry":{{"type":"MultiLineString","coordinates":[{}]}}}}"#,
                    lines.join(",")
                )
            }
            Self::Track { track, line } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"track","stands":"{}","gauge":{}{}}},"geometry":{{"type":"LineString","coordinates":{}}}}}"#,
                track.stands,
                track.gauge,
                if track.service {
                    r#","service":true"#
                } else {
                    ""
                },
                points_json(line)
            ),
            Self::Embankment { line } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"embankment"}},"geometry":{{"type":"LineString","coordinates":{}}}}}"#,
                points_json(line)
            ),
            Self::AccessibleSpot {
                point: [x, y],
                turn,
            } => format!(
                r#"{{"type":"Feature","properties":{{"marking":"spot_accessible","turn":{turn}}},"geometry":{{"type":"Point","coordinates":[{},{}]}}}}"#,
                number(*x),
                number(*y)
            ),
        }
    }

    fn points(&self) -> Box<dyn Iterator<Item = &[f64; 2]> + '_> {
        match self {
            Self::Crossing { line, .. }
            | Self::Sidewalk { line, .. }
            | Self::Path { line, .. }
            | Self::Lanes { line, .. }
            | Self::Track { line, .. }
            | Self::Embankment { line }
            | Self::BikeLane { line, .. }
            | Self::BikePath { line, .. } => Box::new(line.iter()),
            Self::Junction { point }
            | Self::Kerb { point, .. }
            | Self::Bump { point, .. }
            | Self::Garage { point, .. }
            | Self::AccessibleSpot { point, .. } => Box::new(std::iter::once(point)),
            Self::Arrow { rings: lines, .. } | Self::SpotLines { lines } => {
                Box::new(lines.iter().flatten())
            }
            Self::Plaza { outline, .. } | Self::Spot { outline } | Self::Bay { outline } => {
                Box::new(outline.iter())
            }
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
    /// Whether a crosswalk is mapped at the node.
    fn crossing(&self, id: i64) -> bool;
    /// Whether people drive on the left at the point.
    fn drives_left(&mut self, point: [f64; 2]) -> bool;
    /// The steps of the bike paths of their own near the point, among others further off.
    fn bike_paths(&self, point: [f64; 2]) -> &[[[f64; 2]; 2]];
}

/// Half of what a bike path takes of a road, in metres,
const BIKE_HALF: f64 = 1.2;
/// and the narrowest part of a lane an arrow is still painted in.
const NARROWEST: f64 = 2.0;

/// What is left of a lane, `from` to `to` towards `right`, beside the bike paths mapped in it
/// along the `length` metres from `base` towards `travel`. `None` when too little is left. In metres.
fn clear_of_paths(
    base: [f64; 2],
    [travel, right]: [[f64; 2]; 2],
    length: f64,
    [mut from, mut to]: [f64; 2],
    paths: &[[[f64; 2]; 2]],
) -> Option<[f64; 2]> {
    let dot = |a: [f64; 2], b: [f64; 2]| a[0] * b[0] + a[1] * b[1];
    for &[a, b] in paths {
        let local = |p: [f64; 2]| {
            let off = [p[0] - base[0], p[1] - base[1]];
            [dot(off, travel), dot(off, right)]
        };
        let ([u0, v0], [u1, v1]) = (local(a), local(b));
        // A path across the road is a crossing, not a lane along it.
        if (u1 - u0).abs() <= (v1 - v0).abs() {
            continue;
        }
        // How far across the road the part of the step beside the arrow reaches.
        let [s, t] = [0.0, length].map(|u| ((u - u0) / (u1 - u0)).clamp(0.0, 1.0));
        #[allow(clippy::float_cmp, reason = "both held to one end of the step")]
        if s == t {
            continue;
        }
        let [p, q] = [s, t].map(|share| v0 + (v1 - v0) * share);
        let (low, high) = (p.min(q) - BIKE_HALF, p.max(q) + BIKE_HALF);
        if low >= to || high <= from {
            continue;
        }
        if low - from > to - high {
            to = low;
        } else {
            from = high;
        }
    }
    (to - from >= NARROWEST).then_some([from, to])
}

/// The stretches of a road between its junctions, as distances along it. A stretch ends at the
/// crosswalk before a junction, when there is one.
fn open_stretches(
    nodes: &[i64],
    distances: &[f64],
    lat0: f64,
    lookups: &impl Lookups,
) -> Vec<[f64; 2]> {
    let length = distances.last().copied().unwrap_or_default();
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
        .filter(|(_, id)| lookups.crossing(**id))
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
    open
}

/// How far along a line in metres each of its points is.
fn distances_of(points: &[[f64; 2]]) -> Vec<f64> {
    let mut distances = vec![0.0];
    for i in 1..points.len() {
        let step = (points[i][0] - points[i - 1][0]).hypot(points[i][1] - points[i - 1][1]);
        distances.push(distances[i - 1] + step);
    }
    distances
}

/// A way that is on the ground, so markings on it show.
fn on_the_ground(tags: &BTreeMap<String, String>) -> bool {
    !["bridge", "tunnel", "covered", "area"]
        .iter()
        .any(|key| tags.get(*key).is_some_and(|value| value != "no"))
}

/// The lines of a road's sidewalks that no way of their own draws.
pub fn sidewalk_markings(
    coordinates: &[[f64; 2]],
    nodes: &[i64],
    tags: &BTreeMap<String, String>,
    lookups: &impl Lookups,
) -> Vec<Marking> {
    let sides = sidewalk_sides(tags);
    let width = tags
        .get("highway")
        .zip(coordinates.first())
        .and_then(|(highway, [_, lat])| road_width(highway, *lat));
    let (Some(width), true) = (width, sides != [false, false] && on_the_ground(tags)) else {
        return Vec::new();
    };
    let projection = Projection::new(coordinates[0]);
    let points: Vec<[f64; 2]> = coordinates
        .iter()
        .map(|point| projection.to(*point))
        .collect();
    let distances = distances_of(&points);
    let mut markings = Vec::new();
    for [start, end] in open_stretches(nodes, &distances, coordinates[0][1], lookups) {
        if end - start < SHORTEST_SIDEWALK {
            continue;
        }
        let line = slice(&points, &distances, start, end);
        for (shown, side, sign) in [(sides[0], "left", 1.0), (sides[1], "right", -1.0)] {
            if shown {
                markings.push(Marking::Sidewalk {
                    side,
                    surface: sidewalk_surface(tags, side),
                    line: offset_line(&line, sign * (width / 2.0 + SIDEWALK_GAP))
                        .into_iter()
                        .map(|point| projection.from(point))
                        .collect(),
                });
            }
        }
    }
    markings
}

/// The `colour` property of a feature, when it has one.
fn colour_json(colour: Option<&str>) -> String {
    colour.map_or_else(String::new, |colour| format!(r#","colour":"{colour}""#))
}

/// The on-street bike lanes along a road (`cycleway=*` / `cycleway:left=*` / `cycleway:right=*`
/// / `cycleway:both=*`), stopping short of each junction and crosswalk.
pub fn bike_lane_markings(
    coordinates: &[[f64; 2]],
    nodes: &[i64],
    tags: &BTreeMap<String, String>,
    lookups: &mut impl Lookups,
) -> Vec<Marking> {
    if coordinates.len() < 2
        || !on_the_ground(tags)
        || matches!(
            tags.get("junction").map(String::as_str),
            Some("roundabout" | "circular")
        )
    {
        return Vec::new();
    }
    let Some(road) = tags.get("highway").and_then(|highway| Road::of(highway)) else {
        return Vec::new();
    };
    let sides = bike_lane_sides(tags, lookups.drives_left(coordinates[0]));
    if sides == [false, false] {
        return Vec::new();
    }
    let projection = Projection::new(coordinates[0]);
    let points: Vec<[f64; 2]> = coordinates
        .iter()
        .map(|point| projection.to(*point))
        .collect();
    let distances = distances_of(&points);
    if distances.last() == Some(&0.0) {
        return Vec::new();
    }
    let mut markings = Vec::new();
    for [start, end] in open_stretches(nodes, &distances, coordinates[0][1], lookups) {
        if end - start < SHORTEST_SIDEWALK {
            continue;
        }
        let line: Vec<[f64; 2]> = slice(&points, &distances, start, end)
            .into_iter()
            .map(|point| projection.from(point))
            .collect();
        for (shown, side) in [(sides[0], "left"), (sides[1], "right")] {
            if shown {
                let (colour, buffered) = lane_paint(tags, side);
                markings.push(Marking::BikeLane {
                    side,
                    road,
                    colour,
                    buffered,
                    line: line.clone(),
                });
            }
        }
    }
    markings
}

/// The lane markings of one road: lines that stop short of each junction, and an arrow in each
/// turn lane before the junction it leads to.
#[allow(
    clippy::too_many_lines,
    reason = "kept as one piece to match the Node script"
)]
pub fn way_markings(
    coordinates: &[[f64; 2]],
    nodes: &[i64],
    tags: &BTreeMap<String, String>,
    lookups: &mut impl Lookups,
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
    let distances = distances_of(&points);
    if distances.last() == Some(&0.0) {
        return Vec::new();
    }
    let lat0 = coordinates[0][1];
    let width = layout.road.drawn_width(lat0);
    let mut markings = Vec::new();
    let open = open_stretches(nodes, &distances, lat0, lookups);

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
        let middle = [
            point[0] + travel[0] * arrow_length / 2.0,
            point[1] + travel[1] * arrow_length / 2.0,
        ];
        let paths: Vec<[[f64; 2]; 2]> = lookups
            .bike_paths(projection.from(middle))
            .iter()
            .map(|step| step.map(|at| projection.to(at)))
            .collect();
        for (index, value) in turns.iter().enumerate() {
            let parts = lane_arrow(value);
            if parts.is_empty() {
                continue;
            }
            let centre = lane_centre(&layout, others, index, left) * width / 2.0;
            let lane = [centre - lane_width / 2.0, centre + lane_width / 2.0];
            // The arrow keeps to its own lane, in what a bike path there leaves of it.
            let Some([from, to]) =
                clear_of_paths(point, [travel, right], arrow_length, lane, &paths)
            else {
                continue;
            };
            let offset = (from + to) / 2.0;
            let lane_width = to - from;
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

/// Node facts for the roads that are drawn along.
#[derive(Debug, Default)]
struct Table {
    arms: HashMap<i64, u8>,
    crossing: HashSet<i64>,
    sides: HashMap<(i64, i64), bool>,
    /// The steps of the bike paths, by each square of [`SQUARE`] degrees that they reach.
    bike_paths: HashMap<(i64, i64), Vec<[[f64; 2]; 2]>>,
}

/// The side of the squares that bike paths are filed in, in degrees,
const SQUARE: f64 = 0.001;
/// and how far outside its own a step is filed too, which is further than half a road.
const AROUND: f64 = 0.0003;

#[allow(clippy::cast_possible_truncation, reason = "thousandths of a degree")]
fn square(degrees: f64) -> i64 {
    (degrees / SQUARE).floor() as i64
}

impl Table {
    fn add_bike_path(&mut self, line: &[[f64; 2]]) {
        for step in line.windows(2) {
            let (a, b) = (step[0], step[1]);
            for x in square(a[0].min(b[0]) - AROUND)..=square(a[0].max(b[0]) + AROUND) {
                for y in square(a[1].min(b[1]) - AROUND)..=square(a[1].max(b[1]) + AROUND) {
                    self.bike_paths.entry((x, y)).or_default().push([a, b]);
                }
            }
        }
    }
}

impl Lookups for Table {
    fn bike_paths(&self, [lon, lat]: [f64; 2]) -> &[[[f64; 2]; 2]] {
        self.bike_paths
            .get(&(square(lon), square(lat)))
            .map_or(&[], Vec::as_slice)
    }
    fn junction(&self, id: i64) -> bool {
        self.arms.get(&id).is_some_and(|arms| *arms >= 3)
    }
    fn crossing(&self, id: i64) -> bool {
        self.crossing.contains(&id)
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
        16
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

fn write_cells(roads: Roads, buckets: &Path, output: &Path) -> anyhow::Result<()> {
    let Roads {
        roads,
        mut table,
        crosswalks,
        junctions,
        paths,
        kerbs,
        bumps,
        areas,
        garages,
        tracks,
    } = roads;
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
    let mut add = |marking: Marking| -> anyhow::Result<()> {
        *totals.entry(marking.kind()).or_default() += 1;
        let text = marking.to_json();
        for cell in marking.cells() {
            pending.entry(cell).or_default().push(text.clone());
            buffered += 1;
        }
        if buffered >= 50_000 {
            flush(&mut pending)?;
            buffered = 0;
        }
        Ok(())
    };
    for road in roads {
        let lanes = way_markings(&road.coordinates, &road.nodes, &road.tags, &mut table);
        let sidewalks = sidewalk_markings(&road.coordinates, &road.nodes, &road.tags, &table);
        let bike_lanes = bike_lane_markings(&road.coordinates, &road.nodes, &road.tags, &mut table);
        for marking in lanes.into_iter().chain(sidewalks).chain(bike_lanes) {
            add(marking)?;
        }
    }
    for marking in crosswalks
        .into_iter()
        .chain(junctions)
        .chain(paths)
        .chain(kerbs)
        .chain(bumps)
        .chain(areas)
        .chain(garages)
        .chain(tracks)
    {
        add(marking)?;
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
        bike_lanes = totals.get("bike_lane").copied().unwrap_or(0),
        arrows = totals.get("arrow").copied().unwrap_or(0),
        junctions = totals.get("junction").copied().unwrap_or(0),
        crossings = totals.get("crossing").copied().unwrap_or(0),
        unmarked_crossings = totals.get("crossing_unmarked").copied().unwrap_or(0),
        sidewalks = totals.get("sidewalk").copied().unwrap_or(0),
        paths = totals.get("path").copied().unwrap_or(0),
        kerbs = totals.get("kerb").copied().unwrap_or(0),
        garages = totals.get("garage").copied().unwrap_or(0),
        tracks = totals.get("track").copied().unwrap_or(0),
        "prepared street markings"
    );
    Ok(())
}
