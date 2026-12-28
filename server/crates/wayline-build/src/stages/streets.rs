//! The `streets` stage: every named street and path, one JSON object a line.
//!
//! OpenStreetMap has a street as many short ways. Those with one name in one town are one street
//! to anyone who looks for it, so they are put together here.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::File,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use osmpbf::{Element, ElementReader};
use serde::{Deserialize, Serialize};
use wayline_places::tags::{aliases, display_name};
use wayline_search::is_street;

use super::{admin_areas::AREAS_FILE, area_set::Areas};
use crate::{
    address::round7,
    geometry::Point,
    stage::{Context, Stage, write_atomically},
};

/// The file this stage writes in the work folder.
pub const STREETS_FILE: &str = "streets.jsonl";

/// The smallest areas that part streets of one name are towns, not the quarters in them.
const TOWN: u8 = 9;
/// An area at this level or above is a state or a country, with many streets of one name.
const STATE: u8 = 4;

/// One street in one town.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Street {
    /// The way in its middle, as `osm:way:45`.
    pub id: String,
    /// Its name.
    pub name: String,
    /// Its other names.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    /// The `highway` tag of the most of it.
    pub kind: String,
    /// A point on it, near its middle.
    pub point: Point,
}

/// Reads the named streets and writes `streets.jsonl`. Three points of each named way wait in
/// memory, so memory grows with the number of those.
#[derive(Debug, Clone, Copy)]
pub struct Streets;

impl Stage for Streets {
    fn name(&self) -> &'static str {
        "streets"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone(), context.work_file(AREAS_FILE)]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(STREETS_FILE)]
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let areas = Areas::read(&context.work_file(AREAS_FILE))?;
        let streets = put_together(read_ways(&context.extract)?, |point| town(&areas, point));
        write_atomically(&context.work_file(STREETS_FILE), |path| {
            let mut out = BufWriter::new(File::create(path)?);
            for street in &streets {
                serde_json::to_writer(&mut out, street)?;
                out.write_all(b"\n")?;
            }
            out.flush()?;
            Ok(())
        })?;
        tracing::info!(streets = streets.len(), "streets read");
        Ok(())
    }
}

/// A named way: where it starts, its middle and where it ends.
struct Way {
    id: i64,
    name: String,
    aliases: Vec<String>,
    kind: String,
    points: [Point; 3],
}

/// The town a point is in. Where there is none, as in the country, a square of about ten
/// kilometres stands for it.
fn town(areas: &Areas, point: Point) -> String {
    let area = areas.containing(point).find(|area| area.level <= TOWN);
    match area {
        Some(area) if area.level > STATE => area.id.clone(),
        _ => format!("{:.1},{:.1}", point[0], point[1]),
    }
}

/// A named way as the extract has it: its tags, and its first, middle and last nodes.
struct Read {
    id: i64,
    tags: BTreeMap<String, String>,
    nodes: [i64; 3],
}

impl Read {
    /// The way, when it is a street or a path and has a name.
    fn named(way: &osmpbf::Way<'_>) -> Option<Self> {
        let street = |(key, value)| key == "highway" && is_street(value);
        if !way.tags().any(street) || !way.tags().any(|(key, _)| key.starts_with("name")) {
            return None;
        }
        let nodes: Vec<i64> = way.refs().collect();
        let [first, .., last] = nodes[..] else {
            return None;
        };
        let tags = way.tags();
        Some(Self {
            id: way.id(),
            tags: tags.map(|(k, v)| (k.to_owned(), v.to_owned())).collect(),
            nodes: [first, nodes[nodes.len() / 2], last],
        })
    }

    /// The same way with where its nodes are, unless the extract lacks one.
    fn placed(mut self, at: &HashMap<i64, Point>) -> Option<Way> {
        let shown = display_name(&self.tags)?;
        // A street with two names has both in one tag.
        let name = shown
            .split(';')
            .map(str::trim)
            .find(|name| !name.is_empty())?;
        let [a, b, c] = self.nodes.map(|node| at.get(&node).copied());
        Some(Way {
            id: self.id,
            aliases: aliases(&self.tags, name),
            name: name.to_owned(),
            kind: self.tags.remove("highway")?,
            points: [a?, b?, c?],
        })
    }
}

fn read_ways(extract: &Path) -> anyhow::Result<Vec<Way>> {
    let mut read = Vec::new();
    ElementReader::from_path(extract)
        .with_context(|| format!("opening {}", extract.display()))?
        .for_each(|element| {
            if let Element::Way(way) = element {
                read.extend(Read::named(&way));
            }
        })
        .context("reading the streets")?;
    let at = places_of(extract, read.iter().flat_map(|way| way.nodes).collect())?;
    let placed = read.into_iter().filter_map(|way| way.placed(&at));
    Ok(placed.collect())
}

/// Where the wanted nodes are.
fn places_of(extract: &Path, wanted: HashSet<i64>) -> anyhow::Result<HashMap<i64, Point>> {
    let mut at = HashMap::with_capacity(wanted.len());
    ElementReader::from_path(extract)
        .with_context(|| format!("opening {}", extract.display()))?
        .for_each(|element| match element {
            Element::Node(node) if wanted.contains(&node.id()) => {
                at.insert(node.id(), [node.lon(), node.lat()]);
            }
            Element::DenseNode(node) if wanted.contains(&node.id()) => {
                at.insert(node.id(), [node.lon(), node.lat()]);
            }
            _ => {}
        })
        .context("reading where the streets are")?;
    Ok(at)
}

/// About how far apart two points are, in degrees of latitude.
fn apart(a: Point, b: Point) -> f64 {
    let east = (b[0] - a[0]) * a[1].to_radians().cos();
    east.hypot(b[1] - a[1])
}

/// The ways with one name in one town as one street each, in the order of the ways' ids.
fn put_together(ways: Vec<Way>, town: impl Fn(Point) -> String) -> Vec<Street> {
    let mut streets: BTreeMap<(String, String), Vec<Way>> = BTreeMap::new();
    for way in ways {
        let key = (way.name.to_lowercase(), town(way.points[1]));
        streets.entry(key).or_default().push(way);
    }
    let mut out: Vec<(i64, Street)> = Vec::with_capacity(streets.len());
    for ways in streets.into_values() {
        let long = |way: &Way| {
            let [a, b, c] = way.points;
            // Never nothing, so that a street always has a middle.
            apart(a, b) + apart(b, c) + 1e-9
        };
        let whole: f64 = ways.iter().map(long).sum();
        let mean = |axis: usize| {
            let sum: f64 = ways.iter().map(|way| way.points[1][axis] * long(way)).sum();
            sum / whole
        };
        let middle = [mean(0), mean(1)];
        let from_middle = |way: &&Way| apart(middle, way.points[1]);
        let Some(central) = ways.iter().min_by(|a, b| {
            from_middle(a)
                .total_cmp(&from_middle(b))
                .then(a.id.cmp(&b.id))
        }) else {
            continue;
        };
        let mut kinds: BTreeMap<&str, f64> = BTreeMap::new();
        let mut aliases: Vec<String> = Vec::new();
        for way in &ways {
            *kinds.entry(&way.kind).or_default() += long(way);
            for alias in &way.aliases {
                if !aliases.contains(alias) {
                    aliases.push(alias.clone());
                }
            }
        }
        let kind = kinds.into_iter().max_by(|a, b| a.1.total_cmp(&b.1));
        out.push((
            central.id,
            Street {
                id: format!("osm:way:{}", central.id),
                name: central.name.clone(),
                aliases,
                kind: kind.map(|(kind, _)| kind.to_owned()).unwrap_or_default(),
                point: central.points[1].map(round7),
            },
        ));
    }
    out.sort_by_key(|(id, _)| *id);
    out.into_iter().map(|(_, street)| street).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn way(id: i64, name: &str, kind: &str, [from, to]: [f64; 2]) -> Way {
        Way {
            id,
            name: name.to_owned(),
            aliases: Vec::new(),
            kind: kind.to_owned(),
            points: [[from, 51.0], [(from + to) / 2.0, 51.0], [to, 51.0]],
        }
    }

    #[test]
    fn the_ways_of_a_street_are_one_street_in_each_town() {
        let ways = vec![
            way(1, "17 Avenue SW", "secondary", [0.0, 0.01]),
            way(2, "17 Avenue SW", "secondary", [0.01, 0.02]),
            way(3, "17 Avenue SW", "residential", [0.02, 0.025]),
            way(4, "17 Avenue SW", "residential", [1.0, 1.01]),
            way(5, "18 Avenue SW", "residential", [0.0, 0.01]),
        ];
        let town = |point: Point| if point[0] < 0.5 { "here" } else { "there" }.to_owned();
        let streets = put_together(ways, town);
        let ids: Vec<&str> = streets.iter().map(|street| street.id.as_str()).collect();
        assert_eq!(ids, ["osm:way:2", "osm:way:4", "osm:way:5"]);
        assert_eq!(streets[0].kind, "secondary");
    }
}
