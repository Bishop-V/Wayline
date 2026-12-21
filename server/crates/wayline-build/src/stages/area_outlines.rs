//! The `area-outlines` stage: the outlines of cities, towns, villages and neighbourhoods, for the
//! web app's selected-area outline, its "in this neighbourhood" lines and its list of nearby
//! neighbourhoods.
//!
//! The Node build made the same file (`areas.geojson`) with Osmium, cut to one region. This stage
//! reads the whole extract with no Osmium. An area takes its place from the map label of its name
//! and kind inside it (the `place` node the basemap draws, by the basemap's id for it), so the web
//! app can draw a neighbourhood's label in the middle of its outline; without one it takes its
//! OpenStreetMap id.
//! A park, reserve, garden, campus or Indigenous land that shares an area's name and overlaps it
//! is listed in the area's `relatedLandmarks`, with the points of its name and kind inside either,
//! so the web app shows them as one place.

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::PathBuf,
};

use crate::{
    geometry::{Polygon, Shape, label_point},
    osm::read_matching,
    place::{NAMED_AREA_KINDS, display_name, place_kind},
    stage::{Context, Stage, write_atomically},
};

/// The file this stage writes, inside the work folder; served beside the web app at
/// `/maps/areas.geojson`, the name the web app asks for.
pub const AREA_OUTLINES_FILE: &str = "site/maps/areas.geojson";

const NEIGHBOURHOODS: [&str; 4] = ["suburb", "neighbourhood", "quarter", "macrohood"];
const LOCALITIES: [&str; 3] = ["city", "town", "village"];
const NEIGHBOURHOOD_LEVELS: [&str; 2] = ["10", "11"];
const LOCALITY_LEVELS: [&str; 2] = ["6", "8"];

/// Whether an area is a neighbourhood or a city, town or village, from its tags. `None` for
/// every other area.
pub fn area_kind(tags: &std::collections::BTreeMap<String, String>) -> Option<&'static str> {
    let tag = |key: &str| tags.get(key).map(String::as_str);
    let place = tag("place").unwrap_or_default();
    let administrative = tag("boundary") == Some("administrative");
    let level = tag("admin_level").unwrap_or_default();
    if NEIGHBOURHOODS.contains(&place) || (administrative && NEIGHBOURHOOD_LEVELS.contains(&level))
    {
        Some("neighbourhood")
    } else if LOCALITIES.contains(&place) || (administrative && LOCALITY_LEVELS.contains(&level)) {
        Some("locality")
    } else {
        None
    }
}

/// The name to show: the English name where there is one, without a leading "City of" or
/// "Town of".
pub fn area_name(tags: &std::collections::BTreeMap<String, String>) -> Option<String> {
    let name = tags
        .get("name:en")
        .filter(|name| !name.is_empty())
        .or_else(|| tags.get("name").filter(|name| !name.is_empty()))?;
    let name = ["city of ", "town of "]
        .iter()
        .find(|prefix| {
            name.get(..prefix.len())
                .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
        })
        .map_or(name.as_str(), |prefix| &name[prefix.len()..]);
    (!name.is_empty()).then(|| name.to_owned())
}

fn number(value: f64) -> String {
    if value == 0.0 {
        "0".to_owned()
    } else {
        format!("{value}")
    }
}

fn coordinate(value: f64) -> String {
    number((value * 1e6).round() / 1e6)
}

fn polygon_json(polygon: &Polygon) -> String {
    let rings: Vec<String> = polygon
        .iter()
        .map(|ring| {
            let points: Vec<String> = ring
                .iter()
                .map(|[x, y]| format!("[{},{}]", coordinate(*x), coordinate(*y)))
                .collect();
            format!("[{}]", points.join(","))
        })
        .collect();
    format!("[{}]", rings.join(","))
}

/// Builds the area outlines.
#[derive(Debug, Clone, Copy)]
pub struct AreaOutlines;

impl Stage for AreaOutlines {
    fn name(&self) -> &'static str {
        "area-outlines"
    }

    fn version(&self) -> u32 {
        3
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(AREA_OUTLINES_FILE)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let mut outlines: Vec<Outline> = Vec::new();
        let mut landmarks: Vec<Landmark> = Vec::new();
        let mut labels: Vec<Label> = Vec::new();
        read_matching(
            &context.extract,
            |tags| area_kind(tags).is_some() || landmark_kind(tags).is_some(),
            |feature| {
                let osm = format!("{}/{}", feature.kind.as_str(), feature.id);
                if let Shape::Point(point) = feature.shape
                    && let Some(kind) = label_kind(&feature.tags)
                    && let Some(name) = display_name(&feature.tags)
                {
                    labels.push(Label {
                        id: feature.id,
                        name,
                        kind,
                        point,
                    });
                }
                if let Some(landmark) = landmark_kind(&feature.tags)
                    && let Some(name) = display_name(&feature.tags)
                {
                    landmarks.push(Landmark {
                        osm: osm.clone(),
                        kind: landmark,
                        name: normalize(&name),
                        shape: feature.shape.clone(),
                    });
                }
                let Shape::Polygons(polygons) = &feature.shape else {
                    return;
                };
                let (Some(kind), Some(name)) = (area_kind(&feature.tags), area_name(&feature.tags))
                else {
                    return;
                };
                if polygons.is_empty() {
                    return;
                }
                let Some(point) = label_point(&feature.shape) else {
                    return;
                };
                outlines.push(Outline {
                    osm,
                    name,
                    kind,
                    point,
                    wikidata: feature
                        .tags
                        .get("wikidata")
                        .filter(|id| !id.is_empty())
                        .cloned(),
                    polygons: polygons.clone(),
                    related: Vec::new(),
                    label: None,
                });
            },
        )?;
        relate_landmarks(&mut outlines, &landmarks);
        match_labels(&mut outlines, &labels);
        let features: Vec<String> = outlines.iter().map(Outline::to_json).collect();
        let count = features.len();
        write_atomically(&context.work_file(AREA_OUTLINES_FILE), |part| {
            if let Some(folder) = part.parent() {
                fs::create_dir_all(folder)?;
            }
            fs::write(
                part,
                format!(
                    r#"{{"type":"FeatureCollection","features":[{}]}}"#,
                    features.join(",")
                ) + "\n",
            )?;
            Ok(())
        })?;
        tracing::info!(areas = count, "prepared area outlines");
        Ok(())
    }
}

/// A city, town, village or neighbourhood with its outline.
struct Outline {
    osm: String,
    name: String,
    kind: &'static str,
    point: [f64; 2],
    wikidata: Option<String>,
    polygons: Vec<Polygon>,
    /// Parks, campuses and the like that share its name and overlap it, and the points of the
    /// same name and kind inside them, so the web app shows them as one place.
    related: Vec<String>,
    /// The map label of the same name inside it, when the basemap has one.
    label: Option<Label>,
}

/// A city, town, village or neighbourhood node, which the basemap draws as a label.
#[derive(Clone)]
struct Label {
    /// The node's id.
    id: i64,
    name: String,
    /// `neighbourhood` or `locality`, as the basemap calls it.
    kind: &'static str,
    point: [f64; 2],
}

/// Whether a node is a label the basemap draws, and its kind there.
fn label_kind(tags: &std::collections::BTreeMap<String, String>) -> Option<&'static str> {
    let place = tags.get("place").map(String::as_str).unwrap_or_default();
    if NEIGHBOURHOODS.contains(&place) {
        Some("neighbourhood")
    } else if LOCALITIES.contains(&place) {
        Some("locality")
    } else {
        None
    }
}

/// The basemap's id for a node: OpenStreetMap's id with the object type in the high bits.
fn basemap_id(node: i64) -> i64 {
    (1_i64 << 44) + node
}

/// Gives each area the first label of its name and kind inside its bounds, as the Node build
/// did with the basemap's labels, so the web app can draw a neighbourhood's label in the middle
/// of its outline in place of the basemap's.
fn match_labels(outlines: &mut [Outline], labels: &[Label]) {
    let mut by_name: HashMap<String, Vec<&Label>> = HashMap::new();
    for label in labels {
        by_name
            .entry(normalize(&label.name))
            .or_default()
            .push(label);
    }
    for outline in outlines {
        let [west, south, east, north] = outline.bbox();
        outline.label = by_name
            .get(&normalize(&outline.name))
            .and_then(|found| {
                found.iter().find(|label| {
                    let [lon, lat] = label.point;
                    label.kind == outline.kind
                        && lon >= west
                        && lon <= east
                        && lat >= south
                        && lat <= north
                })
            })
            .map(|label| (*label).clone());
    }
}

impl Outline {
    fn bbox(&self) -> [f64; 4] {
        let mut bbox = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for &[lon, lat] in self.polygons.iter().flatten().flatten() {
            bbox = [
                bbox[0].min(lon),
                bbox[1].min(lat),
                bbox[2].max(lon),
                bbox[3].max(lat),
            ];
        }
        bbox
    }

    fn to_json(&self) -> String {
        let osm = &self.osm;
        let bbox = self.bbox();
        let mut place = match &self.label {
            // Named by the map's label, as the Node build did, so it matches the label's id.
            Some(label) => vec![
                format!(r#""id":"places:{}""#, basemap_id(label.id)),
                format!(
                    r#""name":{}"#,
                    serde_json::to_string(&label.name).unwrap_or_default()
                ),
                format!(r#""kind":"{}""#, label.kind),
                format!(
                    r#""point":[{},{}]"#,
                    coordinate(label.point[0]),
                    coordinate(label.point[1])
                ),
            ],
            None => vec![
                format!(
                    r#""id":{}"#,
                    serde_json::to_string(&format!("osm:{osm}")).unwrap_or_default()
                ),
                format!(
                    r#""name":{}"#,
                    serde_json::to_string(&self.name).unwrap_or_default()
                ),
                format!(r#""kind":"{}""#, self.kind),
                format!(
                    r#""point":[{},{}]"#,
                    coordinate(self.point[0]),
                    coordinate(self.point[1])
                ),
                format!(r#""osm":"{osm}""#),
            ],
        };
        if let Some(wikidata) = &self.wikidata {
            place.push(format!(
                r#""wikidata":{}"#,
                serde_json::to_string(wikidata).unwrap_or_default()
            ));
        }
        let geometry = if let [polygon] = self.polygons.as_slice() {
            format!(
                r#"{{"type":"Polygon","coordinates":{}}}"#,
                polygon_json(polygon)
            )
        } else {
            let list: Vec<String> = self.polygons.iter().map(polygon_json).collect();
            format!(
                r#"{{"type":"MultiPolygon","coordinates":[{}]}}"#,
                list.join(",")
            )
        };
        // A neighbourhood's own label goes in the middle of its outline.
        let label_point = match &self.label {
            Some(_) if self.kind == "neighbourhood" => format!(
                r#","labelPoint":[{},{}]"#,
                coordinate(self.point[0]),
                coordinate(self.point[1])
            ),
            _ => String::new(),
        };
        let related = if self.related.is_empty() {
            String::new()
        } else {
            format!(
                r#","relatedLandmarks":{}"#,
                serde_json::to_string(&self.related).unwrap_or_default()
            )
        };
        format!(
            r#"{{"type":"Feature","bbox":[{}],"properties":{{"osm":"{osm}","place":{{{}}}{label_point}{related}}},"geometry":{geometry}}}"#,
            bbox.iter()
                .map(|value| coordinate(*value))
                .collect::<Vec<_>>()
                .join(","),
            place.join(",")
        )
    }
}

/// A park, reserve, garden, campus or Indigenous land that may share a neighbourhood's name.
struct Landmark {
    osm: String,
    kind: String,
    /// Its name, as [`normalize`] gives it.
    name: String,
    shape: Shape,
}

/// The kind of a place that can be grouped with an area of the same name.
fn landmark_kind(tags: &std::collections::BTreeMap<String, String>) -> Option<String> {
    place_kind(tags).filter(|kind| NAMED_AREA_KINDS.contains(&kind.as_str()))
}

/// A name for comparing, as the web app's `normalize` makes it: lower case, the common accents
/// and apostrophes dropped, anything but letters and digits a single space.
pub fn normalize(text: &str) -> String {
    let mut out = String::new();
    let mut space = false;
    for character in text.chars().flat_map(char::to_lowercase) {
        if matches!(character, '\'' | '\u{2019}') || is_combining(character) {
            continue;
        }
        if character.is_alphanumeric() {
            if space && !out.is_empty() {
                out.push(' ');
            }
            space = false;
            out.push(fold_accent(character));
        } else {
            space = true;
        }
    }
    out
}

fn is_combining(character: char) -> bool {
    matches!(u32::from(character), 0x0300..=0x036F)
}

fn fold_accent(character: char) -> char {
    match character {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
        'ç' => 'c',
        'è' | 'é' | 'ê' | 'ë' => 'e',
        'ì' | 'í' | 'î' | 'ï' => 'i',
        'ñ' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
        'ù' | 'ú' | 'û' | 'ü' => 'u',
        'ý' | 'ÿ' => 'y',
        other => other,
    }
}

/// Groups each area with the landmarks of its name whose outline overlaps it, and with the
/// points of the same name and kind inside either, as the Node build's `matchLandmarks` did.
fn relate_landmarks(outlines: &mut [Outline], landmarks: &[Landmark]) {
    let boundaries: HashSet<String> = outlines.iter().map(|outline| outline.osm.clone()).collect();
    let mut named: HashMap<String, Vec<usize>> = HashMap::new();
    for (index, outline) in outlines.iter().enumerate() {
        named
            .entry(normalize(&outline.name))
            .or_default()
            .push(index);
    }
    let candidates: Vec<&Landmark> = landmarks
        .iter()
        .filter(|landmark| {
            !boundaries.contains(&landmark.osm) && named.contains_key(&landmark.name)
        })
        .collect();
    for landmark in candidates
        .iter()
        .filter(|landmark| !landmark.osm.starts_with("node/"))
    {
        let Shape::Polygons(polygons) = &landmark.shape else {
            continue;
        };
        for &index in &named[&landmark.name] {
            let outline = &outlines[index];
            let overlaps = polygons.iter().any(|polygon| {
                outline
                    .polygons
                    .iter()
                    .any(|area| polygons_overlap(polygon, area))
            });
            if !overlaps {
                continue;
            }
            let mut group: Vec<String> = outline.related.clone();
            if !group.contains(&landmark.osm) {
                group.push(landmark.osm.clone());
            }
            for point in candidates.iter().filter(|point| {
                point.osm.starts_with("node/")
                    && point.name == landmark.name
                    && point.kind == landmark.kind
            }) {
                let Shape::Point(at) = point.shape else {
                    continue;
                };
                let inside = polygons
                    .iter()
                    .chain(&outline.polygons)
                    .any(|polygon| polygon_contains(polygon, at));
                if inside && !group.contains(&point.osm) {
                    group.push(point.osm.clone());
                }
            }
            outlines[index].related = group;
        }
    }
}

fn cross([x, y]: [f64; 2], [a, b]: [f64; 2], [c, d]: [f64; 2]) -> f64 {
    (a - x) * (d - y) - (b - y) * (c - x)
}

/// 1 inside the ring, 0 on its edge, -1 outside.
fn ring_location(ring: &[[f64; 2]], point: [f64; 2]) -> i8 {
    let [x, y] = point;
    let mut inside = false;
    for pair in ring.windows(2) {
        let ([a, b], [c, d]) = (pair[0], pair[1]);
        if x >= a.min(c)
            && x <= a.max(c)
            && y >= b.min(d)
            && y <= b.max(d)
            && cross(point, pair[0], pair[1]).abs() < 1e-14
        {
            return 0;
        }
        if (b > y) != (d > y) && x < a + (c - a) * (y - b) / (d - b) {
            inside = !inside;
        }
    }
    if inside { 1 } else { -1 }
}

fn polygon_contains(polygon: &Polygon, point: [f64; 2]) -> bool {
    let Some((outer, holes)) = polygon.split_first() else {
        return false;
    };
    ring_location(outer, point) == 1 && holes.iter().all(|ring| ring_location(ring, point) == -1)
}

fn winding(ring: &[[f64; 2]], hole: bool) -> f64 {
    let Some(&origin) = ring.first() else {
        return 0.0;
    };
    let sum: f64 = ring
        .windows(2)
        .map(|pair| cross(origin, pair[0], pair[1]))
        .sum();
    let sign = if sum > 0.0 {
        1.0
    } else if sum < 0.0 {
        -1.0
    } else {
        0.0
    };
    if hole { -sign } else { sign }
}

fn rings_overlap(first: &[[f64; 2]], second: &[[f64; 2]], same_side: f64) -> bool {
    for one in first.windows(2) {
        let (a, b) = (one[0], one[1]);
        for two in second.windows(2) {
            let (c, d) = (two[0], two[1]);
            let (ab_c, ab_d) = (cross(a, b, c), cross(a, b, d));
            if ab_c * ab_d < 0.0 && cross(c, d, a) * cross(c, d, b) < 0.0 {
                return true;
            }
            if ab_c != 0.0 || ab_d != 0.0 {
                continue;
            }
            // Edges on the same line overlap only when both insides lie on the same side.
            let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
            if same_side * (dx * (d[0] - c[0]) + dy * (d[1] - c[1])) <= 0.0 {
                continue;
            }
            let axis = usize::from(dx.abs() < dy.abs());
            if a[axis].min(b[axis]).max(c[axis].min(d[axis]))
                < a[axis].max(b[axis]).min(c[axis].max(d[axis]))
            {
                return true;
            }
        }
    }
    false
}

fn polygons_overlap(a: &Polygon, b: &Polygon) -> bool {
    let (Some(outer_a), Some(outer_b)) = (a.first(), b.first()) else {
        return false;
    };
    outer_a.iter().any(|&point| polygon_contains(b, point))
        || outer_b.iter().any(|&point| polygon_contains(a, point))
        || a.iter().enumerate().any(|(i, ring)| {
            b.iter().enumerate().any(|(j, other)| {
                rings_overlap(ring, other, winding(ring, i > 0) * winding(other, j > 0))
            })
        })
}
