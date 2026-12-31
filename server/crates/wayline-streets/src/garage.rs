//! The entrances to parking garages: a sign at the wall, and the driveway going on a short way
//! under the building, fading out from the road's colour.

use crate::{
    Deck, Garage, Line, Point, Shape, Street, Ways,
    deck::apart,
    plane::{Cutter, Measured, along, grow, intersection, length, stroke, sub, union, unit},
};

/// A lane passes through an entrance when it is this close.
const MEETS: f64 = 1.0;
/// How far past the wall a lane is followed.
const FOLLOWED: f64 = 25.0;
/// How far in from the wall the driveway fades out, in this many steps.
const FADE: f64 = 4.5;
pub(crate) const STEPS: usize = 9;
/// How wide a driveway is taken to be where no lane says.
const WIDTH: f64 = 4.7;
/// A car park this near with a name has its own sign.
const OWN_SIGN: f64 = 40.0;

#[derive(Debug, Default)]
pub(crate) struct Entrances {
    /// The driveway under the building, a slice for each step of the fade, the wall's first.
    pub(crate) fade: [Vec<Shape>; STEPS],
    pub(crate) signs: Vec<Point>,
}

/// Which way is in: towards the neighbour inside a building, or else away from the one neighbour.
fn inwards(garage: &Garage, walls: &Cutter) -> Option<Point> {
    let ways = || {
        garage
            .towards
            .iter()
            .filter_map(|next| unit(sub(*next, garage.at)))
    };
    // A driveway may be mapped as far as the door only, a few metres short of the wall.
    let inside = |way: &Point| {
        [2.0, 6.0]
            .iter()
            .any(|far| walls.holds(along(garage.at, *way, *far)))
    };
    ways().find(inside).or_else(|| {
        let outside = ways().next()?;
        let on = [-outside[0], -outside[1]];
        inside(&on).then_some(on)
    })
}

/// The lane on from the entrance in that direction, and its width.
fn lane_on(at: Point, way: Point, ways: &Ways) -> Option<(Line, f64)> {
    let lanes = ways.lanes.iter().chain(&ways.tunnel_lanes);
    lanes
        .filter(|lane| lane.line.len() >= 2)
        .find_map(|Street { line, width }| {
            let measured = Measured::new(line);
            let steps = line.windows(2).zip(&measured.at);
            let from = steps
                .map(|(s, far)| {
                    let (on, off) = crate::plane::nearest(at, s[0], s[1]);
                    (off, far + length(sub(on, s[0])))
                })
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .filter(|(off, _)| *off < MEETS)?
                .1;
            let ahead = |part: &Line| {
                let end = part.last()?;
                let gone = sub(*end, at);
                (gone[0] * way[0] + gone[1] * way[1] > 1.0).then_some(())
            };
            let on = measured.between(from, from + FOLLOWED);
            let mut back = measured.between(from - FOLLOWED, from);
            back.reverse();
            let part = [on, back].into_iter().find(|part| ahead(part).is_some())?;
            Some((part, *width))
        })
}

/// The part of the lane that is under the building, from the wall nearest the entrance.
fn under(part: &Line, at: Point, inside: &Cutter) -> Option<Line> {
    let from_door = |line: &Line| line.first().map_or(f64::MAX, |p| length(sub(*p, at)));
    inside
        .clip(part, true)
        .into_iter()
        .map(|mut line| {
            if line
                .last()
                .is_some_and(|p| length(sub(*p, at)) < from_door(&line))
            {
                line.reverse();
            }
            line
        })
        .min_by(|a, b| from_door(a).total_cmp(&from_door(b)))
}

/// Adds the slices of a driveway `width` wide along `part`, one for each step of the fade.
#[allow(clippy::cast_precision_loss, reason = "a few steps")]
fn slice(part: &Line, width: f64, drawn: &mut [Vec<Shape>; STEPS]) {
    let measured = Measured::new(part);
    let at = |step: usize| step as f64 * FADE / STEPS as f64;
    for (step, slices) in drawn.iter_mut().enumerate() {
        let line = measured.between(at(step), at(step + 1));
        if line.len() >= 2 {
            slices.extend(stroke(&line, width));
        }
    }
}

/// Whether an entrance is out of sight under a bridge: `over` covers it, and no lane on a bridge
/// leads to it.
fn hidden(garage: &Garage, over: &Cutter, ways: &Ways) -> bool {
    let up = |deck: &Deck| apart(garage.at, &deck.street.line) < MEETS;
    over.holds(garage.at) && !ways.decks.iter().any(up)
}

/// The entrances that can be seen. `bridges` is what the bridges cover.
pub(crate) fn entrances(ways: &Ways, bridges: &Vec<Shape>) -> Entrances {
    let mut out = Entrances::default();
    if ways.garages.is_empty() {
        return out;
    }
    // A wall under a bridge's edge is as good as under it.
    let over = Cutter::new(&grow(bridges, 1.5));
    let rings = ways.buildings.iter().map(|ring| vec![ring.clone()]);
    let walls = union(&rings.collect());
    let inside = Cutter::new(&walls);
    let mut drawn: [Vec<Shape>; STEPS] = Default::default();
    for garage in ways.garages.iter().filter(|g| !hidden(g, &over, ways)) {
        let own = |p: &Point| length(sub(*p, garage.at)) < OWN_SIGN;
        if !ways.car_parks.iter().any(own) {
            out.signs.push(garage.at);
        }
        let Some(way) = inwards(garage, &inside) else {
            continue;
        };
        let (part, width) = lane_on(garage.at, way, ways)
            .unwrap_or_else(|| (vec![garage.at, along(garage.at, way, FOLLOWED)], WIDTH));
        let Some(part) = under(&part, garage.at, &inside) else {
            continue;
        };
        slice(&part, width, &mut drawn);
    }
    out.fade = drawn.map(|slices| intersection(&union(&slices), &walls));
    out
}
