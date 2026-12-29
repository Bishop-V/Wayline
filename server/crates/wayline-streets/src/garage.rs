//! The entrances to parking garages: a sign at the wall, and the driveway going on under the
//! building, faint with a dashed line down each side.

use crate::{
    Garage, Line, Point, Shape, Street, Ways,
    plane::{Cutter, Measured, along, intersection, length, stroke, sub, union, unit},
};

/// A lane passes through an entrance when it is this close.
const MEETS: f64 = 1.0;
/// How far past the wall a lane is followed.
const FOLLOWED: f64 = 25.0;
/// Without a lane past the wall, this much of the driveway is drawn.
const STUB: f64 = 8.0;
/// How wide a driveway is taken to be where no lane says.
const WIDTH: f64 = 4.7;
/// A car park this near with a name has its own sign.
const OWN_SIGN: f64 = 40.0;

#[derive(Debug, Default)]
pub(crate) struct Entrances {
    pub(crate) tint: Vec<Shape>,
    pub(crate) sides: Vec<Line>,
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

/// Both sides of a line, `half` out from it.
fn beside(line: &Line, half: f64) -> [Line; 2] {
    [half, -half].map(|out| {
        let ends = line.windows(2).filter_map(move |s| {
            let way = unit(sub(s[1], s[0]))?;
            let off = [-way[1], way[0]];
            Some([along(s[0], off, out), along(s[1], off, out)])
        });
        ends.flatten().collect()
    })
}

pub(crate) fn entrances(ways: &Ways) -> Entrances {
    let mut out = Entrances::default();
    if ways.garages.is_empty() {
        return out;
    }
    let rings = ways.buildings.iter().map(|ring| vec![ring.clone()]);
    let walls = union(&rings.collect());
    let inside = Cutter::new(&walls);
    let mut drawn = Vec::new();
    for garage in &ways.garages {
        let own = |p: &Point| length(sub(*p, garage.at)) < OWN_SIGN;
        if !ways.car_parks.iter().any(own) {
            out.signs.push(garage.at);
        }
        let Some(way) = inwards(garage, &inside) else {
            continue;
        };
        let (part, width) = lane_on(garage.at, way, ways)
            .unwrap_or_else(|| (vec![garage.at, along(garage.at, way, STUB)], WIDTH));
        drawn.extend(stroke(&part, width));
        for side in beside(&part, width / 2.0) {
            out.sides.extend(inside.clip(&side, true));
        }
    }
    out.tint = intersection(&union(&drawn), &walls);
    out
}
