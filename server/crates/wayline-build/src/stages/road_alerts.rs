//! The `road-alerts` stage: what guidance warns a driver about ahead (railway crossings, speed
//! bumps and school zones), in grid cells the web app loads around the next part of a route.
//!
//! Railway crossings come from `railway=level_crossing`, speed bumps from the `traffic_calming`
//! values that a car goes over, and school zones from `hazard=school_zone`. Most are nodes on a
//! road, and become points; a stretch of road with the tag becomes a line. Coordinates keep six
//! decimals, so a point still lies on the route that passes it and on no other road. Points on
//! railways that are gone are left out. A line is in every cell one of its points is in.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use osmpbf::{Element, ElementReader};

use super::map_details::{CELL_SIZE, cell_of};
use crate::{
    stage::{Context, Stage, replace_folder, write_atomically},
    tiles::js_round,
};

/// The folder of grid cells, inside the work folder; served beside the web app at
/// `/maps/road-alerts/`.
pub const ROAD_ALERTS_FOLDER: &str = "site/maps/road-alerts";

/// Traffic calming a car goes over. The rest narrows or bends the road.
const BUMPS: [&str; 5] = ["bump", "hump", "table", "cushion", "mini_bumps"];
/// Railways no train uses. A crossing point often outlives the track.
const GONE: [&str; 6] = [
    "abandoned",
    "construction",
    "disused",
    "dismantled",
    "proposed",
    "razed",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Alert {
    RailCrossing,
    SpeedBump,
    SchoolZone,
}

impl Alert {
    fn name(self) -> &'static str {
        match self {
            Self::RailCrossing => "rail_crossing",
            Self::SpeedBump => "speed_bump",
            Self::SchoolZone => "school_zone",
        }
    }
}

/// Whether one of the values of a tag, which `;` separates, is in a list.
fn has(value: Option<&&str>, wanted: &[&str]) -> bool {
    value.is_some_and(|value| value.split(';').any(|one| wanted.contains(&one.trim())))
}

/// What a node or a stretch of road warns of. Something can be more than one, such as a raised
/// crosswalk in a school zone.
fn alerts_of(tags: &HashMap<&str, &str>) -> Vec<Alert> {
    [
        (
            Alert::RailCrossing,
            has(tags.get("railway"), &["level_crossing"]),
        ),
        (Alert::SpeedBump, has(tags.get("traffic_calming"), &BUMPS)),
        (Alert::SchoolZone, has(tags.get("hazard"), &["school_zone"])),
    ]
    .into_iter()
    .filter_map(|(alert, there)| there.then_some(alert))
    .collect()
}

/// A point as the extract stores it, in ten-millionths of a degree.
type Fixed = [i32; 2];

/// Rounded to six decimals, about 10 cm.
fn degrees([lon, lat]: Fixed) -> [f64; 2] {
    [lon, lat].map(|value| js_round(f64::from(value) / 10.0) / 1e6)
}

/// The features of each cell, as GeoJSON, and how many there are of each kind.
#[derive(Debug, Default)]
struct Found {
    cells: BTreeMap<String, Vec<String>>,
    rail_crossings: usize,
    speed_bumps: usize,
    school_zones: usize,
}

impl Found {
    fn add(&mut self, alert: Alert, points: &[[f64; 2]]) {
        let list: Vec<String> = points
            .iter()
            .map(|[lon, lat]| format!("[{lon},{lat}]"))
            .collect();
        let (geometry, coordinates) = match list.as_slice() {
            [one] => ("Point", one.clone()),
            many => ("LineString", format!("[{}]", many.join(","))),
        };
        let name = alert.name();
        let feature = format!(
            r#"{{"type":"Feature","properties":{{"alert":"{name}"}},"geometry":{{"type":"{geometry}","coordinates":{coordinates}}}}}"#
        );
        let mut cells: Vec<String> = points.iter().map(|point| cell_of(*point)).collect();
        cells.sort();
        cells.dedup();
        for cell in cells {
            self.cells.entry(cell).or_default().push(feature.clone());
        }
        match alert {
            Alert::RailCrossing => self.rail_crossings += 1,
            Alert::SpeedBump => self.speed_bumps += 1,
            Alert::SchoolZone => self.school_zones += 1,
        }
    }
}

/// Builds the road alerts.
#[derive(Debug, Clone, Copy)]
pub struct RoadAlerts;

impl Stage for RoadAlerts {
    fn name(&self) -> &'static str {
        "road-alerts"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(ROAD_ALERTS_FOLDER)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let found = read_alerts(&context.extract)?;
        replace_folder(&context.work_file(ROAD_ALERTS_FOLDER), |folder| {
            fs::create_dir_all(folder)?;
            for (name, features) in &found.cells {
                let features = features.join(",");
                fs::write(
                    folder.join(format!("{name}.json")),
                    format!(r#"{{"type":"FeatureCollection","features":[{features}]}}"#) + "\n",
                )?;
            }
            write_atomically(&folder.join("cells.json"), |part| {
                let list = serde_json::to_string(&found.cells.keys().collect::<Vec<_>>())?;
                fs::write(
                    part,
                    format!(r#"{{"size":{CELL_SIZE},"cells":{list}}}"#) + "\n",
                )?;
                Ok(())
            })
        })?;
        tracing::info!(
            cells = found.cells.len(),
            rail_crossings = found.rail_crossings,
            speed_bumps = found.speed_bumps,
            school_zones = found.school_zones,
            "wrote road alert cells"
        );
        Ok(())
    }
}

/// What the extract's nodes and roads give, before the roads' positions are known.
#[derive(Default)]
struct Marked {
    points: Vec<(i64, Vec<Alert>, Fixed)>,
    lines: Vec<(Vec<Alert>, Vec<i64>)>,
    /// The railway crossings, and those of them on a railway in use and on one that is gone.
    crossings: HashSet<i64>,
    in_use: HashSet<i64>,
    gone: HashSet<i64>,
}

impl Marked {
    fn node(&mut self, id: i64, at: Fixed, tags: &HashMap<&str, &str>) {
        let alerts = alerts_of(tags);
        if alerts.contains(&Alert::RailCrossing) {
            self.crossings.insert(id);
        }
        if !alerts.is_empty() {
            self.points.push((id, alerts, at));
        }
    }

    /// Nodes come before ways in an extract, so the crossings are known by now.
    fn way(&mut self, refs: &[i64], tags: &HashMap<&str, &str>) {
        if let Some(railway) = tags.get("railway") {
            let railways = if GONE.contains(railway) {
                &mut self.gone
            } else {
                &mut self.in_use
            };
            railways.extend(refs.iter().filter(|id| self.crossings.contains(id)));
        }
        if !tags.contains_key("highway") || tags.get("area") == Some(&"yes") {
            return;
        }
        let mut alerts = alerts_of(tags);
        alerts.retain(|alert| *alert != Alert::RailCrossing);
        if !alerts.is_empty() {
            self.lines.push((alerts, refs.to_vec()));
        }
    }

    /// Whether a point warns of something that is still there.
    fn stands(&self, id: i64, alert: Alert) -> bool {
        alert != Alert::RailCrossing || !self.gone.contains(&id) || self.in_use.contains(&id)
    }
}

/// Calls `with` for each node, however the extract packs them.
fn each_node(element: &Element<'_>, mut with: impl FnMut(i64, Fixed, HashMap<&str, &str>)) {
    match element {
        Element::Node(n) => with(
            n.id(),
            [n.decimicro_lon(), n.decimicro_lat()],
            n.tags().collect(),
        ),
        Element::DenseNode(n) => with(
            n.id(),
            [n.decimicro_lon(), n.decimicro_lat()],
            n.tags().collect(),
        ),
        _ => {}
    }
}

fn open(extract: &Path) -> anyhow::Result<ElementReader<impl std::io::Read + Send>> {
    ElementReader::from_path(extract).with_context(|| format!("opening {}", extract.display()))
}

fn read_marked(extract: &Path) -> anyhow::Result<Marked> {
    let mut marked = Marked::default();
    open(extract)?
        .for_each(|element| {
            each_node(&element, |id, at, tags| marked.node(id, at, &tags));
            if let Element::Way(way) = element {
                marked.way(&way.refs().collect::<Vec<_>>(), &way.tags().collect());
            }
        })
        .context("reading the extract's nodes and roads")?;
    Ok(marked)
}

/// Where the nodes of the marked roads are.
fn read_positions(extract: &Path, marked: &Marked) -> anyhow::Result<HashMap<i64, [f64; 2]>> {
    let needed: HashSet<i64> = marked
        .lines
        .iter()
        .flat_map(|(_, refs)| refs.iter().copied())
        .collect();
    let mut positions = HashMap::with_capacity(needed.len());
    if needed.is_empty() {
        return Ok(positions);
    }
    open(extract)?
        .for_each(|element| {
            each_node(&element, |id, at, _| {
                if needed.contains(&id) {
                    positions.insert(id, degrees(at));
                }
            });
        })
        .context("reading the extract's road nodes")?;
    Ok(positions)
}

fn read_alerts(extract: &Path) -> anyhow::Result<Found> {
    let marked = read_marked(extract)?;
    let positions = read_positions(extract, &marked)?;
    let mut found = Found::default();
    for (id, alerts, at) in &marked.points {
        let standing = alerts.iter().filter(|alert| marked.stands(*id, **alert));
        standing.for_each(|alert| found.add(*alert, &[degrees(*at)]));
    }
    for (alerts, refs) in &marked.lines {
        // An extract can cut a road short; the part inside it still counts.
        let mut line: Vec<[f64; 2]> = refs
            .iter()
            .filter_map(|id| positions.get(id))
            .copied()
            .collect();
        line.dedup();
        if line.len() >= 2 {
            alerts.iter().for_each(|alert| found.add(*alert, &line));
        }
    }
    Ok(found)
}
