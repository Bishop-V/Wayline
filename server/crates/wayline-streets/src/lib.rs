//! Works out what lies on the ground of a street from the centre lines that `OpenStreetMap` has:
//! the roadbed with its rounded corners, the sidewalks along its curbs, the lowered kerbs where
//! lanes cross them, the lines between slabs, and crosswalks from curb to curb.
//!
//! Four ideas carry it.
//!
//! 1. **The roadbed is one shape**: every street drawn at its width and joined. It doesn't matter
//!    how the lines are cut up or whether some come twice, and corners are rounded by growing the
//!    shape and shrinking it back, whatever the junction looks like.
//! 2. **The curb is that shape's edge, and a sidewalk is something a stretch of curb has.** Mapped
//!    sidewalk lines only say which stretches. So a sidewalk can't leave a gap, fold or be drawn
//!    twice, and a corner has one when the curb on both sides does.
//! 3. **Each bit of ground is one thing.** Sidewalks are cut by the roadbed, lowered kerbs are cut
//!    out of sidewalks and crosswalks are cut to the roadbed, so no draw order can hide a mistake.
//! 4. **Only the ground is joined.** Bridges and tunnels open the curb where they leave the ground
//!    and are no part of the roadbed, and two bridges that cross without meeting stay two.

mod bends;
mod bike;
#[cfg(test)]
mod bike_tests;
mod bumps;
#[cfg(test)]
mod corner_tests;
mod crossing;
#[cfg(test)]
mod crossing_tests;
mod curb;
mod deck;
mod garage;
#[cfg(test)]
mod garage_tests;
mod joint;
mod junction;
mod kerb;
pub mod markings;
mod mend;
mod mvt;
mod over;
mod passage;
#[cfg(test)]
mod passage_tests;
#[cfg(test)]
mod path_tests;
mod plane;
mod plaza;
mod rail;
#[cfg(test)]
mod rail_tests;
mod roadbed;
mod rooftop;
#[cfg(test)]
mod rooftop_tests;
mod shade;
mod slab;
mod source;
#[cfg(test)]
mod source_tests;
#[cfg(test)]
mod tests;
pub mod tile;
mod under;
#[cfg(test)]
mod under_tests;
mod walkway;

pub use deck::{Bridge, Edge, Span};
pub use plane::{Line, Point, Shape};
pub use source::StreetTiles;
pub use walkway::Walkway;

use std::collections::HashMap;

use curb::{Curbs, Walks};
use plane::{
    Cutter, Near, along, area, difference, dot, gaps, grow, intersection, length, line_length,
    smooth, stroke, sub, thinned, union, unit,
};

/// How wide a sidewalk is, in metres.
pub const SIDEWALK: f64 = 2.5;

/// Something across a road that slows traffic.
#[derive(Debug, Clone)]
pub struct Bump {
    /// Where it was mapped, on the road.
    pub at: Point,
    /// `bump`, `hump`, `table`, `cushion` or `rumble_strip`.
    pub style: String,
}

/// A street or lane: its centre line and how wide it is drawn.
#[derive(Debug, Clone, Default)]
pub struct Street {
    /// Along the middle.
    pub line: Line,
    /// In metres.
    pub width: f64,
}
/// A street or lane on a bridge.
#[derive(Debug, Clone, Default)]
pub struct Deck {
    /// Its line and width.
    pub street: Street,
    /// Which of two bridges that cross is likelier on top: the one with more.
    pub rank: u8,
    /// `OpenStreetMap`'s `layer`, when it is known. It settles what `rank` only guesses.
    pub layer: Option<i32>,
}
/// A sidewalk's line, however far from the curb it was mapped.
#[derive(Debug, Clone, Default)]
pub struct Walk {
    /// Along the middle.
    pub line: Line,
    /// What it is made of, when that isn't the usual.
    pub surface: Option<String>,
}
/// What a path is for.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Footing {
    /// People on foot.
    #[default]
    Foot,
    /// Steps.
    Steps,
    /// Bikes, mostly with people on foot.
    Cycle,
    /// A trail or a bridleway.
    Trail,
}
impl Footing {
    /// Its word in a tile, or nothing for a footpath.
    pub(crate) fn style(self) -> Option<&'static str> {
        match self {
            Self::Foot => None,
            Self::Steps => Some("steps"),
            Self::Cycle => Some("cycle"),
            Self::Trail => Some("trail"),
        }
    }
}
/// A path of its own, away from a street.
#[derive(Debug, Clone)]
pub struct Path {
    /// Along the middle.
    pub line: Line,
    /// What it is for.
    pub footing: Footing,
    /// What it is made of, when the map says.
    pub surface: Option<String>,
    /// Ridden only the way the line runs.
    pub oneway: bool,
    /// How a bike path looks, as words with a space between: `split`, `shared`, `lines`, a painted
    /// colour, its `surface=`, and `lane` where it is a lane of the street it runs beside.
    pub paint: Option<String>,
}
/// How the word for a bike path's surface starts.
pub(crate) const SURFACE: &str = "surface=";
/// A mapped crossing.
#[derive(Debug, Clone)]
pub struct Crossing {
    /// Across the road, or part of the way.
    pub line: Line,
    /// What is painted, or nothing when the map doesn't say. `none` is an unmarked one.
    pub style: Option<String>,
}
/// A paved area, as one tile has it.
#[derive(Debug, Clone, Default)]
pub struct Area {
    /// Its outline, and its holes.
    pub shape: Shape,
    /// The tile, which cuts off what is outside it.
    pub tile: [u32; 2],
}
/// A kerb that is mapped as lowered for people on foot.
#[derive(Debug, Clone, Copy)]
pub struct Kerb {
    /// Where it was mapped, somewhere near the curb.
    pub at: Point,
    /// Whether it has paving to feel underfoot.
    pub tactile: bool,
}
/// An entrance to a parking garage.
#[derive(Debug, Clone, Default)]
pub struct Garage {
    /// Where it is, on the building's wall or near it.
    pub at: Point,
    /// The next places along the lane through it: none, one or two.
    pub towards: Vec<Point>,
}
/// What the map has around one place, in metres. Lines may be cut anywhere and may come twice.
#[derive(Debug, Clone, Default)]
pub struct Ways {
    /// Where the place is, in degrees north.
    pub latitude: f64,
    /// Streets on the ground, without service roads.
    pub streets: Vec<Street>,
    /// Lanes, driveways and other service roads on the ground.
    pub lanes: Vec<Street>,
    /// Streets and lanes on bridges.
    pub decks: Vec<Deck>,
    /// Footpaths and bike paths on bridges, by kind.
    pub walkways: Vec<Styled<Line>>,
    /// Paved areas. The map doesn't tell a bridge's outline from a square.
    pub areas: Vec<Area>,
    /// Squares that say what they are paved with.
    pub squares: Vec<Styled<Shape>>,
    /// Paths with a name, tunnels aside.
    pub named: Vec<Named>,
    /// What the streets are called.
    pub street_names: Vec<String>,
    /// Footpaths that say what they are made of.
    pub surfaced_paths: Vec<Styled<Line>>,
    /// Bike paths with something painted on them.
    pub painted_paths: Vec<Styled<Line>>,
    /// Streets in tunnels.
    pub tunnels: Vec<Street>,
    /// Lanes and other service roads in tunnels: only a passage through a building is drawn.
    pub tunnel_lanes: Vec<Street>,
    /// Sidewalks.
    pub sidewalks: Vec<Walk>,
    /// Footpaths and steps.
    pub paths: Vec<Path>,
    /// Crossings.
    pub crossings: Vec<Crossing>,
    /// Kerbs lowered for people on foot.
    pub kerbs: Vec<Kerb>,
    /// The outlines of buildings on the ground, holes too.
    pub buildings: Vec<Line>,
    /// The shores of water and the railway tracks on or above the ground: a footbridge over one of
    /// them, or over a road, has a shadow.
    pub below: Vec<Line>,
    /// Entrances to parking garages.
    pub garages: Vec<Garage>,
    /// Outlines of parking mapped beside a street, which is part of the road.
    pub bays: Vec<Line>,
    /// Speed bumps and the like.
    pub bumps: Vec<Bump>,
    /// Car parks that have a name, and so a sign of their own on the map.
    pub car_parks: Vec<Point>,
    /// Railway tracks, from the street markings.
    pub tracks: Vec<Track>,
    /// Embankments mapped as lines of their own.
    pub banks: Vec<Line>,
    /// The basemap's tracks on the ground, trams aside: what there is where no markings are.
    pub rail_lines: Vec<Line>,
}

/// One railway track.
#[derive(Debug, Clone, Default)]
pub struct Track {
    /// Along its middle.
    pub line: Line,
    /// `ground`, `embankment`, `cutting`, `bridge` or `tunnel`.
    pub stands: String,
    /// A yard or siding.
    pub service: bool,
    /// Between the rails, in metres.
    pub gauge: f64,
}

/// Something with a look of its own: what it is made of, or nothing for the usual.
#[derive(Debug, Clone, Default)]
pub struct Styled<T> {
    /// The shape or line.
    pub of: T,
    /// The look.
    pub style: Option<String>,
}

/// A path with a name, and what the map says of it, for writing the name along it.
#[derive(Debug, Clone, Default)]
pub struct Named {
    /// Where it goes.
    pub line: Line,
    /// Whether it is on a bridge, and so over any square.
    pub bridge: bool,
    /// What the map says of it.
    pub said: Vec<(String, String)>,
}

/// The shapes to draw. No two of the areas on the ground overlap.
#[derive(Debug, Clone, Default)]
pub struct Shapes {
    /// The roadbed, and the ground of passages through buildings.
    pub road: Vec<Shape>,
    /// The parts of passages that are inside buildings, to draw faintly over them.
    pub passage: Vec<Shape>,
    /// Where a lane's square end would stick out of a passage's mouth, to paint as land.
    pub mouth: Vec<Shape>,
    /// Lanes, driveways and other service roads, outside the roadbed and the sidewalks.
    pub lane: Vec<Shape>,
    /// Speed bumps and the like, on the road and lanes.
    pub bump: Vec<Shape>,
    /// The driveways under garage entrances, a slice for each step of their fade.
    pub garage_fade: [Vec<Shape>; garage::STEPS],
    /// Where the sign of a garage entrance goes.
    pub garage_sign: Vec<Point>,
    /// Where one-way arrows are held off: over what their road runs under.
    pub arrow_clear: Vec<Point>,
    /// Where names of ways on the ground are held off: over the bridges that hide them.
    pub name_clear: Vec<Point>,
    /// Sidewalks, less their lowered kerbs, by what they are made of.
    pub sidewalk: Vec<Styled<Vec<Shape>>>,
    /// The stretches of paths across squares that are made of something else than the square.
    pub square_path: Vec<Styled<Line>>,
    /// Where the names of paths may be written: not along a stretch that a square hides.
    pub path_name: Vec<Named>,
    /// Squares, by what they are paved with.
    pub square: Vec<Styled<Vec<Shape>>>,
    /// Lowered kerbs, where a lane crosses a sidewalk or people cross a road.
    pub kerb: Vec<Shape>,
    /// The slopes at a lowered kerb's sides.
    pub slope: Vec<Shape>,
    /// The strips to feel underfoot, over lowered kerbs.
    pub tactile: Vec<Shape>,
    /// The sidewalks' edges away from the road.
    pub edge: Vec<Line>,
    /// The lines between slabs. Those down the sides of a lowered kerb and over it are `wing`.
    pub joint: Vec<Styled<Line>>,
    /// Footpaths outside the roadbed, joined to the sidewalks they lead to.
    pub path: Vec<Path>,
    /// Where paths stop, to round them off there.
    pub path_end: Vec<Path>,
    /// Short pieces of plain paths that go on past a surfaced one, drawn over what meets them.
    pub path_over: Vec<Path>,
    /// Crosswalks, from curb to curb.
    pub crossing: Vec<Crossing>,
    /// Whole bridges, where the map has their outlines.
    pub span: Vec<Span>,
    /// Paths on bridges.
    pub walkway: Vec<Walkway>,
    /// The line down the middle of the bike paths that have one, on the ground and over streets.
    /// Paths side by side have one.
    pub cycle: Vec<Line>,
    /// The curbs between bike paths and the streets they run beside.
    pub cycle_curb: Vec<Line>,
    /// The same on bridges, and under them.
    pub bridge_cycle: [Vec<Line>; 2],
    /// The lines that split paths into a side for walking and one for bikes: on the ground, on
    /// bridges and under them.
    pub splits: [Vec<Line>; 3],
    /// The streets on bridges, the lowest first.
    pub bridge: Vec<Bridge>,
    /// Railway tracks and what they stand on.
    pub rails: rail::Rails,
}

/// How wide a separated bike path is kept clear of sidewalk paving, in metres.
const CYCLE_BAND: f64 = 2.0;

/// The sidewalks as one shape, whatever they are made of.
fn paving(ways: &Ways, curbs: &Curbs, solid: &Vec<Shape>) -> Vec<Shape> {
    let along_curbs = curbs
        .runs
        .iter()
        .flat_map(|run| stroke(&thinned(&run.points, 0.02), SIDEWALK * 2.0));
    let elsewhere = curbs
        .elsewhere
        .iter()
        .flat_map(|line| stroke(line, SIDEWALK));
    let mut paved = difference(&union(&along_curbs.chain(elsewhere).collect()), solid);
    let cycles: Vec<Shape> = ways
        .paths
        .iter()
        .filter(|path| path.footing == Footing::Cycle && path.line.len() >= 2)
        .flat_map(|path| stroke(&path.line, CYCLE_BAND))
        .collect();
    if !cycles.is_empty() {
        paved = difference(&paved, &union(&cycles));
    }
    paved
        .into_iter()
        .filter(|shape| area(shape) > 2.0)
        .collect()
}

/// Splits the sidewalks by what they are made of. The usual comes first.
fn by_surface(sidewalk: Vec<Shape>, curbs: &Curbs, walks: &Walks) -> Vec<Styled<Vec<Shape>>> {
    let mut out = Vec::new();
    let mut usual = sidewalk;
    for (surface, lines) in curbs.surfaced(walks) {
        let drawn = lines
            .iter()
            .flat_map(|line| stroke(&thinned(line, 0.02), SIDEWALK * 2.0))
            .collect();
        let of = intersection(&usual, &union(&drawn));
        usual = difference(&usual, &of);
        out.push(Styled {
            of,
            style: Some(surface),
        });
    }
    out.insert(
        0,
        Styled {
            of: usual,
            style: None,
        },
    );
    out
}

/// The sidewalks' edges away from the road.
fn edges(paved: &[Shape], solid: &Vec<Shape>) -> Vec<Line> {
    let by_road = Cutter::new(&grow(solid, 0.08));
    paved
        .iter()
        .flatten()
        .flat_map(|ring| by_road.clip_ring(ring, false))
        .collect()
}

/// Bike paths this near to each other are two halves of one, or one that came twice.
const TWINS: f64 = 2.6;
/// They are when they stay so near for this long, and otherwise only cross.
const ALONG: f64 = 9.0;

/// Whether two lines' ends are at one place.
fn same(a: Point, b: Point) -> bool {
    length(sub(a, b)) < 0.05
}

/// The line that goes on from `end`, out of those `left`, when nothing else meets there.
fn going_on(end: Point, left: &mut Vec<Line>, tips: &[Point]) -> Option<Line> {
    if tips.iter().filter(|tip| same(**tip, end)).count() != 2 {
        return None;
    }
    let meets = |l: &Line| same(l[0], end) || same(l[l.len() - 1], end);
    let at = left.iter().position(meets)?;
    let mut next = left.swap_remove(at);
    if !same(next[0], end) {
        next.reverse();
    }
    Some(next)
}

/// `line` carried on from its end as far as the others go, and turned round.
fn carried_on(mut line: Line, left: &mut Vec<Line>, tips: &[Point]) -> Line {
    while let Some(next) = going_on(line[line.len() - 1], left, tips) {
        line.extend(next.into_iter().skip(1));
    }
    line.reverse();
    line
}

/// Lines whose ends meet, and no third one's there, as one.
fn run_on(lines: impl Iterator<Item = Line>) -> Vec<Line> {
    let mut left: Vec<Line> = lines.filter(|line| line.len() >= 2).collect();
    let tips: Vec<Point> = left.iter().flat_map(|l| [l[0], l[l.len() - 1]]).collect();
    let mut out: Vec<Line> = Vec::new();
    while let Some(line) = left.pop() {
        let line = carried_on(line, &mut left, &tips);
        out.push(carried_on(line, &mut left, &tips));
    }
    out
}

/// One line for the bike paths that run side by side.
fn middles(lines: &[Line]) -> Vec<Line> {
    let mut lines: Vec<&Line> = lines.iter().filter(|line| line.len() >= 2).collect();
    // The longest are most likely whole, and the same ones in every tile.
    lines.sort_by(|a, b| line_length(b).total_cmp(&line_length(a)));
    let mut out: Vec<Line> = Vec::new();
    let mut beside: Vec<Shape> = Vec::new();
    for line in lines {
        let taken = Cutter::new(&union(&beside));
        let crossing = taken
            .clip(line, true)
            .into_iter()
            .filter(|part| line_length(part) < ALONG && line_length(line) > ALONG * 2.0);
        let mut own = taken.clip(line, false);
        own.retain(|part| line_length(part) > TWINS);
        own.extend(crossing);
        for part in own {
            beside.extend(stroke(&part, TWINS * 2.0));
            out.push(part);
        }
    }
    out
}

/// An end this near to another way is joined to it.
const TOUCHING: f64 = 0.5;

/// Where the paths really stop, each as a very short bit of path: a mapped end that no other way
/// touches, with no road or sidewalk there. Everywhere else a path's end is square, so it lies
/// flush against what it goes on into.
fn dead_ends(paths: &[Path], ways: &Ways, paved: &Cutter) -> Vec<Path> {
    let mut mapped = Near::default();
    let walks = ways
        .sidewalks
        .iter()
        .map(|walk| &walk.line)
        .chain(ways.crossings.iter().map(|crossing| &crossing.line));
    let all = ways.paths.iter().map(|path| &path.line).chain(walks);
    for (at, line) in all.enumerate() {
        mapped.add_line(line, at);
    }
    let stops = |end: Point| {
        // Within another's half width, a round tip would show over it even where the two don't
        // quite meet.
        let mut near: Vec<usize> = mapped
            .around(end, HALF_FOOT)
            .filter(|(p, q, _)| plane::nearest(end, *p, *q).1 < HALF_FOOT)
            .map(|(_, _, at)| *at)
            .collect();
        near.sort_unstable();
        near.dedup();
        // Only its own line passes there, and that one ends there.
        match near[..] {
            [at] => ways.paths.get(at).is_some_and(|path| {
                let tips = [path.line.first(), path.line.last()];
                tips.iter()
                    .flatten()
                    .any(|tip| length(sub(**tip, end)) < TOUCHING)
            }),
            _ => false,
        }
    };
    let mut out = Vec::new();
    for path in paths.iter().filter(|path| path.line.len() >= 2) {
        let n = path.line.len();
        for (end, before) in [
            (path.line[0], path.line[1]),
            (path.line[n - 1], path.line[n - 2]),
        ] {
            let Some(on) = unit(sub(end, before)) else {
                continue;
            };
            if stops(end) && !paved.holds(along(end, on, TOUCHING)) {
                out.push(Path {
                    line: vec![end, along(end, on, 0.05)],
                    footing: path.footing,
                    surface: path.surface.clone(),
                    oneway: false,
                    paint: None,
                });
            }
        }
    }
    out
}

/// Half the width a footpath and a trail are drawn at, in metres.
const HALF_FOOT: f64 = 1.1;
const HALF_TRAIL: f64 = 0.7;
/// A path this far round from straight on doesn't go on from another: 60 degrees.
const GOES_ON: f64 = -0.5;
/// The slant below which a longer piece no longer covers more of what joins.
const SLANT: f64 = 0.35;

fn half_width(footing: Footing) -> f64 {
    match footing {
        Footing::Trail => HALF_TRAIL,
        _ => HALF_FOOT,
    }
}

/// Where one step of a line, going `way`, crosses or ends on the segments in `near`.
fn crossed<'a>(
    step: &'a [Point],
    way: Point,
    near: &'a Near,
) -> impl Iterator<Item = (Point, Point)> + 'a {
    let reach = length(sub(step[1], step[0])) / 2.0;
    near.around(along(step[0], way, reach), reach + TOUCHING)
        .filter_map(move |(a, b, _)| Some((plane::crossing_at(&[*a, *b], step)?, way)))
}

/// Where `line` ends on or crosses one of the segments in `near`, each with the way `line` goes there.
fn meetings(line: &Line, near: &Near) -> Vec<(Point, Point)> {
    let crossings = line.windows(2).filter_map(|step| {
        let way = unit(sub(step[1], step[0]))?;
        Some(crossed(step, way, near))
    });
    let n = line.len();
    let tips = (n >= 2).then(|| [(line[0], line[1]), (line[n - 1], line[n - 2])]);
    let ends = tips
        .into_iter()
        .flatten()
        .filter_map(|(end, before)| Some((end, unit(sub(end, before))?)));
    let mut out: Vec<(Point, Point)> = Vec::new();
    for (at, way) in crossings.flatten().chain(ends) {
        if out
            .iter()
            .all(|(other, _)| length(sub(at, *other)) > TOUCHING)
        {
            out.push((at, way));
        }
    }
    out
}

/// The two ways along `line` from the place on it nearest to `p`.
fn arms(line: &Line, p: Point) -> [Line; 2] {
    let nearest = line
        .windows(2)
        .enumerate()
        .map(|(i, step)| (i, plane::nearest(p, step[0], step[1])))
        .min_by(|a, b| a.1.1.total_cmp(&b.1.1));
    let Some((i, (at, _))) = nearest else {
        return [Line::new(), Line::new()];
    };
    let on = std::iter::once(at).chain(line[i + 1..].iter().copied());
    let back = std::iter::once(at).chain(line[..=i].iter().rev().copied());
    [on.collect(), back.collect()]
}

/// The ways out of `p` along the plain paths there that get `far` from it: which path, the line
/// from `p` on, and where it heads.
fn ways_out(p: Point, far: f64, plain: &[&Path], near: &Near) -> Vec<(usize, Line, Point)> {
    let mut at: Vec<usize> = near
        .around(p, TOUCHING)
        .filter(|(a, b, _)| plane::nearest(p, *a, *b).1 < TOUCHING)
        .map(|(_, _, at)| *at)
        .collect();
    at.sort_unstable();
    at.dedup();
    at.into_iter()
        .flat_map(|id| arms(&plain[id].line, p).map(|arm| (id, arm)))
        .filter(|(_, arm)| line_length(arm) >= far)
        .filter_map(|(id, arm)| {
            let tip = *plane::start(&arm, far).last()?;
            let goes = unit(sub(tip, arm[0]))?;
            Some((id, arm, goes))
        })
        .collect()
}

/// How far a piece that heads `goes` reaches to cover the whole width of a path `half` wide that
/// goes `way`, which is more where they meet aslant. `own` is half the piece's width.
fn covering(goes: Point, way: Point, half: f64, own: f64) -> f64 {
    let slant = plane::cross(goes, way).abs().max(SLANT);
    (half + own * dot(goes, way).abs()) / slant + 0.1
}

/// Adds a piece along the path `id`, as one line with the piece the other way along it.
fn add_piece(pieces: &mut Vec<(usize, Line)>, id: usize, piece: Line) {
    match pieces.last_mut() {
        Some((last, line)) if *last == id => {
            line.reverse();
            line.extend(piece.into_iter().skip(1));
        }
        _ => pieces.push((id, piece)),
    }
}

/// The pieces of the plain paths that go on through `p`, where a path `half` wide that goes `way`
/// meets them. None where no plain path carries on to the other side.
fn past(p: Point, way: Point, half: f64, plain: &[&Path], near: &Near) -> Vec<Path> {
    let out = ways_out(p, half, plain, near);
    let goes_through = |goes: Point| out.iter().any(|(_, _, other)| dot(goes, *other) <= GOES_ON);
    let mut pieces: Vec<(usize, Line)> = Vec::new();
    for (id, arm, goes) in out.iter().filter(|(_, _, goes)| goes_through(*goes)) {
        let reach = covering(*goes, way, half, half_width(plain[*id].footing));
        add_piece(&mut pieces, *id, plane::start(arm, reach));
    }
    pieces
        .into_iter()
        .map(|(id, line)| Path {
            line,
            footing: plain[id].footing,
            surface: None,
            oneway: false,
            paint: None,
        })
        .collect()
}

/// Where a path with no surface of its own goes on past a surfaced one, it lies over the end of
/// whatever joins it there. One that only ends there gets no piece, so the surfaced path covers its
/// end and it stops at the edge.
fn gone_past(paths: &[Path]) -> Vec<Path> {
    let plain: Vec<&Path> = paths
        .iter()
        .filter(|path| path.surface.is_none() && path.footing != Footing::Steps)
        .collect();
    let mut near = Near::default();
    for (at, path) in plain.iter().enumerate() {
        near.add_line(&path.line, at);
    }
    paths
        .iter()
        .filter(|path| path.surface.is_some())
        .flat_map(|made| {
            let half = half_width(made.footing);
            meetings(&made.line, &near)
                .into_iter()
                .flat_map(|(p, way)| past(p, way, half, &plain, &near))
                .collect::<Vec<_>>()
        })
        .collect()
}

/// The paths with those of one kind that go on from each other as one line, so that square ends
/// leave no notch where they turn. Each flight of steps stays on its own.
fn gone_on(paths: &[Path]) -> Vec<Path> {
    let kinds = [Footing::Foot, Footing::Trail];
    // One with anything of its own to say stays as it is.
    let plain = |path: &&Path| {
        kinds.contains(&path.footing)
            && path.surface.is_none()
            && !path.oneway
            && path.paint.is_none()
    };
    let joined = kinds.into_iter().flat_map(|footing| {
        let lines = paths
            .iter()
            .filter(plain)
            .filter(|path| path.footing == footing);
        run_on(lines.map(|path| path.line.clone()))
            .into_iter()
            .map(move |line| Path {
                line,
                footing,
                surface: None,
                oneway: false,
                paint: None,
            })
    });
    let rest = paths.iter().filter(|path| !plain(path));
    joined.chain(rest.cloned()).collect()
}

/// Clips a bike path only where non-parallel (crossing) streets cross it, so a separated bike lane
/// that runs parallel inside a street's fixed drawn width keeps its full band along the block.
fn clip_cycle(line: &Line, streets: &[Street], street_near: &Near) -> Vec<Line> {
    let mut parts = Vec::new();
    for (at, step) in line.windows(2).enumerate() {
        let [p0, p1] = [step[0], step[1]];
        let span = sub(p1, p0);
        let len = length(span);
        let Some(way) = unit(span) else {
            continue;
        };
        let mid = along(p0, span, 0.5);
        // A path's last step onto the middle of a street is where it joins the traffic, so it
        // only counts as running along the street when it is nearly straight with it.
        let on_street = |p: Point| {
            street_near
                .around(p, 1.0)
                .any(|(a, b, _)| plane::nearest(p, *a, *b).1 < 0.5)
        };
        let joins = (at == 0 && on_street(p0)) || (at + 2 == line.len() && on_street(p1));
        let level = if joins { 0.9 } else { 0.7 };
        let cross_shapes: Vec<Shape> = street_near
            .around(mid, len / 2.0 + 10.0)
            .filter(|(a, b, _)| unit(sub(*b, *a)).is_some_and(|dir| dot(dir, way).abs() < level))
            .flat_map(|(a, b, at)| stroke(&vec![*a, *b], streets[*at].width))
            .collect();
        if cross_shapes.is_empty() {
            parts.push(vec![p0, p1]);
        } else {
            parts.extend(Cutter::new(&union(&cross_shapes)).clip(&[p0, p1], false));
        }
    }
    run_on(parts.into_iter())
}

/// The paths outside the roadbed and off the paved squares.
fn footpaths(
    ways: &Ways,
    curbs: &Curbs,
    walks: &Walks,
    bed: &Cutter,
    squared: &Squared,
    hidden: &Cutter,
) -> Vec<Path> {
    let mut street_near = Near::default();
    if ways.paths.iter().any(|path| path.footing == Footing::Cycle) {
        for (at, street) in ways.streets.iter().enumerate() {
            street_near.add_line(&street.line, at);
        }
    }
    gone_on(&ways.paths)
        .iter()
        .flat_map(|path| {
            let lines: Vec<Line> = if path.footing == Footing::Cycle {
                clip_cycle(&path.line, &ways.streets, &street_near)
                    .into_iter()
                    .flat_map(|line| squared.outside(&line))
                    .collect()
            } else {
                bed.clip(&curbs.joined(&path.line, &walks.near), false)
                    .into_iter()
                    .flat_map(|line| squared.showing(&line, hidden))
                    .collect()
            };
            lines.into_iter().map(|line| Path {
                line,
                footing: path.footing,
                surface: None,
                oneway: path.oneway,
                paint: path.paint.clone(),
            })
        })
        .filter(|path| line_length(&path.line) > 0.5)
        .collect()
}

/// The paths, each saying what it's made of: cut where that changes, so the surface is drawn on
/// the path's own shape and not as a second line beside it.
fn surfaced(paths: Vec<Path>, mapped: &[Styled<Line>]) -> Vec<Path> {
    let mut near = Near::default();
    for (at, path) in mapped.iter().enumerate() {
        near.add_line(&path.of, at);
    }
    let made = |path: Path| match path.footing {
        Footing::Foot | Footing::Trail => by_material(&path, &near, mapped),
        Footing::Steps | Footing::Cycle => vec![path],
    };
    paths.into_iter().flat_map(made).collect()
}

/// How far the basemap's line of a path can be from the one that says its surface.
const BESIDE: f64 = 2.5;
/// A change of surface shorter than this is a slip of the map's lines.
const PATCH: f64 = 4.0;

/// The surface of the mapped path that runs along at `p`, going the way of `way`. One that only
/// crosses doesn't count.
fn running_along<'a>(
    p: Point,
    way: Point,
    near: &Near,
    mapped: &'a [Styled<Line>],
) -> Option<&'a str> {
    let beside = near.around(p, BESIDE).filter_map(|(a, b, at)| {
        let other = unit(sub(*b, *a))?;
        let parallel = (other[0] * way[0] + other[1] * way[1]).abs() > 0.8;
        let distance = plane::nearest(p, *a, *b).1;
        (parallel && distance <= BESIDE).then_some((distance, *at))
    });
    let (_, at) = beside.min_by(|a, b| a.0.total_cmp(&b.0))?;
    mapped[at].style.as_deref()
}

/// A path in the parts that are each of one surface.
fn by_material(path: &Path, near: &Near, mapped: &[Styled<Line>]) -> Vec<Path> {
    cut_by(&path.line, PATCH, |p, way| {
        running_along(p, way, near, mapped)
    })
    .into_iter()
    .map(|(line, surface)| Path {
        line,
        surface,
        ..path.clone()
    })
    .collect()
}

/// The paths with what is painted on them, cut where that changes. A path painted for bikes is a
/// bike path, whatever the basemap calls it.
fn painted(paths: Vec<Path>, mapped: &[Styled<Line>]) -> Vec<Path> {
    if mapped.is_empty() {
        return paths;
    }
    let mut near = Near::default();
    for (at, path) in mapped.iter().enumerate() {
        near.add_line(&path.of, at);
    }
    paths
        .into_iter()
        .flat_map(|path| {
            if path.footing == Footing::Steps {
                return vec![path];
            }
            // Only a split or a colour makes a bike path of another path: what else is said of a
            // cycleway is its own, not the footway's beside it.
            let cycle = path.footing == Footing::Cycle;
            let of = |p, way| {
                running_along(p, way, &near, mapped).filter(|paint| cycle || bike::painted(paint))
            };
            cut_by(&path.line, PATCH, of)
                .into_iter()
                .map(|(line, paint)| Path {
                    line,
                    footing: if paint.is_some() {
                        Footing::Cycle
                    } else {
                        path.footing
                    },
                    paint,
                    ..path.clone()
                })
                .collect()
        })
        .collect()
}

/// A path's line in the parts that `of` says one thing of each, none shorter than `patch`.
fn cut_by<'a>(
    line: &[Point],
    patch: f64,
    of: impl Fn(Point, Point) -> Option<&'a str>,
) -> Vec<(Line, Option<String>)> {
    // The path in pieces of a metre or less, with what each is made of.
    let mut pieces: Vec<(Point, Point, Option<&str>)> = Vec::new();
    for ends in line.windows(2) {
        let (a, b) = (ends[0], ends[1]);
        let (step, length) = (sub(b, a), line_length(ends));
        let Some(way) = unit(step) else {
            continue;
        };
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let count = (length.ceil() as u32).max(1);
        let at = |i: u32| {
            let t = f64::from(i) / f64::from(count);
            [a[0] + step[0] * t, a[1] + step[1] * t]
        };
        for i in 0..count {
            let middle = along(at(i), way, length / f64::from(count) / 2.0);
            let surface = of(middle, way);
            pieces.push((at(i), at(i + 1), surface));
        }
    }
    let mut runs: Vec<(Line, Option<&str>)> = Vec::new();
    for part in pieces.chunk_by(|a, b| a.2 == b.2) {
        let points: Line = part.iter().map(|piece| piece.1).collect();
        let long = part.iter().map(|p| line_length(&[p.0, p.1])).sum::<f64>() >= patch;
        match runs.last_mut() {
            Some((line, surface)) if !long || *surface == part[0].2 => line.extend(points),
            _ => {
                let mut line = vec![part[0].0];
                line.extend(points);
                runs.push((line, part[0].2));
            }
        }
    }
    // A short piece at the start takes what follows it.
    if runs.len() > 1 && line_length(&runs[0].0) < patch {
        let (first, _) = runs.remove(0);
        let rest = std::mem::replace(&mut runs[0].0, first);
        runs[0].0.extend(rest.into_iter().skip(1));
    }
    runs.into_iter()
        .map(|(line, style)| (straightened(&line), style.map(str::to_owned)))
        .collect()
}

/// A line without the points that lie on the way between their neighbours.
fn straightened(line: &[Point]) -> Line {
    let mut out: Line = Vec::new();
    for &p in line {
        if let [.., a, b] = out[..]
            && plane::nearest(b, a, p).1 < 0.01
        {
            out.pop();
        }
        out.push(p);
    }
    out
}

/// What is left of a path beside a square is left out when less than this of it shows.
const STUB: f64 = 1.5;

/// The paved squares, over which paths are only for routing.
struct Squared {
    /// All of them, and half a path around, so that a path's round end stops at the edge.
    around: Option<Cutter>,
    /// Each one with what it is paved with.
    each: Vec<(Cutter, Option<String>)>,
}

impl Squared {
    /// `areas` are the paved areas that aren't bridges, under which paths still show.
    fn new(ways: &Ways, areas: &[Shape]) -> Self {
        let mapped = ways.squares.iter().map(|square| square.of.clone());
        let areas = areas.iter().cloned();
        let all = union(&mapped.chain(areas).collect());
        let around = (!all.is_empty()).then(|| Cutter::new(&grow(&all, walkway::WALKWAY / 2.0)));
        let each = ways
            .squares
            .iter()
            .map(|square| {
                let cutter = Cutter::new(std::slice::from_ref(&square.of));
                (cutter, square.style.clone())
            })
            .collect();
        Self { around, each }
    }

    /// The parts of a path that are off the squares.
    fn outside(&self, line: &Line) -> Vec<Line> {
        let Some(around) = &self.around else {
            return vec![line.clone()];
        };
        let mut parts = around.clip(line, false);
        // A path that no square touches stays whole, however short it is.
        if parts
            .first()
            .is_none_or(|part| line_length(part) < line_length(line) - 0.01)
        {
            parts.retain(|part| line_length(part) >= STUB);
        }
        parts
    }

    /// The parts of a path that are off the squares, without the nubs that a square leaves
    /// beside what is drawn over them: `hidden`, the sidewalks and roads.
    fn showing(&self, line: &Line, hidden: &Cutter) -> Vec<Line> {
        let mut parts = self.outside(line);
        if parts
            .first()
            .is_some_and(|part| line_length(part) < line_length(line) - 0.01)
        {
            let shown = |part: &Line| hidden.clip(part, false);
            parts.retain(|part| shown(part).iter().map(|l| line_length(l)).sum::<f64>() >= STUB);
        }
        parts
    }

    /// The names, each along what is left of its path.
    fn names(&self, named: &[Named]) -> Vec<Named> {
        let cut = |path: &Named| {
            let parts = if path.bridge {
                vec![path.line.clone()]
            } else {
                self.outside(&path.line)
            };
            let (bridge, said) = (path.bridge, path.said.clone());
            parts.into_iter().map(move |line| Named {
                line,
                bridge,
                said: said.clone(),
            })
        };
        named.iter().flat_map(cut).collect()
    }

    /// The parts of surfaced paths on a square of something else.
    fn inlaid(&self, paths: &[Styled<Line>]) -> Vec<Styled<Line>> {
        let mut out = Vec::new();
        for path in paths {
            let others = self.each.iter().filter(|(_, paved)| *paved != path.style);
            for (square, _) in others {
                out.extend(square.clip(&path.of, true).into_iter().map(|of| Styled {
                    of,
                    style: path.style.clone(),
                }));
            }
        }
        out
    }
}

/// The largest hole in the road that is paved all over when people cross it, in square metres.
const REFUGE: f64 = 400.0;

/// The traffic islands that two crosswalks or more come to, and where they come to them. They are
/// paved all over, as one slab rather than a piece at each crosswalk.
fn refuges(road: &[Shape], crosswalks: &[Crossing]) -> (Vec<Shape>, Vec<Point>) {
    let ends: Vec<[Point; 2]> = crosswalks
        .iter()
        .filter(|crosswalk| crosswalk.line.len() >= 2)
        .map(|crosswalk| [crosswalk.line[0], crosswalk.line[crosswalk.line.len() - 1]])
        .collect();
    let at = |ring: &[Point], p: Point| {
        let mut sides = ring.iter().zip(ring.iter().cycle().skip(1));
        sides.any(|(a, b)| plane::nearest(p, *a, *b).1 < 1.5)
    };
    let mut islands = Vec::new();
    let mut landings = Vec::new();
    let holes = road.iter().flat_map(|shape| shape.iter().skip(1));
    for ring in holes.filter(|ring| plane::ring_area(ring).abs() < REFUGE) {
        let on = |crosswalk: &&[Point; 2]| crosswalk.iter().any(|end| at(ring, *end));
        if ends.iter().filter(on).count() >= 2 {
            islands.push(vec![ring.iter().rev().copied().collect()]);
            landings.extend(ends.iter().flatten().filter(|end| at(ring, **end)));
        }
    }
    (islands, landings)
}

/// A path from a bridge that ends this near to a sidewalk leads on to it.
const LEADS_ON: f64 = 4.0;

/// As far as an end that is mapped onto a sidewalk goes to the one drawn for it, at the curb.
const LEADS_TO: f64 = 8.0;

/// `line` with its ends led on to the sidewalk that is just ahead of them.
fn led_on(line: &Line, sidewalk: &Cutter, mapped: &Near) -> Line {
    let ahead = |end: Point, before: Point| {
        let way = unit(sub(end, before))?;
        let reach = match mapped.nearest(end, 1.0) {
            Some(_) => LEADS_TO,
            None => LEADS_ON,
        };
        let steps = (reach / 0.25) as usize;
        let mut on = (0..=steps).map(|step| along(end, way, step as f64 * 0.25));
        // A little into it, so that no seam shows.
        on.find(|p| sidewalk.holds(*p))
            .filter(|_| !sidewalk.holds(end))
            .map(|p| along(p, way, 0.2))
    };
    let n = line.len();
    let mut out: Line = ahead(line[0], line[1]).into_iter().collect();
    out.extend(line);
    out.extend(ahead(line[n - 1], line[n - 2]));
    out
}

/// The roadbed and the ground of the passages that the sidewalks leave.
fn with_passages(road: Vec<Shape>, passages: &Vec<Shape>, paved: &Vec<Shape>) -> Vec<Shape> {
    if passages.is_empty() {
        return road;
    }
    let mut all = difference(passages, paved);
    all.extend(road);
    union(&all)
}

/// The radius of the corners where lanes meet, and the most ground that rounding one may add.
const LANE_CORNER: [f64; 2] = [3.0, 14.0];
/// A lane's end this near to another line leads into it.
const LEADS_INTO: f64 = 0.5;
/// How far about a junction its corners are looked for.
const JUNCTION: f64 = 8.0;

/// Lanes of one width that only meet each other end to end, as one, so their join has no notch.
fn joined_lanes(lanes: &[Street]) -> Vec<Street> {
    let mut widths: Vec<f64> = lanes.iter().map(|lane| lane.width).collect();
    widths.sort_by(f64::total_cmp);
    widths.dedup_by_key(|width| width.to_bits());
    widths
        .into_iter()
        .flat_map(|width| {
            let alike = lanes
                .iter()
                .filter(move |lane| lane.width.to_bits() == width.to_bits());
            run_on(alike.map(|lane| lane.line.clone()))
                .into_iter()
                .map(move |line| Street { line, width })
        })
        .collect()
}

/// The lanes, and a round end for each that stops in the open. One that leads into a street or
/// another lane stops there, so nothing sticks out of it, and one at a building stays square.
fn ended(ways: &Ways) -> (Vec<Street>, Vec<Shape>) {
    let mut lanes = joined_lanes(&ways.lanes);
    let mut rounds = Vec::new();
    let mut walls = Near::default();
    for ring in &ways.buildings {
        walls.add_line(ring, 0);
        // A ring off a tile doesn't repeat its first point.
        if let (Some(&first), Some(&last)) = (ring.first(), ring.last()) {
            walls.add_line(&[last, first], 0);
        }
    }
    let mut near = Near::default();
    // Into a tunnel or onto a bridge too: a lane goes on there.
    let others = ways
        .streets
        .iter()
        .chain(&ways.tunnels)
        .chain(&ways.tunnel_lanes)
        .chain(ways.decks.iter().map(|deck| &deck.street));
    for (at, street) in lanes.iter().chain(others).enumerate() {
        near.add_line(&street.line, at);
    }
    for (at, lane) in lanes.iter_mut().enumerate() {
        // A way mapped a little past the one it meets ends there, or it sticks out behind it. A loop has no end to cut.
        let ends = if lane.line.first() == lane.line.last() {
            0
        } else {
            2
        };
        for _ in 0..ends {
            lane.line.reverse();
            let meets = |p: Point| {
                near.around(p, LEADS_INTO)
                    .any(|(a, b, of)| *of != at && plane::nearest(p, *a, *b).1 < LEADS_INTO)
            };
            if let Some(keep) = overshot(&lane.line, meets) {
                lane.line.truncate(keep);
            }
        }
        let n = lane.line.len();
        for (end, before) in [(0, 1), (n - 1, n - 2)] {
            let p = lane.line[end];
            let leads = near
                .around(p, LEADS_INTO)
                .any(|(a, b, of)| *of != at && plane::nearest(p, *a, *b).1 < LEADS_INTO);
            if !leads && let Some(way) = unit(sub(p, lane.line[before])) {
                // Square to half the width past the line, as the building it reaches is drawn
                // over it.
                if walls.nearest(p, lane.width / 2.0 + 1.0).is_some() {
                    lane.line[end] = along(p, way, lane.width / 2.0);
                } else {
                    rounds.push(disc(p, lane.width / 2.0));
                }
            }
        }
    }
    (lanes, rounds)
}

/// A circle of `radius` about a point.
fn disc(centre: Point, radius: f64) -> Shape {
    const SIDES: u32 = 24;
    let turn = std::f64::consts::TAU / f64::from(SIDES);
    let around = (0..SIDES).map(|k| {
        let angle = f64::from(k) * turn;
        along(centre, [angle.cos(), angle.sin()], radius)
    });
    vec![around.collect()]
}

/// The longest end past a junction that is taken for a slip of the map, in metres.
const TAIL: f64 = 6.0;

/// How many of a line's points to keep when its end runs a little past a junction partway along
/// it: the first ones, up to that junction.
fn overshot(line: &[Point], meets: impl Fn(Point) -> bool) -> Option<usize> {
    if meets(*line.last()?) {
        return None;
    }
    let mut past = 0.0;
    for at in (1..line.len() - 1).rev() {
        past += length(sub(line[at + 1], line[at]));
        if past > TAIL {
            break;
        }
        if meets(line[at]) {
            return Some(at + 1);
        }
    }
    None
}

/// The ground about the points where lanes branch or turn sharply, which is where their inner
/// corners are.
fn at_junctions(lanes: &[Street]) -> Vec<Shape> {
    #[allow(clippy::cast_possible_truncation, reason = "metres within a few tiles")]
    let key = |p: Point| ((p[0] * 20.0).round() as i32, (p[1] * 20.0).round() as i32);
    let mut points: HashMap<(i32, i32), (Point, Vec<Point>)> = HashMap::new();
    let steps = lanes.iter().flat_map(|lane| lane.line.windows(2));
    for (from, to) in steps.flat_map(|s| [(s[0], s[1]), (s[1], s[0])]) {
        if let Some(way) = unit(sub(to, from)) {
            let at = points.entry(key(from)).or_insert((from, Vec::new()));
            at.1.push(way);
        }
    }
    let squares: Vec<Shape> = points
        .into_values()
        .filter(|(_, ways)| ways.len() > 2 || matches!(ways[..], [a, b] if dot(a, b) > -0.87))
        .map(|([x, y], _)| {
            let r = JUNCTION;
            vec![vec![
                [x - r, y - r],
                [x + r, y - r],
                [x + r, y + r],
                [x - r, y + r],
            ]]
        })
        .collect();
    union(&squares)
}

/// The lanes where nothing else is on the ground, without slivers between those side by side,
/// and with round corners where they meet.
fn lane_ground(ways: &Ways, road: &Vec<Shape>, paved: &Vec<Shape>) -> Vec<Shape> {
    let (lanes, rounds) = ended(ways);
    let mut drawn: Vec<Shape> = lanes
        .iter()
        .flat_map(|lane| stroke(&lane.line, lane.width))
        .chain(rounds)
        .collect();
    drawn.extend(roadbed::tapers(ways.lanes.iter()));
    let mut all = union(&drawn);
    smooth(&mut all, 0.06);
    let slivers = gaps(&all, roadbed::SLIVER);
    all.extend(grow(&slivers, 0.03));
    let mut all = union(&all);
    smooth(&mut all, 0.06);
    let [radius, most] = LANE_CORNER;
    let near = intersection(&all, &at_junctions(&lanes));
    let corners = roadbed::corners(&near, radius, most, plane::ROUND * 2.0);
    all.extend(grow(&corners, 0.03));
    difference(&difference(&union(&all), road), paved)
        .into_iter()
        .filter(|shape| area(shape) > 1.0)
        .collect()
}

/// All that shows faintly over buildings.
fn covered(mut passages: Vec<Shape>, streets: Vec<Shape>) -> Vec<Shape> {
    if streets.is_empty() {
        return passages;
    }
    passages.extend(streets);
    union(&passages)
}

/// Works out the shapes.
pub fn shapes(ways: &Ways) -> Shapes {
    let ways = &Ways {
        walkways: rooftop::leading(ways),
        ..ways.clone()
    };
    // Before the bends are rounded, which would take the places where paths meet off each other.
    let ways = &Ways {
        walkways: under::stopped(ways),
        ..ways.clone()
    };
    let ways = &bends::curved(ways);
    let roadbed::Roadbed {
        road,
        solid,
        openings,
    } = roadbed::roadbed(ways);
    let mapped = crossing::mapped(ways, &Cutter::new(&road));
    let solid = mapped.shape(solid);
    let road = mapped.shape(road);
    let islands = mapped.in_the_road(&road);
    let road = difference(&road, &islands);
    let bed = Cutter::new(&solid);
    let walks = Walks::new(ways, &bed);
    let all_crossings = crossing::crossings(ways, &mapped, &Cutter::new(&road));
    // Unmarked and bike crossings don't trigger pedestrian sidewalk carrying or kerb ramps.
    let (other_crossings, crossing): (Vec<_>, Vec<_>) = all_crossings
        .into_iter()
        .partition(|crossing| matches!(crossing.style.as_deref(), Some("none" | "cycle")));
    let ends = crossing::walked_to(ways, &crossing);
    let landings: Vec<Point> = ends.iter().map(|(at, _)| *at).collect();
    let curbs = Curbs::new(ways, &solid, &walks, &openings, &landings);
    // A traffic island is paved like the sidewalks it lies between.
    let mut paved = paving(ways, &curbs, &solid);
    paved.extend(islands);
    let (refuges, refuge_ends) = refuges(&solid, &crossing);
    paved.extend(refuges.iter().cloned());
    let paved = union(&paved);

    let passages = passage::passages(ways);
    // A crosswalk that a sidewalk was carried to has a ramp at both its ends.
    let ramps: Vec<Kerb> = ends
        .iter()
        .filter(|(at, _)| curbs.carried.contains(at))
        .flat_map(|(at, far)| [*at, *far])
        .chain(refuge_ends)
        .map(|at| Kerb { at, tactile: false })
        .collect();
    let lowered = kerb::lowered(ways, &ramps, &paved, &curbs, &crossing, &passages.ground);
    let sidewalk = by_surface(difference(&paved, &lowered.cut), &curbs, &walks);

    let mut joint = slab::joints(&curbs, &lowered.sides, &sidewalk, &lowered.kerb);
    // A refuge is one plain slab: lines from some of its sides would only cross half of it.
    let plain = Cutter::new(&refuges);
    joint.retain(|seam| {
        !plain.holds(plane::along(
            seam.of[0],
            plane::sub(seam.of[seam.of.len() - 1], seam.of[0]),
            0.5,
        ))
    });
    joint.extend(lowered.seams.into_iter().map(|of| Styled {
        of,
        style: Some("wing".to_owned()),
    }));
    let deck::Bridges {
        mut span,
        mut walkway,
        bridge,
        open,
    } = deck::bridges(ways, &road);
    let mut rails = rail::rails(ways);
    rail::claim(&mut rails, &mut span, &mut walkway, ways);
    let under = under::under(ways, &bridge);
    let decked = span
        .iter()
        .flat_map(|span| span.shape.clone())
        .chain(bridge.iter().flat_map(|bridge| bridge.shape.clone()))
        .chain(rails.bridge.iter().cloned());
    let decked = union(&decked.collect());
    let garages = garage::entrances(ways, &decked);
    let name_clear = under::hidden(ways, &decked);
    let slabs = Cutter::new(&paved);
    for path in &mut walkway {
        path.line = led_on(&path.line, &slabs, &walks.near);
    }
    let squared = Squared::new(ways, &open);
    let hidden = Cutter::new(&union(&paved.iter().chain(&solid).cloned().collect()));
    let path = footpaths(ways, &curbs, &walks, &bed, &squared, &hidden);
    let path = surfaced(path, &ways.surfaced_paths);
    let path = painted(path, &ways.painted_paths);
    let path = bike::laned(path, ways);
    bike::dressed(&mut walkway, ways);
    let mut street_near = Near::default();
    for (at, street) in ways.streets.iter().enumerate() {
        street_near.add_line(&street.line, at);
    }
    let lanes: Vec<&Path> = path
        .iter()
        .filter(|p| p.footing == Footing::Cycle)
        .collect();
    let cycle_curb = bike::curbs(&lanes, ways, &street_near);
    let dashed = bike::dashes(&path, &walkway);
    let split = bike::splits(&path, &walkway);
    let [split_bridge, split_low] = split.bridge;
    let path_end = dead_ends(&path, ways, &hidden);
    let path_over = gone_past(&path);
    // With the ground of the passages, so no lane is drawn where the road already is.
    let road = with_passages(road, &passages.ground, &paved);
    let lane = lane_ground(ways, &road, &paved);
    rails.plain = rail::plain(ways, [&road, &lane, &paved]);
    Shapes {
        cycle: dashed.ground,
        cycle_curb,
        square_path: squared.inlaid(&ways.surfaced_paths),
        path_name: squared.names(&ways.named),
        bridge_cycle: dashed.bridge,
        splits: [split.ground, split_bridge, split_low],
        span,
        rails,
        walkway,
        bridge,
        square: plaza::squares(&ways.squares, &solid, &paved, &path),
        edge: edges(&paved, &solid),
        path,
        path_end,
        path_over,
        crossing: junction::painted(
            crossing.into_iter().chain(other_crossings).collect(),
            ways.latitude,
        ),
        kerb: lowered.kerb,
        slope: lowered.slope,
        tactile: lowered.tactile,
        bump: bumps::shapes(
            &ways.bumps,
            ways.streets.iter().chain(&ways.lanes),
            [&road, &lane],
        ),
        lane,
        road,
        passage: covered(passages.covered, under.covered),
        garage_fade: garages.fade,
        garage_sign: garages.signs,
        arrow_clear: under.arrows,
        name_clear,
        mouth: difference(&passages.spare, &paved),
        sidewalk,
        joint,
    }
}
