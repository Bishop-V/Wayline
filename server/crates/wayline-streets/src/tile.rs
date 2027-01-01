//! Reads the streets out of the basemap's vector tiles and writes the shapes as one.

use crate::{
    Area, Crossing, Deck, Edge, Footing, Line, Named, Path, Point, SURFACE, Shape, Shapes, Street,
    Styled, Walk, Ways,
    mvt::{FeatureIn, LayerOut, Said, Units, layers},
    plane::{
        Cutter, Measured, cross, crossing_at, dot, intersection, length, ring_area, sub, union,
        unit,
    },
    rail::Rails,
    shade::shaded,
};

/// The basemap's closest zoom, which the streets are read from.
pub const BASEMAP_ZOOM: u8 = 15;
/// The zoom of the tiles written: fine enough that a unit is a pixel at the closest zoom.
pub const ZOOM: u8 = 16;
/// Units across a written tile.
const EXTENT: f64 = 8192.0;
/// How far past its edges a tile is written, in its units.
const BUFFER: f64 = 128.0;
/// The smallest area written, in square units: anything less is a slip of the rounding.
const LEAST: f64 = 8.0;
/// How far, in metres, a tile's shapes depend on what is around it.
pub const MARGIN: f64 = 60.0;
const CIRCUMFERENCE: f64 = 40_075_016.686;
/// `roadWidth` of `src/map-detail.ts`, in pixels at zoom 18.
const PIXELS: [(&str, f64); 4] = [
    ("local", 36.0),
    ("major", 60.0),
    ("highway", 62.0),
    ("service", 24.0),
];

/// Where a written tile is, and how to turn places on the map into metres around its middle.
#[derive(Debug, Clone, Copy)]
pub struct Frame {
    x: u32,
    y: u32,
    /// Metres on the ground across the tile.
    size: f64,
}

impl Frame {
    /// The tile at zoom [`ZOOM`].
    pub fn new(x: u32, y: u32) -> Self {
        let across = f64::from(1_u32 << ZOOM);
        let north = std::f64::consts::PI * (1.0 - 2.0 * (f64::from(y) + 0.5) / across);
        let cos = 1.0 / north.cosh();
        Self {
            x,
            y,
            size: CIRCUMFERENCE * cos / across,
        }
    }
    /// The latitude of the middle of the tile, in degrees.
    pub fn latitude(self) -> f64 {
        let across = f64::from(1_u32 << ZOOM);
        let north = std::f64::consts::PI * (1.0 - 2.0 * (f64::from(self.y) + 0.5) / across);
        north.sinh().atan().to_degrees()
    }
    /// Metres from the middle of the tile, for a place in fractions of the world.
    pub fn metres(self, [x, y]: Point) -> Point {
        let across = f64::from(1_u32 << ZOOM);
        [
            (x * across - f64::from(self.x) - 0.5) * self.size,
            -(y * across - f64::from(self.y) - 0.5) * self.size,
        ]
    }
    fn pixels(self, name: &str) -> f64 {
        let pixels = PIXELS
            .iter()
            .find(|(n, _)| *n == name)
            .map_or(0.0, |(_, p)| *p);
        // A tile of this zoom is 512 pixels across, and four times that at 18.
        pixels * self.size / (512.0 * 4.0)
    }
    /// The basemap tiles whose streets reach this one.
    pub fn sources(self) -> Vec<(u32, u32)> {
        let reach = (MARGIN + 10.0) / self.size;
        let (x, y) = (f64::from(self.x), f64::from(self.y));
        let mut out = Vec::new();
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "tile numbers"
        )]
        for tx in ((x - reach) / 2.0) as u32..=((x + 1.0 + reach) / 2.0) as u32 {
            for ty in ((y - reach) / 2.0) as u32..=((y + 1.0 + reach) / 2.0) as u32 {
                out.push((tx, ty));
            }
        }
        out
    }
    /// The box a tile's shapes depend on: west, south, east, north.
    pub(crate) fn degrees(self) -> [f64; 4] {
        let across = f64::from(1_u32 << ZOOM);
        let reach = MARGIN / self.size;
        let (x, y) = (f64::from(self.x), f64::from(self.y));
        let lon = |x: f64| (x / across - 0.5) * 360.0;
        let lat = |y: f64| {
            (std::f64::consts::PI * (1.0 - 2.0 * y / across))
                .sinh()
                .atan()
                .to_degrees()
        };
        [
            lon(x - reach),
            lat(y + 1.0 + reach),
            lon(x + 1.0 + reach),
            lat(y - reach),
        ]
    }
    pub(crate) fn reaches(self, line: &Line) -> bool {
        let far = self.size / 2.0 + MARGIN;
        let bound = |axis: usize| {
            let low = line.iter().map(|p| p[axis]).fold(f64::MAX, f64::min);
            let high = line.iter().map(|p| p[axis]).fold(f64::MIN, f64::max);
            low <= far && high >= -far
        };
        bound(0) && bound(1)
    }
}

/// Adds the streets of one unpacked basemap tile to what is around `frame`.
pub fn read(ways: &mut Ways, frame: Frame, tile: &[u8], x: u32, y: u32) -> anyhow::Result<()> {
    ways.latitude = frame.latitude();
    let across = f64::from(1_u32 << BASEMAP_ZOOM);
    for layer in layers(tile)? {
        if layer.name == b"pois" {
            for feature in layer.features() {
                let feature = feature?;
                if feature.text("kind") == "parking" && feature.has("name") {
                    let at = layer.point(feature.geometry, x, y, across)?;
                    ways.car_parks.extend(at.map(|at| frame.metres(at)));
                }
            }
            continue;
        }
        if layer.name == b"landuse" {
            for feature in layer.features() {
                let feature = feature?;
                if feature.text("kind") == "pedestrian" {
                    let rings = layer.lines(feature.geometry, x, y, across)?.into_iter();
                    let metres = |ring: Line| ring.into_iter().map(|p| frame.metres(p)).collect();
                    let rings: Shape = rings.map(metres).collect();
                    if rings.iter().any(|ring| frame.reaches(ring)) {
                        ways.areas.push(Area {
                            shape: rings,
                            tile: [x, y],
                        });
                    }
                }
            }
            continue;
        }
        let of: fn(&mut Ways, Frame, &FeatureIn<'_>, Line) = match layer.name {
            b"roads" => file,
            b"buildings" => building,
            b"water" => water,
            _ => continue,
        };
        for feature in layer.features() {
            let feature = feature?;
            for line in layer.lines(feature.geometry, x, y, across)? {
                let line: Line = line.into_iter().map(|p| frame.metres(p)).collect();
                if frame.reaches(&line) {
                    of(ways, frame, &feature, line);
                }
            }
        }
    }
    Ok(())
}

fn building(ways: &mut Ways, _: Frame, feature: &FeatureIn<'_>, line: Line) {
    if feature.text("kind") == "building" {
        ways.buildings.push(line);
    }
}

fn water(ways: &mut Ways, _: Frame, _: &FeatureIn<'_>, line: Line) {
    ways.below.push(line);
}

/// The width class of a street and which of two bridges is likelier on top, or nothing for what
/// isn't a street. Ramps mostly fly over what they lead to.
fn class(feature: &FeatureIn<'_>) -> Option<(&'static str, u8)> {
    let (kind, detail) = (feature.text("kind"), feature.text("kind_detail"));
    Some(match kind {
        "highway" | "major_road" | "minor_road" if feature.has("is_link") => ("local", 4),
        "other" => ("service", 0),
        "minor_road" if detail == "service" => ("service", 0),
        "minor_road" => ("local", 1),
        "major_road" if detail != "trunk" => ("major", 2),
        "highway" | "major_road" => ("highway", 3),
        _ => return None,
    })
}

/// Puts a line of the basemap's roads where its kind belongs.
fn file(ways: &mut Ways, frame: Frame, feature: &FeatureIn<'_>, line: Line) {
    let (bridge, tunnel) = (feature.has("is_bridge"), feature.has("is_tunnel"));
    if let Some((class, rank)) = class(feature) {
        if feature.has("name") {
            ways.street_names.push(feature.text("name").to_owned());
        }
        let width = frame.pixels(class);
        let street = Street { line, width };
        let lane = class == "service";
        match (bridge, tunnel) {
            (true, _) => ways.decks.push(Deck {
                street,
                rank,
                layer: None,
            }),
            (_, true) if lane => ways.tunnel_lanes.push(street),
            (_, true) => ways.tunnels.push(street),
            _ if lane => ways.lanes.push(street),
            _ => ways.streets.push(street),
        }
        return;
    }
    if feature.text("kind") == "rail" {
        if !tunnel {
            ways.below.push(line.clone());
        }
        let detail = feature.text("kind_detail");
        let under = feature.negative("layer") || (detail == "subway" && !bridge);
        if !tunnel && !under && detail != "tram" {
            ways.rail_lines.push(line);
        }
        return;
    }
    if tunnel || feature.text("kind") != "path" {
        return;
    }
    if feature.has("name") {
        ways.named.push(Named {
            line: line.clone(),
            bridge,
            said: feature
                .texts()
                .map(|(key, value)| (key.to_owned(), value.to_owned()))
                .collect(),
        });
    }
    if bridge {
        ways.walkways.push(Styled {
            of: line,
            style: Some(feature.text("kind_detail").to_owned()),
        });
        return;
    }
    let surface = None;
    match feature.text("kind_detail") {
        "sidewalk" => ways.sidewalks.push(Walk { line, surface }),
        "crossing" => ways.crossings.push(Crossing { line, style: None }),
        detail => {
            let mut line = line;
            let oneway = match feature.text("oneway") {
                "yes" => true,
                "-1" => {
                    line.reverse();
                    true
                }
                _ => false,
            };
            let footing = match detail {
                "footway" | "pedestrian" => Footing::Foot,
                "steps" => Footing::Steps,
                "cycleway" => Footing::Cycle,
                "path" | "bridleway" => Footing::Trail,
                _ => return,
            };
            ways.paths.push(Path {
                line,
                footing,
                surface: None,
                oneway: oneway && footing == Footing::Cycle,
                paint: None,
            });
        }
    }
}

/// What a bike path's words say to the map, as properties of its line.
fn looks(words: Option<&str>) -> impl Iterator<Item = (&str, &str)> {
    let said = |word| match word {
        "split" => Some(("split", "yes")),
        "lane" => Some(("lane", "yes")),
        "shared" | "lines" => None,
        word => Some(match word.strip_prefix(SURFACE) {
            Some(made) => ("surface", made),
            None => ("colour", word),
        }),
    };
    words
        .into_iter()
        .flat_map(|words| words.split(' '))
        .filter_map(said)
}

/// Writes one tile, a layer at a time.
struct Writer {
    frame: Frame,
    /// The tile and a little around it.
    bounds: Vec<Shape>,
    inside: Cutter,
    out: Vec<u8>,
}

impl Writer {
    fn new(frame: Frame) -> Self {
        let half = frame.size / 2.0 * (1.0 + 2.0 * BUFFER / EXTENT);
        let corners = [[-half, -half], [half, -half], [half, half], [-half, half]];
        let bounds = vec![vec![corners.to_vec()]];
        Self {
            frame,
            inside: Cutter::new(&bounds),
            bounds,
            out: Vec::new(),
        }
    }
    #[allow(clippy::cast_possible_truncation, reason = "units of a tile")]
    fn units(&self, line: &[Point]) -> Units {
        let size = self.frame.size;
        let unit = |[x, y]: &Point| {
            [
                ((x / size + 0.5) * EXTENT).round() as i64,
                ((0.5 - y / size) * EXTENT).round() as i64,
            ]
        };
        let mut out: Units = line.iter().map(unit).collect();
        out.dedup();
        out
    }
    fn areas(&self, layer: &mut LayerOut, shapes: &Vec<Shape>, said: &Said<'_>) {
        let whole = |ring: &Line| -> Line {
            let units = self.units(ring).into_iter();
            #[allow(clippy::cast_precision_loss, reason = "units of a tile")]
            units.map(|[x, y]| [x as f64, y as f64]).collect()
        };
        // Whole units can bring two sides of a shape onto each other. Joining it again in them
        // leaves no sides that cross, which a map could fill the wrong way.
        let rounded = intersection(shapes, &self.bounds)
            .iter()
            .map(|shape| shape.iter().map(whole).collect())
            .collect();
        for shape in union(&rounded) {
            #[allow(clippy::cast_possible_truncation, reason = "units of a tile")]
            let rings: Vec<Units> = shape
                .iter()
                .filter(|ring| ring_area(ring).abs() > LEAST)
                .map(|ring| ring.iter().map(|p| p.map(|v| v.round() as i64)).collect())
                .collect();
            layer.add(true, &rings, said);
        }
    }
    fn line(&self, layer: &mut LayerOut, line: &[Point], said: &Said<'_>) {
        for part in self.inside.clip(line, true) {
            let part = self.units(&part);
            if part.len() >= 2 {
                layer.add(false, &[part], said);
            }
        }
    }
    /// The straight flights of each of some stairs, for the treads drawn across them, bare where
    /// they meet each other.
    fn treads(&self, layer: &mut LayerOut, stairs: &[(&Line, Vec<(&'static str, &str)>)]) {
        let lines: Vec<&Line> = stairs.iter().map(|(line, _)| *line).collect();
        for (at, (line, said)) in stairs.iter().enumerate() {
            let others = lines.iter().enumerate().filter(|(other, _)| *other != at);
            let meets = meetings(line, others.map(|(_, other)| *other));
            for flight in flights(line, &meets) {
                self.line(layer, &flight, said);
            }
        }
    }

    /// Adds a layer that `fill` puts features in.
    fn layer(&mut self, name: &'static str, fill: impl FnOnce(&Self, &mut LayerOut)) {
        let mut layer = LayerOut::new(name);
        fill(self, &mut layer);
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a whole number"
        )]
        layer.finish(EXTENT as u64, &mut self.out);
    }
}

fn style(style: Option<&str>) -> Vec<(&'static str, &str)> {
    style.map(|style| ("style", style)).into_iter().collect()
}

/// Stairs that have turned this much, in radians, start another flight.
const TURN: f64 = 0.6;
/// The treads stop this far short of a turn, which leaves a plain landing.
const LANDING: f64 = 1.1;

/// Where a step of some stairs meets a step of others at an angle: how far along the first, and how
/// much is left plain on each side of there, which is more where they meet aslant.
fn meeting(own: &[Point], other: &[Point]) -> Option<(f64, f64)> {
    let way = unit(sub(own[1], own[0]))?;
    let their = unit(sub(other[1], other[0]))?;
    // One that goes straight on from another keeps its treads.
    let straight = dot(way, their).abs();
    if straight > TURN.cos() {
        return None;
    }
    let at = crossing_at(own, other)?;
    let reach = LANDING * (1.0 + straight) / cross(way, their).abs();
    Some((length(sub(at, own[0])), reach))
}

/// Where `stairs` cross or meet other stairs, along them.
fn meetings<'a>(stairs: &Line, others: impl Iterator<Item = &'a Line>) -> Vec<(f64, f64)> {
    let along = Measured::new(stairs);
    let others: Vec<&[Point]> = others.flat_map(|other| other.windows(2)).collect();
    let steps = stairs.windows(2).zip(&along.at);
    steps
        .flat_map(|(own, from)| {
            let met = others.iter().filter_map(move |other| meeting(own, other));
            met.map(move |(far, reach)| (from + far, reach))
        })
        .collect()
}

/// The straight flights of a line of stairs, each cut back from the turns at its ends and from
/// where it meets another. Marks drawn across a line shear round a corner and lie over each other.
fn flights(line: &Line, meets: &[(f64, f64)]) -> Vec<Line> {
    let along = Measured::new(line);
    let mut bare: Vec<(f64, f64)> = turns(line)
        .map(|at| (along.at[at], LANDING))
        .chain(meets.iter().copied())
        .map(|(at, reach)| (at - reach, at + reach))
        .collect();
    bare.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut from: f64 = 0.0;
    let mut out = Vec::new();
    for (start, end) in bare.into_iter().chain([(f64::INFINITY, f64::INFINITY)]) {
        if start > from {
            out.push(along.between(from, start));
        }
        from = from.max(end);
    }
    out.retain(|flight| flight.len() >= 2);
    out
}

/// The points where the stairs turn: at once from the side before, or bit by bit since the last
/// turn. A sharp corner counts whichever end the line is drawn from.
fn turns(line: &Line) -> impl Iterator<Item = usize> {
    let sides = line.windows(2).enumerate();
    let ways = sides.filter_map(|(at, side)| Some((at, unit(sub(side[1], side[0]))?)));
    let mut seen: Option<[[f64; 2]; 2]> = None;
    ways.filter_map(move |(at, way)| {
        let [start, before] = seen.unwrap_or([way, way]);
        let turned = [start, before]
            .iter()
            .any(|from| dot(*from, way) < TURN.cos());
        seen = Some([if turned { way } else { start }, way]);
        turned.then_some(at)
    })
}

/// The shapes that fall on the tile, as a vector tile, or nothing when none do.
pub fn write(shapes: &Shapes, frame: Frame) -> Vec<u8> {
    let mut tile = Writer::new(frame);
    for (name, areas) in [
        ("road", &shapes.road),
        ("lane", &shapes.lane),
        ("bump", &shapes.bump),
        ("passage", &shapes.passage),
        ("mouth", &shapes.mouth),
        ("kerb", &shapes.kerb),
        ("slope", &shapes.slope),
        ("tactile", &shapes.tactile),
    ] {
        tile.layer(name, |tile, layer| tile.areas(layer, areas, &[]));
    }
    tile.layer("garage_fade", |tile, layer| {
        for (step, slices) in shapes.garage_fade.iter().enumerate() {
            tile.areas(layer, slices, &[("step", &step.to_string())]);
        }
    });
    // A short line that starts at the sign's place: the map puts a point symbol at its start.
    tile.layer("garage", |tile, layer| {
        for [x, y] in &shapes.garage_sign {
            tile.line(layer, &[[*x, *y], [*x + 0.5, *y]], &[]);
        }
    });
    tile.layer("arrow_clear", |tile, layer| {
        for [x, y] in &shapes.arrow_clear {
            tile.line(layer, &[[*x, *y], [*x + 0.5, *y]], &[]);
        }
    });
    tile.layer("name_clear", |tile, layer| {
        for [x, y] in &shapes.name_clear {
            tile.line(layer, &[[*x, *y], [*x + 0.5, *y]], &[]);
        }
    });
    tile.layer("sidewalk", |tile, layer| {
        for part in &shapes.sidewalk {
            tile.areas(layer, &part.of, &style(part.style.as_deref()));
        }
    });
    tile.layer("square", |tile, layer| {
        for square in &shapes.square {
            tile.areas(layer, &square.of, &style(square.style.as_deref()));
        }
    });
    tile.layer("square_path", |tile, layer| {
        for path in &shapes.square_path {
            let surface = path.style.as_deref().unwrap_or_default();
            tile.line(layer, &path.of, &[("surface", surface)]);
        }
    });
    tile.layer("path_name", |tile, layer| {
        for path in &shapes.path_name {
            let mut said: Vec<(&str, &str)> = path
                .said
                .iter()
                .filter(|(key, _)| key != "is_bridge")
                .map(|(key, value)| (key.as_str(), value.as_str()))
                .collect();
            // The map places these before it holds names off the ground under them.
            said.extend(path.bridge.then_some(("is_bridge", "1")));
            tile.line(layer, &path.line, &said);
        }
    });
    tile.layer("edge", |tile, layer| {
        shapes
            .edge
            .iter()
            .for_each(|line| tile.line(layer, line, &[]));
    });
    tile.layer("joint", |tile, layer| {
        for joint in &shapes.joint {
            tile.line(layer, &joint.of, &style(joint.style.as_deref()));
        }
    });
    tile.layer("path", |tile, layer| {
        let lines = shapes.path.iter().map(|path| (path, None));
        let ends = shapes
            .path_end
            .iter()
            .map(|path| (path, Some(("end", "yes"))));
        for (path, end) in lines.chain(ends) {
            let mut said = style(path.footing.style());
            if let Some(surface) = &path.surface {
                said.push(("surface", surface));
            }
            if path.oneway {
                said.push(("oneway", "yes"));
            }
            said.extend(looks(path.paint.as_deref()));
            said.extend(end);
            tile.line(layer, &path.line, &said);
        }
    });
    tile.layer("path_over", |tile, layer| {
        for path in &shapes.path_over {
            tile.line(layer, &path.line, &style(path.footing.style()));
        }
    });
    tile.layer("path_treads", |tile, layer| {
        let stairs = shapes
            .path
            .iter()
            .filter(|path| path.footing == Footing::Steps);
        let stairs: Vec<_> = stairs
            .map(|path| (&path.line, style(path.footing.style())))
            .collect();
        tile.treads(layer, &stairs);
    });
    tile.layer("cycle", |tile, layer| {
        let [bridge, low] = &shapes.bridge_cycle;
        let mut of = |lines: &[Line], on: Option<&str>| {
            for line in lines {
                tile.line(layer, line, &style(on));
            }
        };
        of(&shapes.cycle, None);
        of(&shapes.cycle_curb, Some("curb"));
        of(bridge, Some("bridge"));
        of(low, Some("low"));
        let [split, split_bridge, split_low] = &shapes.splits;
        of(split, Some("split"));
        of(split_bridge, Some("split_bridge"));
        of(split_low, Some("split_low"));
    });
    // Whole, so a crosswalk's stripes start from its curb in every tile that holds it.
    tile.layer("crossing", |tile, layer| {
        for Crossing { line, style: paint } in &shapes.crossing {
            if !tile.inside.clip(line, true).is_empty() {
                // One whose paint nobody has mapped is most likely striped.
                let paint = paint.as_deref().filter(|paint| *paint != "unknown");
                layer.add(false, &[tile.units(line)], &style(paint.or(Some("zebra"))));
            }
        }
    });
    rails(&mut tile, &shapes.rails);
    tile.layer("span", |tile, layer| {
        for span in shapes.span.iter().filter(|span| span.is_drawn()) {
            let mut said = vec![("level", span.level())];
            said.extend(span.narrow.then_some(("narrow", "1")));
            tile.areas(layer, &span.shape, &said);
        }
    });
    tile.layer("deck", |tile, layer| {
        for bridge in &shapes.bridge {
            tile.areas(layer, &bridge.shape, &[("level", numeral(bridge.level))]);
        }
    });
    tile.layer("walkway", |tile, layer| {
        for path in &shapes.walkway {
            let mut said = style(path.kind.as_deref()).to_vec();
            said.extend(path.low.then_some(("level", "low")));
            said.extend(path.railed.then_some(("rail", "1")));
            said.extend(path.flat.then_some(("flat", "1")));
            said.extend(looks(path.paint.as_deref()));
            tile.line(layer, &path.line, &said);
        }
    });
    // The shadow of a footbridge, only along what it passes over.
    tile.layer("walkway_shade", |tile, layer| {
        for path in shapes.walkway.iter().filter(|path| path.over) {
            let mut said = style(path.kind.as_deref()).to_vec();
            said.extend(path.low.then_some(("level", "low")));
            said.push(("rail", "1"));
            tile.line(layer, &path.shade, &said);
        }
    });
    tile.layer("walkway_treads", |tile, layer| {
        // Those on low bridges are apart from those over them.
        for low in [false, true] {
            let stairs = shapes.walkway.iter();
            let stairs: Vec<_> = stairs
                .filter(|path| path.kind.as_deref() == Some("steps") && path.low == low)
                .map(|path| {
                    let mut said = style(path.kind.as_deref());
                    said.extend(path.low.then_some(("level", "low")));
                    (&path.line, said)
                })
                .collect();
            tile.treads(layer, &stairs);
        }
    });
    let spans = shapes.span.iter().filter(|span| span.is_drawn());
    let spans = spans.map(|span| (span.level(), span.narrow, span.over, &span.edge));
    let decks = shapes
        .bridge
        .iter()
        .map(|deck| (numeral(deck.level), false, true, &deck.edge));
    let sides: Vec<_> = spans.chain(decks).collect();
    let edges = |tile: &Writer, layer: &mut LayerOut, level, narrow: bool, edge: &Edge| {
        for (line, faded) in edge.pieces(tile.frame.size / EXTENT) {
            let mut said = vec![("level", level), ("faded", numeral(faded))];
            said.extend(narrow.then_some(("narrow", "1")));
            tile.line(layer, &line, &said);
        }
    };
    tile.layer("deck_edge", |tile, layer| {
        for (level, narrow, _, side) in &sides {
            side.iter()
                .for_each(|edge| edges(tile, layer, *level, *narrow, edge));
        }
    });
    tile.layer("deck_shade", |tile, layer| {
        // A footbridge over nothing has no shadow.
        for (level, narrow, _, side) in sides
            .iter()
            .filter(|(_, narrow, over, _)| *over || !*narrow)
        {
            let shaded = side.iter().flat_map(shaded);
            shaded.for_each(|edge| edges(tile, layer, *level, *narrow, &edge));
        }
    });
    tile.out
}

/// The tracks' layers. A track has a line down its middle and its two rails.
fn rails(tile: &mut Writer, rails: &Rails) {
    let areas = [
        ("rail_bank", &rails.bank[0]),
        ("rail_shade", &rails.bank[1]),
        ("rail_bed", &rails.bed[0]),
        ("rail_yard", &rails.bed[1]),
        ("rail_bridge", &rails.bridge),
    ];
    for (name, shapes) in areas {
        tile.layer(name, |tile, layer| tile.areas(layer, shapes, &[]));
    }
    for (name, tracks) in [
        ("rail_line", &rails.track[0]),
        ("rail_bridge_line", &rails.track[1]),
    ] {
        tile.layer(name, |tile, layer| {
            for (line, gauge) in tracks {
                tile.line(layer, line, &[("middle", "1")]);
                for side in [-gauge / 2.0, gauge / 2.0] {
                    tile.line(layer, &beside(line, side), &[]);
                }
            }
        });
    }
    for (name, lines) in [
        ("rail_bridge_side", &rails.bridge_edge),
        ("rail_tunnel", &rails.tunnel),
        ("rail_plain", &rails.plain),
    ] {
        tile.layer(name, |tile, layer| {
            for line in lines {
                tile.line(layer, line, &[]);
            }
        });
    }
}

/// A line `by` metres to the left of another, or to the right when it is negative.
fn beside(line: &[Point], by: f64) -> Line {
    let normal = |a: Point, b: Point| unit(sub(b, a)).map(|[x, y]| [-y, x]);
    let at = |i: usize| {
        let before = i.checked_sub(1).and_then(|h| normal(line[h], line[i]));
        let after = line.get(i + 1).and_then(|j| normal(line[i], *j));
        let [x, y] = match (before, after) {
            (Some(a), Some(b)) => {
                // Along the corner's middle, far enough that both sides keep their distance.
                let sum = [a[0] + b[0], a[1] + b[1]];
                let long = (sum[0] * a[0] + sum[1] * a[1]).max(0.5);
                [sum[0] / long, sum[1] / long]
            }
            (one, other) => one.or(other).unwrap_or_default(),
        };
        [line[i][0] + x * by, line[i][1] + y * by]
    };
    (0..line.len()).map(at).collect()
}

fn numeral(number: u8) -> &'static str {
    const NUMERALS: [&str; 17] = [
        "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16",
    ];
    NUMERALS[usize::from(number).min(16)]
}

#[cfg(test)]
mod flight_tests {
    use super::meetings;
    use crate::Line;

    fn flights(line: &Line) -> Vec<Line> {
        super::flights(line, &[])
    }

    #[test]
    fn stairs_that_turn_a_corner_are_two_flights_with_a_landing_between() {
        let cut = flights(&vec![[0.0, 0.0], [0.0, 5.0], [6.0, 5.0]]);
        assert_eq!(cut.len(), 2);
        assert!((cut[0][cut[0].len() - 1][1] - 3.9).abs() < 0.01);
        assert!((cut[1][0][0] - 1.1).abs() < 0.01);
        // A gentle bend is one flight, to its ends.
        let gentle = vec![[0.0, 0.0], [0.0, 5.0], [1.0, 9.0]];
        assert_eq!(flights(&gentle), vec![gentle.clone()]);
        // The same turns get their landings from either end.
        let mut bent = vec![[0.0, 0.0], [10.0, 0.0], [20.0, 5.0], [30.0, 0.0]];
        assert_eq!(flights(&bent).len(), 2);
        bent.reverse();
        assert_eq!(flights(&bent).len(), 2);
    }

    #[test]
    fn stairs_that_cross_share_a_plain_landing() {
        let (up, over) = (vec![[0.0, -5.0], [0.0, 5.0]], vec![[-5.0, 0.0], [5.0, 0.0]]);
        let cut = super::flights(&up, &meetings(&up, [&over].into_iter()));
        assert_eq!(cut.len(), 2);
        assert!((cut[0][cut[0].len() - 1][1] + 1.1).abs() < 0.01);
        assert!((cut[1][0][1] - 1.1).abs() < 0.01);
        // One that goes straight on from it keeps its treads to the end.
        let on = vec![[0.0, 5.0], [0.0, 10.0]];
        assert!(meetings(&up, [&on].into_iter()).is_empty());
    }
}
