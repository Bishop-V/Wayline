//! Reads the roads and crossings the markings need out of the extract.

use super::areas::{Plaza, Spot, bay, bay_markings, plaza, plaza_markings, spot, spot_markings};
use super::crossings::paint_colour;
use super::garages::Garages;
use super::tracks::{Track, track};
use super::*;

/// A road that is drawn along, as the Node script's Osmium export gave it.
#[derive(Debug)]
pub(super) struct LaneRoad {
    pub(super) coordinates: Vec<[f64; 2]>,
    pub(super) nodes: Vec<i64>,
    pub(super) tags: BTreeMap<String, String>,
}

/// Where a road passes a node that a crosswalk may be on.
#[derive(Debug, Clone, Copy)]
struct Passing {
    before: i64,
    after: i64,
    /// The road's kind, which sets its width once the node's position is known.
    highway: &'static str,
}

/// The kinds of road, by their `highway` tag, that a crosswalk can cross.
const CROSSED: [&str; 16] = [
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "tertiary",
    "motorway_link",
    "trunk_link",
    "primary_link",
    "secondary_link",
    "tertiary_link",
    "residential",
    "unclassified",
    "living_street",
    "road",
    "service",
    "busway",
];

/// What the markings need from the extract.
pub(super) struct Roads {
    /// Roads with lane or sidewalk tags.
    pub(super) roads: Vec<LaneRoad>,
    pub(super) table: Table,
    pub(super) crosswalks: Vec<Marking>,
    /// The junctions on one-way roads.
    pub(super) junctions: Vec<Marking>,
    /// The sidewalks and footpaths that say what they are made of.
    pub(super) paths: Vec<Marking>,
    /// Explicitly mapped lowered or flush pedestrian kerbs.
    pub(super) kerbs: Vec<Marking>,
    /// Speed bumps and the like.
    pub(super) bumps: Vec<Marking>,
    /// Parking spots and paved squares.
    pub(super) areas: Vec<Marking>,
    /// The entrances to parking garages.
    pub(super) garages: Vec<Marking>,
    /// Railway tracks, and embankments mapped as lines.
    pub(super) tracks: Vec<Marking>,
}

const LANE_KEYS: [&str; 4] = [
    "lanes",
    "turn:lanes",
    "turn:lanes:forward",
    "turn:lanes:backward",
];

/// A crossing mapped as a footway or cycleway across the road.
struct CrossingWay {
    nodes: Vec<i64>,
    style: Style,
    cycle: bool,
}

/// A sidewalk or footpath with a look of its own.
struct SurfacedPath {
    nodes: Vec<i64>,
    path: &'static str,
    surface: &'static str,
}

/// The path a way draws as and its look, where its `surface` says one that isn't the usual.
fn surfaced<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> Option<(&'static str, &'static str)> {
    let look = surface_look(tag("surface")?)?;
    let hidden = ["bridge", "tunnel", "covered", "area", "indoor"]
        .into_iter()
        .any(|key| tag(key).is_some_and(|value| value != "no"));
    let path = match (tag("highway")?, tag("footway")) {
        ("footway" | "path", Some("sidewalk")) => "sidewalk",
        (_, Some("crossing")) => return None,
        ("footway" | "pedestrian", _) => "footpath",
        _ => return None,
    };
    (!hidden && !(path == "sidewalk" && look == DEFAULT_SIDEWALK)).then_some((path, look))
}

/// What a bike path of its own says about how it looks. Nothing is kept for one that says nothing,
/// which the basemap already draws.
fn painted<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> Option<BikeLook> {
    let cycleway = tag("highway")? == "cycleway";
    let bikes = cycleway
        || (matches!(tag("highway")?, "path" | "footway") && tag("bicycle") == Some("designated"));
    let hidden = ["tunnel", "covered", "area", "indoor"]
        .into_iter()
        .any(|key| tag(key).is_some_and(|value| value != "no"));
    let crossing = [tag("cycleway"), tag("footway"), tag("path")].contains(&Some("crossing"));
    if !bikes || hidden || crossing {
        return None;
    }
    // Only a `cycleway` says more than its paint: on another path these would make it a bike path.
    let look = BikeLook {
        segregated: tag("segregated") == Some("yes"),
        colour: tag("surface:colour").and_then(paint_colour),
        shared: cycleway && matches!(tag("foot"), Some("designated" | "yes")),
        surface: tag("surface").filter(|_| cycleway).and_then(surface_look),
        lines: cycleway && tag("lane_markings") == Some("yes"),
    };
    (look != BikeLook::default()).then_some(look)
}

/// Whether the way is a bike path of its own, on the ground.
fn on_the_ground_for_bikes<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> bool {
    tag("highway") == Some("cycleway")
        && tag("cycleway") != Some("crossing")
        && !["bridge", "tunnel", "covered", "area", "indoor"]
            .into_iter()
            .any(|key| tag(key).is_some_and(|value| value != "no"))
}

/// How a bike path of its own looks, as far as the map says.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct BikeLook {
    segregated: bool,
    colour: Option<&'static str>,
    shared: bool,
    surface: Option<&'static str>,
    lines: bool,
}

/// A bike path with something said about how it looks.
struct PaintedPath {
    nodes: Vec<i64>,
    look: BikeLook,
}

/// How a node that slows traffic is drawn, from its `traffic_calming`.
fn bump_style(value: &str) -> Option<&'static str> {
    value
        .split(';')
        .map(str::trim)
        .find_map(|token| match token {
            "bump" | "mini_bumps" | "yes" => Some("bump"),
            "hump" | "dynamic_bump" => Some("hump"),
            "table" | "choked_table" | "raised_crossing" => Some("table"),
            "cushion" | "double_cushion" => Some("cushion"),
            "rumble_strip" | "rumble_strips" => Some("rumble_strip"),
            _ => None,
        })
}

/// The roads kept in full, the crossing ways and the crossing points.
#[derive(Default)]
struct Mapped {
    roads: Vec<(Vec<i64>, BTreeMap<String, String>)>,
    crossing_ways: Vec<CrossingWay>,
    /// The nodes of one-way roads, which the map draws arrows along.
    one_way: HashSet<i64>,
    /// Each `highway=crossing` node that doesn't say `crossing=no`.
    points: HashMap<i64, Style>,
    paths: Vec<SurfacedPath>,
    painted: Vec<PaintedPath>,
    /// The nodes of each bike path of its own on the ground, which may run inside a road.
    bike_paths: Vec<Vec<i64>>,
    /// Explicitly mapped lowered or flush pedestrian kerbs: `(node_id, kerb, tactile)`.
    kerbs: Vec<(i64, &'static str, bool)>,
    /// Nodes that slow traffic: `(node_id, style)`.
    bumps: Vec<(i64, &'static str)>,
    spots: Vec<Spot>,
    plazas: Vec<Plaza>,
    /// The nodes of each outline of parking beside a street.
    bays: Vec<Vec<i64>>,
    garages: Garages,
    /// The nodes of each track, or of an embankment's line where there is no track.
    tracks: Vec<(Vec<i64>, Option<Track>)>,
}

impl Mapped {
    /// Keeps a way that outlines a parking spot or a paved square.
    fn read_area(&mut self, way: &osmpbf::Way<'_>) {
        let tag = |key: &str| way.tags().find(|(k, _)| *k == key).map(|(_, v)| v);
        if tag("amenity").is_none() && tag("area").is_none() && tag("area:highway").is_none() {
            return;
        }
        let nodes: Vec<i64> = way.refs().collect();
        self.spots.extend(spot(&nodes, tag));
        self.plazas.extend(plaza(&nodes, tag));
        self.bays.extend(bay(&nodes, tag));
    }
}

fn open_extract(extract: &Path) -> anyhow::Result<ElementReader<std::io::BufReader<fs::File>>> {
    ElementReader::from_path(extract).with_context(|| format!("opening {}", extract.display()))
}

fn read_mapped(extract: &Path) -> anyhow::Result<Mapped> {
    let mut mapped = Mapped::default();
    let point = |id: i64, tags: &mut dyn Iterator<Item = (&str, &str)>, mapped: &mut Mapped| {
        let tags: Vec<(&str, &str)> = tags.collect();
        let tag = |key: &str| tags.iter().find(|(k, _)| *k == key).map(|(_, v)| *v);
        mapped.garages.read_node(id, tag);
        if let Some(style) = tag("traffic_calming").and_then(bump_style) {
            mapped.bumps.push((id, style));
        }
        if tag("highway") == Some("crossing") && tag("crossing") != Some("no") {
            mapped.points.insert(id, crossing_style(tag));
        }
        if matches!(tag("barrier"), Some("kerb")) || matches!(tag("highway"), Some("crossing")) {
            let kerb = match tag("kerb") {
                Some("lowered") => Some("lowered"),
                Some("flush") => Some("flush"),
                _ => None,
            };
            let underground = tag("tunnel").is_some_and(|v| v != "no")
                || tag("indoor").is_some_and(|v| v != "no")
                || tag("layer")
                    .and_then(|v| v.parse::<i32>().ok())
                    .is_some_and(|layer| layer < 0);
            if let (Some(kerb), false) = (kerb, underground) {
                let tactile = tag("tactile_paving") == Some("yes");
                mapped.kerbs.push((id, kerb, tactile));
            }
        }
    };
    open_extract(extract)?
        .for_each(|element| match element {
            Element::Node(n) => point(n.id(), &mut n.tags(), &mut mapped),
            Element::DenseNode(n) => point(n.id(), &mut n.tags(), &mut mapped),
            Element::Way(way) => {
                let mut wanted = false;
                let mut crossing = false;
                for (key, value) in way.tags() {
                    wanted |= LANE_KEYS.contains(&key)
                        || key.starts_with("sidewalk")
                        || key == "cycleway"
                        || key.starts_with("cycleway:");
                    crossing |= matches!(key, "footway" | "cycleway") && value == "crossing";
                }
                let tag = |key: &str| way.tags().find(|(k, _)| *k == key).map(|(_, v)| v);
                if crossing && tag("highway").is_some() && tag("crossing") != Some("no") {
                    mapped.crossing_ways.push(CrossingWay {
                        nodes: way.refs().collect(),
                        style: crossing_style(tag),
                        cycle: tag("cycleway") == Some("crossing"),
                    });
                }
                if on_the_ground_for_bikes(tag) {
                    mapped.bike_paths.push(way.refs().collect());
                }
                if let Some(look) = painted(tag) {
                    mapped.painted.push(PaintedPath {
                        nodes: way.refs().collect(),
                        look,
                    });
                }
                if let Some((path, surface)) = surfaced(tag) {
                    mapped.paths.push(SurfacedPath {
                        nodes: way.refs().collect(),
                        path,
                        surface,
                    });
                }
                mapped.read_area(&way);
                let track = track(tag);
                if track.is_some() || tag("man_made") == Some("embankment") {
                    mapped.tracks.push((way.refs().collect(), track));
                }
                if tag("highway").is_some_and(is_junction_road) && is_one_way(tag) {
                    mapped.one_way.extend(way.refs());
                }
                if wanted {
                    let tags: BTreeMap<String, String> = way
                        .tags()
                        .map(|(k, v)| (k.to_owned(), v.to_owned()))
                        .collect();
                    let drawn = lane_layout(&tags).is_some()
                        || (sidewalk_sides(&tags) != [false, false]
                            && tags
                                .get("highway")
                                .is_some_and(|highway| CROSSED.contains(&highway.as_str())))
                        || (has_bike_lane_tag(&tags)
                            && tags
                                .get("highway")
                                .and_then(|highway| Road::of(highway))
                                .is_some());
                    if drawn {
                        mapped.roads.push((way.refs().collect(), tags));
                    }
                }
            }
            Element::Relation(_) => {}
        })
        .context("reading the extract's roads and crossings")?;
    Ok(mapped)
}

/// Reads which way the lane through each garage entrance goes. Only a pass when there is one.
fn read_lanes(extract: &Path, garages: &mut Garages) -> anyhow::Result<()> {
    if garages.is_empty() {
        return Ok(());
    }
    open_extract(extract)?
        .for_each(|element| {
            let Element::Way(way) = element else { return };
            if let Some((_, highway)) = way.tags().find(|(key, _)| *key == "highway") {
                garages.read_way(highway, &way.refs().collect::<Vec<i64>>());
            }
        })
        .context("reading the lanes through garage entrances")
}

/// How many road ends meet at each node of the kept roads, and the roads through each node that
/// may have a crosswalk, in node order so the output is the same every time.
type Meetings = (HashMap<i64, u8>, BTreeMap<i64, Vec<Passing>>);

/// Reads them from the extract.
fn read_meetings(
    extract: &Path,
    kept: &HashSet<i64>,
    crossed: &HashSet<i64>,
) -> anyhow::Result<Meetings> {
    let mut arms: HashMap<i64, u8> = HashMap::new();
    let mut passing: BTreeMap<i64, Vec<Passing>> = BTreeMap::new();
    open_extract(extract)?
        .for_each(|element| {
            let Element::Way(way) = element else { return };
            let tag = |key: &str| way.tags().find(|(k, _)| *k == key).map(|(_, v)| v);
            let Some(highway) = tag("highway") else {
                return;
            };
            let junction_road = is_junction_road(highway);
            let crossable = CROSSED
                .into_iter()
                .find(|kind| *kind == highway)
                .filter(|_| {
                    !["bridge", "tunnel", "covered", "area"]
                        .into_iter()
                        .any(|key| tag(key).is_some_and(|value| value != "no"))
                });
            if !junction_road && crossable.is_none() {
                return;
            }
            let ids: Vec<i64> = way.refs().collect();
            let closed = ids.len() > 2 && ids.first() == ids.last();
            for (i, id) in ids.iter().enumerate() {
                if closed && i == ids.len() - 1 {
                    continue;
                }
                if junction_road && kept.contains(id) {
                    let ends = if !closed && (i == 0 || i == ids.len() - 1) {
                        1
                    } else {
                        2
                    };
                    let count = arms.entry(*id).or_insert(0);
                    *count = count.saturating_add(ends);
                }
                if let Some(highway) = crossable.filter(|_| crossed.contains(id)) {
                    let before = i.checked_sub(1).map(|at| ids[at]);
                    let before = before.or_else(|| closed.then(|| ids[ids.len() - 2]));
                    passing.entry(*id).or_default().push(Passing {
                        before: before.unwrap_or(*id),
                        after: ids.get(i + 1).copied().unwrap_or(*id),
                        highway,
                    });
                }
            }
        })
        .context("reading the extract's road nodes")?;
    Ok((arms, passing))
}

/// Whether traffic on a road goes one way only.
fn is_one_way<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> bool {
    matches!(tag("oneway"), Some("yes" | "1" | "true" | "-1"))
        || (tag("highway") == Some("motorway") && tag("oneway") != Some("no"))
}

/// A crosswalk at every node where a road meets a mapped crossing way or has a crossing point,
/// once each.
fn crosswalks(
    mapped: &Mapped,
    passing: &BTreeMap<i64, Vec<Passing>>,
    positions: &HashMap<i64, [f64; 2]>,
) -> Vec<Marking> {
    let mut through: HashMap<i64, Vec<(usize, usize)>> = HashMap::new();
    for (way, crossing) in mapped.crossing_ways.iter().enumerate() {
        for (at, id) in crossing.nodes.iter().enumerate() {
            if passing.contains_key(id) {
                through.entry(*id).or_default().push((way, at));
            }
        }
    }
    let mut markings = Vec::new();
    for (id, roads) in passing {
        let ways = through.get(id).map(Vec::as_slice).unwrap_or_default();
        let point = mapped.points.get(id);
        if ways.is_empty() && point.is_none() {
            continue;
        }
        let Some(&here) = positions.get(id) else {
            continue;
        };
        let projection = Projection::new(here);
        let local = |id: &i64| positions.get(id).map(|position| projection.to(*position));
        // The widest road through the node is the one the stripes have to cover.
        let widest = roads
            .iter()
            .filter_map(|road| Some((road_width(road.highway, here[1])?, road)))
            .max_by(|a, b| a.0.total_cmp(&b.0));
        let Some((width, road)) = widest else {
            continue;
        };
        let (Some(before), Some(after)) = (local(&road.before), local(&road.after)) else {
            continue;
        };
        let mut arms: Vec<Vec<[f64; 2]>> = Vec::new();
        let mut style = None;
        let mut cycle = false;
        for &(way, at) in ways {
            let crossing = &mapped.crossing_ways[way];
            let back = crossing.nodes[..=at].iter().rev().filter_map(local);
            arms.push(back.collect());
            arms.push(crossing.nodes[at..].iter().filter_map(local).collect());
            cycle |= crossing.cycle;
            style = Some(style.map_or(crossing.style, |style: Style| {
                style.or_more_exact(crossing.style)
            }));
        }
        let mut style = match (style, point) {
            (Some(way), Some(&node)) => way.or_more_exact(node),
            (Some(way), None) => way,
            (None, Some(&node)) => node,
            (None, None) => continue,
        };
        if cycle && !style.unmarked() {
            style = Style::CYCLE;
        }
        let along = [after[0] - before[0], after[1] - before[1]];
        markings.push(Marking::Crossing {
            style,
            line: crosswalk_line(along, width, &arms)
                .into_iter()
                .map(|point| projection.from(point))
                .collect(),
        });
    }
    markings
}

pub(super) fn read_roads(extract: &Path) -> anyhow::Result<Roads> {
    // First the roads with lane or sidewalk tags, the crossing ways and the crossing points.
    let mut mapped = read_mapped(extract)?;
    let kept: HashSet<i64> = mapped
        .roads
        .iter()
        .flat_map(|(refs, _)| refs.iter().copied())
        .chain(mapped.one_way.iter().copied())
        .collect();
    let crossed: HashSet<i64> = mapped
        .crossing_ways
        .iter()
        .flat_map(|way| way.nodes.iter().copied())
        .chain(mapped.points.keys().copied())
        .collect();

    // Then every road end that meets them, and the roads that pass each possible crosswalk.
    let (arms, passing) = read_meetings(extract, &kept, &crossed)?;
    let mut garages = std::mem::take(&mut mapped.garages);
    read_lanes(extract, &mut garages)?;
    // In node order, so the output is the same every time.
    let mut junction_nodes: Vec<i64> = mapped
        .one_way
        .iter()
        .copied()
        .filter(|id| arms.get(id).is_some_and(|arms| *arms >= 3))
        .collect();
    junction_nodes.sort_unstable();
    let mut kerb_nodes = mapped.kerbs.clone();
    kerb_nodes.sort_unstable_by_key(|(id, _, _)| *id);
    let mut bump_nodes = mapped.bumps.clone();
    bump_nodes.sort_unstable_by_key(|(id, _)| *id);
    let wanted: HashSet<i64> =
        kept.iter()
            .copied()
            .chain(
                mapped
                    .crossing_ways
                    .iter()
                    .flat_map(|way| way.nodes.iter().copied()),
            )
            .chain(
                mapped
                    .paths
                    .iter()
                    .flat_map(|path| path.nodes.iter().copied()),
            )
            .chain(
                mapped
                    .painted
                    .iter()
                    .flat_map(|path| path.nodes.iter().copied()),
            )
            .chain(kerb_nodes.iter().map(|(id, _, _)| *id))
            .chain(bump_nodes.iter().map(|(id, _)| *id))
            .chain(
                mapped
                    .spots
                    .iter()
                    .flat_map(|spot| spot.nodes.iter().copied()),
            )
            .chain(
                mapped
                    .plazas
                    .iter()
                    .flat_map(|plaza| plaza.nodes.iter().copied()),
            )
            .chain(mapped.bays.iter().flatten().copied())
            .chain(mapped.bike_paths.iter().flatten().copied())
            .chain(garages.wanted())
            .chain(
                mapped
                    .tracks
                    .iter()
                    .flat_map(|(nodes, _)| nodes.iter().copied()),
            )
            .chain(passing.iter().flat_map(|(id, roads)| {
                roads.iter().flat_map(|road| [*id, road.before, road.after])
            }))
            .collect();

    // Last the positions of the nodes all of those need.
    let mut positions: HashMap<i64, [f64; 2]> = HashMap::with_capacity(wanted.len());
    let mut node = |id: i64, lon: f64, lat: f64| {
        if wanted.contains(&id) {
            positions.insert(id, [lon, lat]);
        }
    };
    open_extract(extract)?
        .for_each(|element| match element {
            Element::Node(n) => node(n.id(), n.lon(), n.lat()),
            Element::DenseNode(n) => node(n.id(), n.lon(), n.lat()),
            Element::Way(_) | Element::Relation(_) => {}
        })
        .context("reading the extract's node positions")?;

    // Lane lines stop at a crosswalk, whichever way it is mapped.
    let mut table = Table {
        arms,
        crossing: crossed,
        sides: HashMap::new(),
        bike_paths: HashMap::new(),
    };
    for line in mapped
        .bike_paths
        .iter()
        .filter_map(|nodes| line_of(nodes, &positions))
    {
        table.add_bike_path(&line);
    }
    let crosswalks = crosswalks(&mapped, &passing, &positions);
    let junctions = junction_nodes
        .iter()
        .filter_map(|id| positions.get(id))
        .map(|&point| Marking::Junction { point })
        .collect();
    let painted = mapped.painted.iter().filter_map(|path| {
        Some(Marking::BikePath {
            segregated: path.look.segregated,
            colour: path.look.colour,
            shared: path.look.shared,
            surface: path.look.surface,
            lines: path.look.lines,
            line: line_of(&path.nodes, &positions)?,
        })
    });
    let paths = mapped
        .paths
        .iter()
        .filter_map(|path| {
            Some(Marking::Path {
                path: path.path,
                surface: path.surface,
                line: line_of(&path.nodes, &positions)?,
            })
        })
        .chain(painted)
        .collect();
    let kerbs = kerb_nodes
        .into_iter()
        .filter_map(|(id, kerb, tactile)| {
            positions.get(&id).map(|&point| Marking::Kerb {
                point,
                kerb,
                tactile,
            })
        })
        .collect();
    let bumps = bump_nodes
        .into_iter()
        .filter_map(|(id, style)| {
            positions
                .get(&id)
                .map(|&point| Marking::Bump { point, style })
        })
        .collect();
    let mut areas = plaza_markings(&mapped.plazas, &positions);
    areas.extend(spot_markings(&mapped.spots, &positions));
    areas.extend(bay_markings(&mapped.bays, &positions));
    let tracks = mapped
        .tracks
        .iter()
        .filter_map(|(nodes, track)| {
            let line = line_of(nodes, &positions)?;
            Some(match *track {
                Some(track) => Marking::Track { track, line },
                None => Marking::Embankment { line },
            })
        })
        .collect();
    let roads = mapped
        .roads
        .into_iter()
        .filter_map(|(nodes, tags)| {
            Some(LaneRoad {
                coordinates: line_of(&nodes, &positions)?,
                nodes,
                tags,
            })
        })
        .collect();
    Ok(Roads {
        roads,
        table,
        crosswalks,
        junctions,
        paths,
        kerbs,
        bumps,
        areas,
        garages: garages.markings(&positions),
        tracks,
    })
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
