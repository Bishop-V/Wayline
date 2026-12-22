//! The `rail-lines` stage: the lines of the light rail, subway and tram routes in the extract, for
//! the web map's transit lines layer.
//!
//! The Node build downloaded these from one city's open data portal. This stage reads them from
//! OpenStreetMap instead, so every city the extract covers gets its lines: one feature for each
//! `type=route` relation with `route=light_rail`, `subway` or `tram`, drawn from its member ways
//! (stops and platforms left out), with the route's `ref`, `name` and `colour`.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use osmpbf::{Element, ElementReader, RelMemberType};

use crate::{
    stage::{Context, Stage, write_atomically},
    tiles::js_round,
};

/// The file this stage writes, inside the work folder; served beside the web app at
/// `/maps/rail-lines.geojson`, the name the web map asks for.
pub const RAIL_LINES_FILE: &str = "site/maps/rail-lines.geojson";
/// The same file under the name web apps from 0.3.0 and before ask for. Written beside it for
/// one release, so an older web app still finds its lines.
pub const OLD_RAIL_LINES_FILE: &str = "site/maps/ctrain.geojson";

const ROUTES: [&str; 3] = ["light_rail", "subway", "tram"];
/// Member roles that are stops or platforms rather than track.
const NOT_TRACK: [&str; 6] = [
    "stop",
    "platform",
    "stop_entry_only",
    "stop_exit_only",
    "platform_entry_only",
    "platform_exit_only",
];

/// A route as the extract gives it: its tags and the ways of its track, in order.
struct Route {
    tags: BTreeMap<String, String>,
    ways: Vec<i64>,
}

/// Builds the rail lines.
#[derive(Debug, Clone, Copy)]
pub struct RailLines;

impl Stage for RailLines {
    fn name(&self) -> &'static str {
        "rail-lines"
    }

    fn version(&self) -> u32 {
        // 2: named rail-lines.geojson, with the old name beside it.
        2
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![
            context.work_file(RAIL_LINES_FILE),
            context.work_file(OLD_RAIL_LINES_FILE),
        ]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let features = read_lines(&context.extract)?;
        let count = features.len();
        write_atomically(&context.work_file(RAIL_LINES_FILE), |part| {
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
        let old = context.work_file(OLD_RAIL_LINES_FILE);
        let _ = fs::remove_file(&old);
        fs::copy(context.work_file(RAIL_LINES_FILE), &old)
            .with_context(|| format!("writing {}", old.display()))?;
        tracing::info!(routes = count, "prepared rail lines");
        Ok(())
    }
}

/// A number as JavaScript's JSON writes it, at six decimals.
fn coordinate(value: f64) -> String {
    let rounded = js_round(value * 1e6) / 1e6;
    if rounded == 0.0 {
        "0".to_owned()
    } else {
        format!("{rounded}")
    }
}

fn read_lines(extract: &Path) -> anyhow::Result<Vec<String>> {
    let open = || {
        ElementReader::from_path(extract).with_context(|| format!("opening {}", extract.display()))
    };
    let mut routes: Vec<Route> = Vec::new();
    open()?
        .for_each(|element| {
            let Element::Relation(relation) = element else {
                return;
            };
            let tags: BTreeMap<String, String> = relation
                .tags()
                .map(|(key, value)| (key.to_owned(), value.to_owned()))
                .collect();
            let is_route = tags.get("type").is_some_and(|value| value == "route")
                && tags
                    .get("route")
                    .is_some_and(|value| ROUTES.contains(&value.as_str()));
            if !is_route {
                return;
            }
            let ways = relation
                .members()
                .filter(|member| member.member_type == RelMemberType::Way)
                .filter(|member| !member.role().is_ok_and(|role| NOT_TRACK.contains(&role)))
                .map(|member| member.member_id)
                .collect();
            routes.push(Route { tags, ways });
        })
        .context("reading the extract's routes")?;
    let wanted: HashSet<i64> = routes
        .iter()
        .flat_map(|route| route.ways.iter().copied())
        .collect();

    let mut way_nodes: HashMap<i64, Vec<i64>> = HashMap::new();
    open()?
        .for_each(|element| {
            if let Element::Way(way) = element
                && wanted.contains(&way.id())
            {
                way_nodes.insert(way.id(), way.refs().collect());
            }
        })
        .context("reading the extract's route ways")?;
    let needed: HashSet<i64> = way_nodes.values().flatten().copied().collect();

    let mut positions: HashMap<i64, [f64; 2]> = HashMap::with_capacity(needed.len());
    open()?
        .for_each(|element| match element {
            Element::Node(n) if needed.contains(&n.id()) => {
                positions.insert(
                    n.id(),
                    [
                        f64::from(n.decimicro_lon()) / 1e7,
                        f64::from(n.decimicro_lat()) / 1e7,
                    ],
                );
            }
            Element::DenseNode(n) if needed.contains(&n.id()) => {
                positions.insert(
                    n.id(),
                    [
                        f64::from(n.decimicro_lon()) / 1e7,
                        f64::from(n.decimicro_lat()) / 1e7,
                    ],
                );
            }
            _ => {}
        })
        .context("reading the extract's route nodes")?;

    let mut features = Vec::new();
    for route in routes {
        let mut seen = HashSet::new();
        let lines: Vec<String> = route
            .ways
            .iter()
            .filter(|id| seen.insert(**id))
            .filter_map(|id| way_nodes.get(id))
            .filter_map(|nodes| {
                let points: Vec<String> = nodes
                    .iter()
                    .filter_map(|node| positions.get(node))
                    .map(|[lon, lat]| format!("[{},{}]", coordinate(*lon), coordinate(*lat)))
                    .collect();
                (points.len() >= 2 && points.len() == nodes.len())
                    .then(|| format!("[{}]", points.join(",")))
            })
            .collect();
        if lines.is_empty() {
            continue;
        }
        let text = |key: &str| {
            route
                .tags
                .get(key)
                .map(|value| value.trim())
                .filter(|value| !value.is_empty())
        };
        let mut properties = vec![format!(
            r#""route":{}"#,
            serde_json::to_string(text("route").unwrap_or_default())?
        )];
        for (name, key) in [
            ("route_short_name", "ref"),
            ("route_long_name", "name"),
            ("colour", "colour"),
        ] {
            if let Some(value) = text(key) {
                properties.push(format!(r#""{name}":{}"#, serde_json::to_string(value)?));
            }
        }
        features.push(format!(
            r#"{{"type":"Feature","properties":{{{}}},"geometry":{{"type":"MultiLineString","coordinates":[{}]}}}}"#,
            properties.join(","),
            lines.join(",")
        ));
    }
    Ok(features)
}
