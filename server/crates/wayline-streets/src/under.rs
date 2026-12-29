//! What runs under something else, and what stops at a bridge's road.
//!
//! A street or lane on the ground that runs into a building is drawn faintly over it, so it doesn't
//! look chopped off at the wall. No one-way arrow goes over a building or a bridge its road runs
//! under. A path on a bridge that ends on its road stops at the road's edge, as one does at a curb.

use crate::{
    Deck, Line, Point, Shape, Ways,
    deck::{Bridge, apart},
    plane::{
        Cutter, along, dot, grow, intersection, length, line_length, stroke, sub, union, unit,
    },
    walkway::Walkway,
};

/// A way runs at least this far into a building before it shows over it.
const INTO: f64 = 3.0;
/// Lines meet when they are this close.
const MEETS: f64 = 0.8;
/// Gaps narrower than twice this between the lanes under a roof are filled.
const SLIT: f64 = 0.3;
/// No arrow is this near to the next place that holds them off.
const EVERY: f64 = 3.0;
/// A path stops this far outside a road, about half its own width.
const CLEAR: f64 = 0.5;
/// No more of a path's end is cut off than this.
const MOST: f64 = 8.0;

/// The parts of the ground's ways inside buildings, and where arrows are held off.
#[derive(Debug, Default)]
pub(crate) struct Under {
    pub(crate) covered: Vec<Shape>,
    pub(crate) arrows: Vec<Point>,
}

/// Places along a line, its start among them.
fn places(line: &Line) -> impl Iterator<Item = Point> + '_ {
    line.windows(2).flat_map(|s| {
        let way = sub(s[1], s[0]);
        let long = length(way);
        let steps = (long / EVERY).ceil().max(1.0);
        let on = unit(way).unwrap_or([0.0, 0.0]);
        (0..)
            .map(f64::from)
            .take_while(move |step| *step < steps)
            .map(move |step| along(s[0], on, step * long / steps))
    })
}

/// Whether a way goes on from `end`, or `end` is no end of `line` at all.
fn goes_on(end: Point, line: &Line, ways: &Ways) -> bool {
    let tip = |p: Point| length(sub(p, end)) < 0.01;
    if !tip(line[0]) && !tip(line[line.len() - 1]) {
        return true;
    }
    ways.streets
        .iter()
        .chain(&ways.lanes)
        .chain(&ways.tunnels)
        .chain(&ways.tunnel_lanes)
        .filter(|on| on.line.len() >= 2 && on.line != *line)
        .any(|on| apart(end, &on.line) < MEETS)
}

pub(crate) fn under(ways: &Ways, bridges: &[Bridge]) -> Under {
    let rings = ways.buildings.iter().map(|ring| vec![ring.clone()]);
    let walls = union(&rings.collect());
    let inside = Cutter::new(&walls);
    let decks: Vec<Shape> = bridges.iter().flat_map(|b| b.shape.clone()).collect();
    let below = Cutter::new(&union(&decks));
    let mut out = Under::default();
    let mut drawn = Vec::new();
    for street in ways.streets.iter().chain(&ways.lanes) {
        if street.line.len() < 2 {
            continue;
        }
        for part in inside.clip(&street.line, true) {
            let ends = [part[0], part[part.len() - 1]];
            // A driveway that ends in a house's garage stays under its roof.
            if line_length(&part) >= INTO
                && ends.iter().all(|end| goes_on(*end, &street.line, ways))
            {
                drawn.extend(stroke(&part, street.width));
                out.arrows.extend(places(&part));
            }
        }
        for part in below.clip(&street.line, true) {
            out.arrows.extend(places(&part));
        }
    }
    // Lanes that meet at an angle leave slits between them: grown and shrunk again, there are none.
    let closed = grow(&grow(&union(&drawn), SLIT), -SLIT);
    out.covered = intersection(&closed, &walls);
    out
}

/// Whether a path goes on from its first point, another way than it came.
fn carries_on(line: &Line, others: &[Line]) -> bool {
    let end = line[0];
    let Some(ours) = unit(sub(line[1], end)) else {
        return false;
    };
    others.iter().any(|other| {
        (0..other.len()).any(|at| {
            length(sub(other[at], end)) < 0.3
                && [at.checked_sub(1), Some(at + 1)]
                    .into_iter()
                    .flatten()
                    .filter_map(|next| other.get(next))
                    .filter_map(|next| unit(sub(*next, end)))
                    .any(|way| dot(ours, way) < 0.9)
        })
    })
}

/// `line` with its first point moved back off the road it ends on.
fn cut_back(line: &Line, decks: &[Deck]) -> Option<Line> {
    let roads = || decks.iter().filter(|d| d.street.line.len() >= 2);
    let on = |p: Point, spare: f64| {
        roads().any(|d| apart(p, &d.street.line) < d.street.width / 2.0 + spare)
    };
    if !roads().any(|d| apart(line[0], &d.street.line) < MEETS) {
        return None;
    }
    let mut gone = 0.0;
    for (at, s) in line.windows(2).enumerate() {
        let (long, way) = (length(sub(s[1], s[0])), unit(sub(s[1], s[0]))?);
        let mut step = 0.0;
        while step < long {
            let p = along(s[0], way, step);
            if !on(p, CLEAR) {
                let mut out = vec![p];
                // Not from just short of a bend, where what is left would stick out sideways.
                if line.len() > at + 2 && length(sub(s[1], p)) < 1.0 {
                    out.clear();
                }
                out.extend(&line[at + 1..]);
                return Some(out);
            }
            step += 0.2;
            if gone + step > MOST {
                return None;
            }
        }
        gone += long;
    }
    // All of it is on the road.
    Some(Vec::new())
}

/// Takes the ends of the paths on bridges back off the roads that they end on.
pub(crate) fn stop_at_decks(walkway: &mut [Walkway], decks: &[Deck]) {
    let all: Vec<Line> = walkway.iter().map(|path| path.line.clone()).collect();
    for path in walkway {
        for _ in 0..2 {
            path.line.reverse();
            if path.line.len() >= 2
                && !carries_on(&path.line, &all)
                && let Some(line) = cut_back(&path.line, decks)
            {
                path.line = line;
            }
        }
    }
}
