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

mod crossing;
mod curb;
mod deck;
mod kerb;
pub mod markings;
mod mvt;
mod plane;
mod roadbed;
mod slab;
mod source;
#[cfg(test)]
mod source_tests;
#[cfg(test)]
mod tests;
pub mod tile;

pub use deck::{Bridge, Edge, Span};
pub use plane::{Line, Point, Shape};
pub use source::StreetTiles;

use curb::{Curbs, Walks};
use plane::{Cutter, area, difference, grow, intersection, line_length, stroke, thinned, union};

/// How wide a sidewalk is, in metres.
pub const SIDEWALK: f64 = 2.5;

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
/// A footpath or steps.
#[derive(Debug, Clone)]
pub struct Path {
    /// Along the middle.
    pub line: Line,
    /// Whether it is steps.
    pub steps: bool,
}
/// A mapped crossing.
#[derive(Debug, Clone)]
pub struct Crossing {
    /// Across the road, or part of the way.
    pub line: Line,
    /// What is painted, or nothing when the map doesn't say. `none` is an unmarked one.
    pub style: Option<String>,
}
/// A kerb that is mapped as lowered for people on foot.
#[derive(Debug, Clone, Copy)]
pub struct Kerb {
    /// Where it was mapped, somewhere near the curb.
    pub at: Point,
    /// Whether it has paving to feel underfoot.
    pub tactile: bool,
}
/// What the map has around one place, in metres. Lines may be cut anywhere and may come twice.
#[derive(Debug, Clone, Default)]
pub struct Ways {
    /// Streets on the ground, without service roads.
    pub streets: Vec<Street>,
    /// Lanes, driveways and other service roads on the ground.
    pub lanes: Vec<Street>,
    /// Streets and lanes on bridges.
    pub decks: Vec<Deck>,
    /// Bike paths on the ground.
    pub cycleways: Vec<Line>,
    /// Footpaths and bike paths on bridges.
    pub walkways: Vec<Line>,
    /// Paved areas, each with its holes. The map doesn't tell a bridge's outline from a square.
    pub areas: Vec<Shape>,
    /// Streets in tunnels.
    pub tunnels: Vec<Street>,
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
}

/// Something with a look of its own: what it is made of, or nothing for the usual.
#[derive(Debug, Clone, Default)]
pub struct Styled<T> {
    /// The shape or line.
    pub of: T,
    /// The look.
    pub style: Option<String>,
}

/// The shapes to draw. No two of the areas on the ground overlap.
#[derive(Debug, Clone, Default)]
pub struct Shapes {
    /// The roadbed.
    pub road: Vec<Shape>,
    /// Sidewalks, less their lowered kerbs, by what they are made of.
    pub sidewalk: Vec<Styled<Vec<Shape>>>,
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
    /// Crosswalks, from curb to curb.
    pub crossing: Vec<Crossing>,
    /// Whole bridges, where the map has their outlines.
    pub span: Vec<Span>,
    /// The footpaths and bike paths (`cycle`) that pass under a whole bridge, as far as it covers
    /// them. They would seem to end at its edges.
    pub beneath: Vec<Styled<Line>>,
    /// The streets on bridges, the lowest first.
    pub bridge: Vec<Bridge>,
}

/// The sidewalks as one shape, whatever they are made of.
fn paving(curbs: &Curbs, solid: &Vec<Shape>) -> Vec<Shape> {
    let along_curbs = curbs
        .runs
        .iter()
        .flat_map(|run| stroke(&thinned(&run.points, 0.02), SIDEWALK * 2.0));
    let elsewhere = curbs
        .elsewhere
        .iter()
        .flat_map(|line| stroke(line, SIDEWALK));
    difference(&union(&along_curbs.chain(elsewhere).collect()), solid)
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

/// The parts of paths that a whole bridge covers.
fn beneath(ways: &Ways, spans: &[Span]) -> Vec<Styled<Line>> {
    if spans.is_empty() {
        return Vec::new();
    }
    let covered: Vec<Shape> = spans.iter().flat_map(|span| span.shape.clone()).collect();
    let covered = Cutter::new(&covered);
    let feet = ways.paths.iter().map(|path| (&path.line, None));
    let bikes = ways.cycleways.iter().map(|line| (line, Some("cycle")));
    feet.chain(bikes)
        .flat_map(|(line, style)| {
            let parts = covered.clip(line, true).into_iter();
            parts.map(move |of| Styled {
                of,
                style: style.map(str::to_owned),
            })
        })
        .collect()
}

/// The footpaths outside the roadbed.
fn footpaths(ways: &Ways, curbs: &Curbs, walks: &Walks, bed: &Cutter) -> Vec<Path> {
    ways.paths
        .iter()
        .flat_map(|path| {
            bed.clip(&curbs.joined(&path.line, &walks.near), false)
                .into_iter()
                .map(|line| Path {
                    line,
                    steps: path.steps,
                })
        })
        .filter(|path| line_length(&path.line) > 0.5)
        .collect()
}

/// Works out the shapes.
pub fn shapes(ways: &Ways) -> Shapes {
    let roadbed::Roadbed {
        road,
        solid,
        openings,
    } = roadbed::roadbed(ways);
    let bed = Cutter::new(&solid);
    let walks = Walks::new(ways, &bed);
    let curbs = Curbs::new(ways, &solid, &walks, &openings);
    let paved = paving(&curbs, &solid);

    let lowered = kerb::lowered(ways, &paved, &curbs);
    let sidewalk = by_surface(difference(&paved, &lowered.cut), &curbs, &walks);

    let mut joint = slab::joints(&curbs, &lowered.sides, &sidewalk, &lowered.kerb);
    joint.extend(lowered.seams.into_iter().map(|of| Styled {
        of,
        style: Some("wing".to_owned()),
    }));
    let (span, bridge) = deck::bridges(ways, &road);
    Shapes {
        beneath: beneath(ways, &span),
        span,
        bridge,
        edge: edges(&paved, &solid),
        path: footpaths(ways, &curbs, &walks, &bed),
        crossing: crossing::crossings(ways, &Cutter::new(&road)),
        kerb: lowered.kerb,
        slope: lowered.slope,
        tactile: lowered.tactile,
        road,
        sidewalk,
        joint,
    }
}
