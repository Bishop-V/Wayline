//! The small things inside buildings that the map marks very close in: stairs, lifts,
//! escalators, information, telephones, toilets and baby changing.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};

use anyhow::Context as _;
use osmpbf::{Element, ElementReader};

use super::{coordinate, indoor_levels, number};
use crate::geometry::{Point, Polygon, ring_contains};

/// `access` values that keep toilets off the map, such as those for staff or residents.
pub(crate) const SKIPPED_TOILET_ACCESS: [&str; 2] = ["private", "no"];

/// What a toilet's sign shows, by property name, in the order of their bits.
const TOILET_PROPERTIES: [&str; 5] = ["male", "female", "unisex", "wheelchair", "changing_table"];

/// Kinds of `information=*` that are signs along the way, not somewhere to ask.
const SIGNS: [&str; 5] = ["board", "map", "guidepost", "route_marker", "trail_blaze"];

/// Who a toilet is for and what it has, as bits of [`TOILET_PROPERTIES`].
pub(crate) fn toilet_flags<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> u8 {
    TOILET_PROPERTIES
        .iter()
        .enumerate()
        .filter(|(_, key)| {
            let value = tag(key);
            value == Some("yes") || (**key == "wheelchair" && value == Some("designated"))
        })
        .fold(0, |flags, (bit, _)| flags | 1 << bit)
}

/// The flags as GeoJSON properties, each after a comma and only when true.
pub(crate) fn flags_json(flags: u8) -> String {
    TOILET_PROPERTIES
        .iter()
        .enumerate()
        .filter(|(bit, _)| flags & (1 << bit) != 0)
        .map(|(_, name)| format!(r#","{name}":true"#))
        .collect()
}

/// What an object is, when the map marks it inside a building.
pub fn facility<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> Option<&'static str> {
    if tag("amenity") == Some("toilets") || tag("room") == Some("toilets") {
        let hidden = tag("access").is_some_and(|access| SKIPPED_TOILET_ACCESS.contains(&access));
        return (!hidden).then_some("toilets");
    }
    match tag("highway") {
        Some("steps") if tag("conveying").is_some_and(|value| value != "no") => {
            return Some("escalator");
        }
        Some("steps") => return Some("stairs"),
        Some("elevator") => return Some("elevator"),
        _ => {}
    }
    if tag("indoor").is_some() && (tag("room") == Some("stairs") || tag("stairs") == Some("yes")) {
        return Some("stairs");
    }
    let sign = tag("information").is_some_and(|kind| SIGNS.contains(&kind));
    if (tag("tourism") == Some("information") && !sign) || tag("amenity") == Some("reception_desk")
    {
        return Some("information");
    }
    if tag("amenity") == Some("telephone") {
        return Some("phone");
    }
    (tag("changing_table") == Some("yes")
        || tag("amenity") == Some("changing_table")
        || tag("room") == Some("baby_changing"))
    .then_some("changing")
}

/// The floors an object's `level` and `repeat_on` name.
pub(super) fn floors<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> Vec<f64> {
    let mut levels = indoor_levels(tag("level").unwrap_or_default());
    for level in indoor_levels(tag("repeat_on").unwrap_or_default()) {
        if !levels.contains(&level) {
            levels.push(level);
        }
    }
    levels
}

/// One marked thing.
pub(super) struct Facility {
    pub(super) osm: String,
    pub(super) kind: &'static str,
    pub(super) at: Point,
    pub(super) levels: Vec<f64>,
    pub(super) flags: u8,
    /// Its outline, when it is mapped as an area.
    pub(super) area: Option<Vec<Polygon>>,
}

/// A room and the toilets mapped inside it are one thing: the point stays, with what both say.
pub(super) fn without_repeats(mut all: Vec<Facility>) -> Vec<Facility> {
    let mut repeated = HashSet::new();
    let points: Vec<usize> = (0..all.len()).filter(|&i| all[i].area.is_none()).collect();
    for room in 0..all.len() {
        let Some(polygons) = all[room].area.clone() else {
            continue;
        };
        for &point in &points {
            let same = all[point].kind == all[room].kind
                && all[point]
                    .levels
                    .iter()
                    .any(|level| all[room].levels.contains(level))
                && polygons.iter().any(|polygon| {
                    polygon
                        .first()
                        .is_some_and(|outer| ring_contains(outer, all[point].at))
                });
            if same {
                all[point].flags |= all[room].flags;
                repeated.insert(room);
            }
        }
    }
    all.into_iter()
        .enumerate()
        .filter(|(i, _)| !repeated.contains(i))
        .map(|(_, facility)| facility)
        .collect()
}

impl Facility {
    pub(super) fn to_json(&self) -> String {
        let levels: Vec<String> = self.levels.iter().map(|level| number(*level)).collect();
        format!(
            r#"{{"type":"Feature","geometry":{{"type":"Point","coordinates":[{},{}]}},"properties":{{"osm":"{}","facility":"{}","levels":[{}]{}}}}}"#,
            coordinate(self.at[0]),
            coordinate(self.at[1]),
            self.osm,
            self.kind,
            levels.join(","),
            flags_json(self.flags)
        )
    }
}

/// The point halfway along a line, by length on a flat projection.
fn halfway(line: &[Point]) -> Option<Point> {
    let shrink = line.first()?[1].to_radians().cos();
    let length = |a: &Point, b: &Point| ((b[0] - a[0]) * shrink).hypot(b[1] - a[1]);
    let mut left: f64 = line
        .windows(2)
        .map(|pair| length(&pair[0], &pair[1]))
        .sum::<f64>()
        / 2.0;
    for pair in line.windows(2) {
        let step = length(&pair[0], &pair[1]);
        if step >= left && step > 0.0 {
            let part = left / step;
            return Some([
                pair[0][0] + (pair[1][0] - pair[0][0]) * part,
                pair[0][1] + (pair[1][1] - pair[0][1]) * part,
            ]);
        }
        left -= step;
    }
    line.first().copied()
}

/// Stairs, escalators and lifts mapped as lines, which the shape reader leaves out.
pub(super) fn read_lines(extract: &Path) -> anyhow::Result<Vec<Facility>> {
    let open = || {
        ElementReader::from_path(extract).with_context(|| format!("opening {}", extract.display()))
    };
    let mut ways: Vec<(i64, &'static str, Vec<f64>, Vec<i64>)> = Vec::new();
    open()?
        .for_each(|element| {
            let Element::Way(way) = element else { return };
            let refs: Vec<i64> = way.refs().collect();
            if refs.len() >= 4 && refs.first() == refs.last() {
                return;
            }
            let tags: BTreeMap<&str, &str> = way.tags().collect();
            let tag = |key: &str| tags.get(key).copied();
            let Some(kind @ ("stairs" | "escalator" | "elevator")) = facility(tag) else {
                return;
            };
            let levels = floors(tag);
            if !levels.is_empty() {
                ways.push((way.id(), kind, levels, refs));
            }
        })
        .context("reading the extract's stairs")?;
    let wanted: HashSet<i64> = ways.iter().flat_map(|way| way.3.iter().copied()).collect();
    let mut positions: HashMap<i64, Point> = HashMap::with_capacity(wanted.len());
    if !wanted.is_empty() {
        let mut node = |id: i64, lon: f64, lat: f64| {
            if wanted.contains(&id) {
                positions.insert(id, [lon, lat]);
            }
        };
        open()?
            .for_each(|element| match element {
                Element::Node(n) => node(n.id(), n.lon(), n.lat()),
                Element::DenseNode(n) => node(n.id(), n.lon(), n.lat()),
                Element::Way(_) | Element::Relation(_) => {}
            })
            .context("reading the extract's stair positions")?;
    }
    Ok(ways
        .into_iter()
        .filter_map(|(id, kind, levels, refs)| {
            let line: Vec<Point> = refs
                .iter()
                .filter_map(|id| positions.get(id).copied())
                .collect();
            Some(Facility {
                osm: format!("way/{id}"),
                kind,
                at: halfway(&line)?,
                levels,
                flags: 0,
                area: None,
            })
        })
        .collect())
}
