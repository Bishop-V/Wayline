//! Road edges from what is mapped beside them: grass and gardens, and sidewalks mapped as lines of
//! their own. Each side of a street goes by itself, where an edge runs along it for a good stretch.

use crate::{
    Line, Point, SIDEWALK, Shape, Street, Ways,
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
/// A side comes in at most this far, and at most this share of half the road,
const IN: (f64, f64) = (1.5, 0.3);
/// and goes out at most this far and this share.
const OUT: (f64, f64) = (2.0, 0.4);
/// How fast a side moves where an edge starts or stops counting: metres out for each along.
const EASE: f64 = 0.25;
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

/// The steps of the mapped edges that could be any of this street's.
fn near(ways: &Ways, street: &Street) -> Vec<Step> {
    let reach = street.width / 2.0 + OUT.0 + SIDEWALK;
    let bound = |axis: usize| {
        let along = street.line.iter().map(|p| p[axis]);
        let low = along.clone().fold(f64::MAX, f64::min);
        (low - reach, along.fold(f64::MIN, f64::max) + reach)
    };
    let (across, down) = (bound(0), bound(1));
    let inside =
        |p: Point| (across.0..=across.1).contains(&p[0]) && (down.0..=down.1).contains(&p[1]);
    let grass = ways.grass.iter().map(|line| (line, 0.0));
    let walks = ways.sidewalks.iter().map(|w| (&w.line, SIDEWALK / 2.0));
    grass
        .chain(walks)
        .flat_map(|(line, inset)| {
            line.windows(2).map(move |s| Step {
                from: s[0],
                to: s[1],
                inset,
            })
        })
        .filter(|s| {
            // A long step may pass by with both its ends outside.
            let low = |axis: usize| s.from[axis].min(s.to[axis]);
            let high = |axis: usize| s.from[axis].max(s.to[axis]);
            inside(s.from)
                || inside(s.to)
                || low(0) <= across.1
                    && high(0) >= across.0
                    && low(1) <= down.1
                    && high(1) >= down.0
        })
        .collect()
}

/// How far from `look` the nearest edge is that runs along the road on the side `out`.
fn hit(look: Look, out: Point, steps: &[Step]) -> Option<f64> {
    let forward = [look.left[1], -look.left[0]];
    steps
        .iter()
        .filter_map(|step| {
            let edge = sub(step.to, step.from);
            if dot(unit(edge)?, forward).abs() < PARALLEL {
                return None;
            }
            let turn = cross(out, edge);
            let gap = sub(step.from, look.at);
            let (far, share) = (cross(gap, edge) / turn, cross(gap, out) / turn);
            (far > 0.0 && (0.0..=1.0).contains(&share)).then_some(far - step.inset)
        })
        .min_by(f64::total_cmp)
}

/// Fills the short gaps in what was found, such as where an edge has a notch, along a straight
/// line from one side to the other. Never over a junction.
fn bridge(found: &mut [Option<f64>], clear: &[bool]) {
    let mut last: Option<(usize, f64)> = None;
    for at in 0..found.len() {
        let Some(next) = found[at] else { continue };
        if let Some((from, was)) = last
            && (2..=GAP + 1).contains(&(at - from))
            && (next - was).abs() <= EVEN * 2.0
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

/// How far the road's edge moves out from `half` at each look: nothing where no edge counts.
fn moves(found: &[Option<f64>], clear: &[bool], half: f64) -> Vec<f64> {
    let narrowest = (half - IN.0).max(half * (1.0 - IN.1));
    let widest = (half + OUT.0).min(half * (1.0 + OUT.1));
    let mut found: Vec<Option<f64>> = found
        .iter()
        .map(|d| d.filter(|d| (narrowest..=widest).contains(d)))
        .collect();
    bridge(&mut found, clear);
    let mut out = vec![0.0; found.len()];
    let mut first = 0;
    for at in 1..=found.len() {
        let goes_on = found
            .get(at)
            .copied()
            .flatten()
            .is_some_and(|next| found[at - 1].is_some_and(|last| (next - last).abs() <= EVEN));
        if goes_on {
            continue;
        }
        if at - first >= GOOD {
            for i in first..at {
                out[i] = found[i].map_or(0.0, |d| d - half);
            }
        }
        first = at;
    }
    // Smoothed within the edges found only: nothing moves where there is none.
    let counted: Vec<bool> = out.iter().map(|by| *by != 0.0).collect();
    for _ in 0..SMOOTHED {
        let rough = out.clone();
        for (i, three) in rough.windows(3).enumerate() {
            out[i + 1] = (three[0] + three[1] * 2.0 + three[2]) / 4.0;
        }
    }
    for (by, counted) in out.iter_mut().zip(counted) {
        if !counted {
            *by = 0.0;
        }
    }
    // Eased both ways, so that an edge starts and stops counting along a slant, never past it.
    let ease = EASE * STEP;
    for i in (1..out.len()).chain((1..out.len()).rev().map(|i| i - 1)) {
        let before = i.checked_sub(1).map(|i| out[i]);
        for next in [before, out.get(i + 1).copied()].into_iter().flatten() {
            let most = next.abs() + ease;
            out[i] = out[i].clamp(-most, most);
        }
    }
    out
}

/// Whether another street crosses or leaves at `look`, so near that the road there is both's.
fn junction(ways: &Ways, at: usize, look: Look, half: f64) -> bool {
    let forward = [look.left[1], -look.left[0]];
    let others = ways.streets.iter().enumerate();
    others.filter(|(other, _)| *other != at).any(|(_, other)| {
        let reach = other.width / 2.0 + half + 1.0;
        other.line.windows(2).any(|s| {
            unit(sub(s[1], s[0])).is_some_and(|way| dot(way, forward).abs() < PARALLEL)
                && nearest(look.at, s[0], s[1]).1 < reach
        })
    })
}

/// The ground between two looks, from `near` to `far` out on one side, as a counterclockwise ring.
fn quad(looks: [Look; 2], side: f64, near: f64, far: [f64; 2]) -> Shape {
    let at = |i: usize, out: f64| along(looks[i].at, looks[i].left, side * out);
    let mut ring = vec![at(0, near), at(0, far[0]), at(1, far[1]), at(1, near)];
    let area: f64 = (0..4).map(|i| cross(ring[i], ring[(i + 1) % 4])).sum();
    if area < 0.0 {
        ring.reverse();
    }
    vec![ring]
}

/// What the mapped edges change about the road.
pub(crate) fn mapped(ways: &Ways) -> Edges {
    let mut edges = Edges {
        add: Vec::new(),
        cut: Vec::new(),
    };
    let streets = ways.streets.iter().enumerate();
    for (at, street) in streets.filter(|(_, street)| street.line.len() >= 2) {
        let steps = near(ways, street);
        if steps.is_empty() {
            continue;
        }
        let looks = looks(&street.line);
        let half = street.width / 2.0;
        let clear: Vec<bool> = looks
            .iter()
            .map(|look| !junction(ways, at, *look, half))
            .collect();
        for side in [1.0, -1.0] {
            let found: Vec<Option<f64>> = looks
                .iter()
                .zip(&clear)
                .map(|(look, clear)| {
                    let out = [look.left[0] * side, look.left[1] * side];
                    hit(*look, out, &steps).filter(|_| *clear)
                })
                .collect();
            let moved = moves(&found, &clear, half);
            for (pair, by) in looks.windows(2).zip(moved.windows(2)) {
                let pair = [pair[0], pair[1]];
                let far = [half + by[0], half + by[1]];
                if by[0].max(by[1]) > 0.05 {
                    let far = far.map(|far| far.max(half));
                    edges.add.push(quad(pair, side, half - SEAM, far));
                }
                if by[0].min(by[1]) < -0.05 {
                    let far = far.map(|far| far.min(half));
                    edges.cut.push(quad(pair, side, half + SEAM, far));
                }
            }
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
        difference(&union(&wider), &union(&self.cut))
    }
}
