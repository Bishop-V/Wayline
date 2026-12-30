//! Road edges from what is mapped beside them: grass and gardens, and sidewalks mapped as lines of
//! their own. Each side of a street goes by itself, where an edge runs along it for a good stretch.

use std::collections::HashMap;

use crate::{
    Line, Point, SIDEWALK, Shape, Ways,
    plane::{along, cross, difference, dot, length, nearest, sub, union, unit},
};

/// How far apart a street's edge is looked for, in metres.
const STEP: f64 = 2.0;
/// An edge counts when it runs along the road for this many looks in a row,
const GOOD: usize = 6;
/// never further than this from one to the next.
const EVEN: f64 = 0.8;
/// A gap in an edge no longer than this many looks is bridged.
const GAP: usize = 4;
/// How often the moves are smoothed.
const SMOOTHED: usize = 4;
/// How nearly parallel to the road an edge runs: the cosine of the angle between them.
const PARALLEL: f64 = 0.9;
/// Grass takes a side in as far as this share of half the road: set widths are generous, and a
/// quiet street between lawns is often half as wide. A sidewalk takes it in at most this far,
const GRASS_IN: f64 = 0.3;
/// and this share of half the road,
const IN: (f64, f64) = (1.5, 0.3);
/// and goes out at most this far and this share.
const OUT: (f64, f64) = (2.0, 0.4);
/// How fast a side moves where an edge starts or stops counting: metres out for each along.
const EASE: f64 = 0.25;
/// A mapped sidewalk takes the road out no further than this: it is drawn against the curb
/// wherever it was mapped, so only a sliver between the two goes to the road.
const SLIVER: f64 = 0.5;
/// How far into the road as set the added and the cut ground reach, so that no seam shows.
const SEAM: f64 = 0.5;

/// What the mapped edges change about the road.
pub(crate) struct Edges {
    add: Vec<Shape>,
    cut: Vec<Shape>,
}

/// A place along a street and which way is left of it.
#[derive(Clone, Copy)]
struct Look {
    at: Point,
    left: Point,
}

/// A step of an edge, and how far in from the line its road's edge would be.
#[derive(Clone, Copy)]
struct Step {
    from: Point,
    to: Point,
    inset: f64,
    /// The street it is a step of, for one of a street's.
    of: usize,
}

/// Every [`STEP`] along a line, its ends included.
fn looks(line: &Line) -> Vec<Look> {
    let mut out = Vec::new();
    for step in line.windows(2) {
        let way = sub(step[1], step[0]);
        let Some(forward) = unit(way) else { continue };
        let left = [-forward[1], forward[0]];
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a street's length in steps"
        )]
        let count = (length(way) / STEP).ceil().max(1.0) as u32;
        for i in 0..count {
            let done = length(way) * f64::from(i) / f64::from(count);
            out.push(Look {
                at: along(step[0], forward, done),
                left,
            });
        }
    }
    if let (Some(last), Some(&end)) = (out.last().copied(), line.last()) {
        out.push(Look { at: end, ..last });
    }
    out
}

/// The side of a square of the [`Grid`], in metres.
const SQUARE: f64 = 12.0;

/// Steps filed by the squares they pass, so that each look asks only those around it.
#[derive(Default)]
struct Grid {
    steps: Vec<Step>,
    squares: HashMap<(i32, i32), Vec<usize>>,
}

/// The squares around a box.
fn squares(low: Point, high: Point) -> impl Iterator<Item = (i32, i32)> {
    #[allow(clippy::cast_possible_truncation, reason = "grid squares")]
    let span = move |axis: usize| {
        (low[axis] / SQUARE).floor() as i32..=(high[axis] / SQUARE).floor() as i32
    };
    span(0).flat_map(move |x| span(1).map(move |y| (x, y)))
}

impl Grid {
    fn add(&mut self, line: &Line, inset: f64, of: usize) {
        for s in line.windows(2) {
            let (from, to) = (s[0], s[1]);
            // A long step is filed piece by piece, not by the whole box around it.
            #[allow(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "a step's length in squares"
            )]
            let pieces = (length(sub(to, from)) / SQUARE).ceil().max(1.0) as u32;
            for i in 0..pieces {
                let at = |i: u32| along(from, sub(to, from), f64::from(i) / f64::from(pieces));
                let (a, b) = (at(i), at(i + 1));
                let low = [a[0].min(b[0]), a[1].min(b[1])];
                let high = [a[0].max(b[0]), a[1].max(b[1])];
                for square in squares(low, high) {
                    self.squares
                        .entry(square)
                        .or_default()
                        .push(self.steps.len());
                }
            }
            self.steps.push(Step {
                from,
                to,
                inset,
                of,
            });
        }
    }

    /// The steps that pass within `reach` of `at`, some of them more than once.
    fn around(&self, at: Point, reach: f64) -> impl Iterator<Item = &Step> {
        let low = [at[0] - reach, at[1] - reach];
        let high = [at[0] + reach, at[1] + reach];
        squares(low, high)
            .filter_map(|square| self.squares.get(&square))
            .flatten()
            .map(|i| &self.steps[*i])
    }
}

/// The edges that are mapped: grass, and the sidewalks mapped as their own lines.
fn edge_grid(ways: &Ways) -> Grid {
    let mut grid = Grid::default();
    for line in &ways.grass {
        grid.add(line, 0.0, 0);
    }
    for walk in &ways.sidewalks {
        grid.add(&walk.line, SIDEWALK / 2.0, 0);
    }
    grid
}

/// An edge beside the road: how far from its line, and whether it is a sidewalk's.
#[derive(Clone, Copy)]
struct Hit {
    far: f64,
    walk: bool,
}

/// The nearest edge from `look` that runs along the road on the side `out`.
fn hit(look: Look, out: Point, edges: &Grid, reach: f64) -> Option<Hit> {
    let forward = [look.left[1], -look.left[0]];
    // Around the middle of the way out that an edge could be.
    edges
        .around(along(look.at, out, reach / 2.0), reach / 2.0)
        .filter_map(|step| {
            let edge = sub(step.to, step.from);
            if dot(unit(edge)?, forward).abs() < PARALLEL {
                return None;
            }
            let turn = cross(out, edge);
            let gap = sub(step.from, look.at);
            let (far, share) = (cross(gap, edge) / turn, cross(gap, out) / turn);
            (far > 0.0 && (0.0..=1.0).contains(&share)).then_some(Hit {
                far: far - step.inset,
                walk: step.inset > 0.0,
            })
        })
        .min_by(|a, b| a.far.total_cmp(&b.far))
}

/// Whether two finds this many looks apart, this much further out, are one edge with a gap.
fn bridges(apart: usize, further: f64) -> bool {
    (2..=GAP + 1).contains(&apart) && further.abs() <= EVEN * 2.0
}

/// Fills the short gaps in what was found, such as where an edge has a notch, along a straight
/// line from one side to the other. Never over a junction.
fn bridge(found: &mut [Option<f64>], clear: &[bool]) {
    let mut last: Option<(usize, f64)> = None;
    for at in 0..found.len() {
        let Some(next) = found[at] else { continue };
        if let Some((from, was)) = last
            && bridges(at - from, next - was)
            && clear[from..at].iter().all(|clear| *clear)
        {
            #[allow(clippy::cast_precision_loss, reason = "a few looks")]
            for (i, gap) in found.iter_mut().enumerate().take(at).skip(from + 1) {
                let share = (i - from) as f64 / (at - from) as f64;
                *gap = Some(was + (next - was) * share);
            }
        }
        last = Some((at, next));
    }
}

/// How far out an edge may be and still be this road's: nothing for one that isn't.
fn counted(hit: Hit, half: f64) -> Option<f64> {
    let widest = (half + OUT.0).min(half * (1.0 + OUT.1));
    let range = if hit.walk {
        (half - IN.0).max(half * (1.0 - IN.1))..=widest.min(half + SLIVER)
    } else {
        half * GRASS_IN..=widest
    };
    range.contains(&hit.far).then_some(hit.far)
}

/// Whether what was found at two looks in a row is one edge.
fn goes_on(last: Option<f64>, next: Option<f64>) -> bool {
    last.zip(next)
        .is_some_and(|(last, next)| (next - last).abs() <= EVEN)
}

/// What was found, as moves out from `half`, where an edge runs for [`GOOD`] looks or more.
fn long_runs(found: &[Option<f64>], half: f64) -> Vec<f64> {
    let mut out = vec![0.0; found.len()];
    let mut first = 0;
    for at in 1..=found.len() {
        if goes_on(found[at - 1], found.get(at).copied().flatten()) {
            continue;
        }
        if at - first >= GOOD {
            for (by, d) in out[first..at].iter_mut().zip(&found[first..at]) {
                *by = d.map_or(0.0, |d| d - half);
            }
        }
        first = at;
    }
    out
}

/// Smooths the moves within the edges found only: nothing moves where there is none.
fn smooth(out: &mut [f64]) {
    let still: Vec<bool> = out.iter().map(|by| *by == 0.0).collect();
    for _ in 0..SMOOTHED {
        let rough = out.to_vec();
        for (i, three) in rough.windows(3).enumerate() {
            out[i + 1] = (three[0] + three[1] * 2.0 + three[2]) / 4.0;
        }
    }
    for (by, still) in out.iter_mut().zip(still) {
        if still {
            *by = 0.0;
        }
    }
}

/// Holds each move to little more than the last one's, going through the looks in `order`.
fn ease(out: &mut [f64], order: impl Iterator<Item = (usize, usize)>) {
    for (last, at) in order {
        let most = out[last].abs() + EASE * STEP;
        out[at] = out[at].clamp(-most, most);
    }
}

/// How far the road's edge moves out from `half` at each look: nothing where no edge counts.
fn moves(found: &[Option<Hit>], clear: &[bool], half: f64) -> Vec<f64> {
    let mut found: Vec<Option<f64>> = found
        .iter()
        .map(|hit| hit.and_then(|hit| counted(hit, half)))
        .collect();
    bridge(&mut found, clear);
    let mut out = long_runs(&found, half);
    smooth(&mut out);
    // Both ways, so that an edge starts and stops counting along a slant, never past it.
    let after = 1..out.len();
    ease(&mut out, after.clone().map(|i| (i - 1, i)));
    ease(&mut out, after.rev().map(|i| (i, i - 1)));
    out
}

/// The streets, to tell where they meet.
struct Junctions<'a> {
    ways: &'a Ways,
    steps: Grid,
    widest: f64,
}

impl<'a> Junctions<'a> {
    fn new(ways: &'a Ways) -> Self {
        let mut steps = Grid::default();
        for (at, street) in ways.streets.iter().enumerate() {
            steps.add(&street.line, 0.0, at);
        }
        let widest = ways.streets.iter().map(|s| s.width).fold(0.0, f64::max);
        Self {
            ways,
            steps,
            widest,
        }
    }

    /// Whether another street than `of` crosses or leaves at `look`, so near that the road there
    /// is both's.
    fn at(&self, of: usize, look: Look) -> bool {
        let forward = [look.left[1], -look.left[0]];
        let half = self.ways.streets[of].width / 2.0;
        self.steps
            .around(look.at, self.widest / 2.0 + half + 1.0)
            .filter(|step| step.of != of)
            .any(|step| {
                let reach = self.ways.streets[step.of].width / 2.0 + half + 1.0;
                unit(sub(step.to, step.from)).is_some_and(|way| dot(way, forward).abs() < PARALLEL)
                    && nearest(look.at, step.from, step.to).1 < reach
            })
    }
}

/// The ground along one side, from `near` out to where each look's edge is, as one ring for each
/// stretch that moves out, or in with `by` the other way round. Counterclockwise.
fn strips(looks: &[Look], side: f64, half: f64, by: &[f64]) -> Vec<Shape> {
    let near = half - SEAM.copysign(by.iter().sum());
    let moved: Vec<bool> = by.iter().map(|by| by.abs() > 0.05).collect();
    let mut out = Vec::new();
    let mut first = 0;
    while first < moved.len() {
        if !moved[first] {
            first += 1;
            continue;
        }
        let end = (first..moved.len())
            .find(|i| !moved[*i])
            .unwrap_or(moved.len());
        // With the look on each side of the stretch, where the edge is back at its set place.
        let stretch = first.saturating_sub(1)..(end + 1).min(moved.len());
        let at = |i: usize, far: f64| along(looks[i].at, looks[i].left, side * far);
        let inner = stretch.clone().map(|i| at(i, near));
        let outer = stretch.rev().map(|i| at(i, half + by[i]));
        let mut ring: Line = inner.chain(outer).collect();
        let next = ring.iter().cycle().skip(1);
        let area: f64 = ring.iter().zip(next).map(|(a, b)| cross(*a, *b)).sum();
        if area < 0.0 {
            ring.reverse();
        }
        out.push(vec![ring]);
        first = end;
    }
    out
}

/// What the mapped edges change about the road.
pub(crate) fn mapped(ways: &Ways) -> Edges {
    let mut edges = Edges {
        add: Vec::new(),
        cut: Vec::new(),
    };
    let walls = edge_grid(ways);
    if walls.steps.is_empty() {
        return edges;
    }
    let junctions = Junctions::new(ways);
    let all = ways.streets.iter().enumerate();
    for (at, street) in all.filter(|(_, street)| street.line.len() >= 2) {
        let looks = looks(&street.line);
        let half = street.width / 2.0;
        let clear: Vec<bool> = looks.iter().map(|look| !junctions.at(at, *look)).collect();
        for side in [1.0, -1.0] {
            let found: Vec<Option<Hit>> = looks
                .iter()
                .zip(&clear)
                .map(|(look, clear)| {
                    let out = [look.left[0] * side, look.left[1] * side];
                    clear
                        .then(|| hit(*look, out, &walls, half + OUT.0 + SIDEWALK))
                        .flatten()
                })
                .collect();
            let moved = moves(&found, &clear, half);
            let wider: Vec<f64> = moved.iter().map(|by| by.max(0.0)).collect();
            let narrower: Vec<f64> = moved.iter().map(|by| by.min(0.0)).collect();
            edges.add.extend(strips(&looks, side, half, &wider));
            edges.cut.extend(strips(&looks, side, half, &narrower));
        }
    }
    edges
}

impl Edges {
    /// `road` with its edges where the map has them.
    pub(crate) fn shape(&self, road: Vec<Shape>) -> Vec<Shape> {
        if self.add.is_empty() && self.cut.is_empty() {
            return road;
        }
        let wider: Vec<Shape> = road.into_iter().chain(self.add.iter().cloned()).collect();
        if self.cut.is_empty() {
            return union(&wider);
        }
        difference(&wider, &union(&self.cut))
    }
}
