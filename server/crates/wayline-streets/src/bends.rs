//! Bends: a line mapped with few points is drawn with corners, so the gentle ones are curved
//! before the line gets its width. Whether a point is a bend is asked of every line that has it,
//! so it makes no difference how the lines were cut or whether some come twice.

use std::collections::HashMap;

use crate::plane::{Line, Point, along, cross, dot, length, sub, thinned, unit};

/// A sharper turn than this, in radians, is a real corner.
const GENTLE: f64 = 0.9;
/// A straighter one than this is no bend at all.
const STRAIGHT: f64 = 0.05;
/// The curve passes the mapped point by at most this much.
const ASIDE: f64 = 1.0;
/// The curve turns at most this much from one of its points to the next.
const FINE: f64 = 0.09;

/// Which mapped point this is, to the nearest few centimetres.
#[allow(clippy::cast_possible_truncation, reason = "metres within a few tiles")]
fn key(p: Point) -> (i32, i32) {
    ((p[0] * 20.0).round() as i32, (p[1] * 20.0).round() as i32)
}

/// A way the lines leave a point, and how far the longest goes that way.
type Ways = Vec<(Point, f64)>;

/// The bends of all the lines taken together.
pub(crate) struct Bends {
    at: HashMap<(i32, i32), Ways>,
}

impl Bends {
    pub(crate) fn new<'a>(lines: impl Iterator<Item = &'a Line>) -> Self {
        let mut at: HashMap<(i32, i32), Ways> = HashMap::new();
        for line in lines {
            for s in line.windows(2) {
                for (from, to) in [(s[0], s[1]), (s[1], s[0])] {
                    let step = sub(to, from);
                    let Some(way) = unit(step) else { continue };
                    let ways = at.entry(key(from)).or_default();
                    let same = |w: &&mut (Point, f64)| dot(w.0, way) > 0.999;
                    match ways.iter_mut().find(same) {
                        Some(known) => known.1 = known.1.max(length(step)),
                        None => ways.push((way, length(step))),
                    }
                }
            }
        }
        Self { at }
    }

    /// The two ways on from a point that is a gentle bend, and how far along each the curve
    /// starts. A junction is none, and nor is a line's end.
    fn bend(&self, p: Point) -> Option<([Point; 2], f64)> {
        let [(a, a_long), (b, b_long)] = self.at.get(&key(p))?[..] else {
            return None;
        };
        let turn = std::f64::consts::PI - cross(a, b).abs().atan2(dot(a, b));
        if !(STRAIGHT..GENTLE).contains(&turn) {
            return None;
        }
        // A curve from `reach` before the point to `reach` after passes it by half this.
        let reach = 2.0 * ASIDE / (turn / 2.0).sin();
        // Half a step each, so the next bend has the other half.
        Some(([a, b], reach.min(a_long / 2.0).min(b_long / 2.0)))
    }

    /// The part of the curve at `p` that a line has which goes from there to `to`, from the point
    /// outwards. It starts in the middle of the curve.
    fn side(&self, p: Point, to: Point) -> Option<Line> {
        let ([a, b], reach) = self.bend(p)?;
        let way = unit(sub(to, p))?;
        let (near, far) = if dot(way, a) > dot(way, b) {
            (a, b)
        } else {
            (b, a)
        };
        let (start, end) = (along(p, far, reach), along(p, near, reach));
        let turn = std::f64::consts::PI - cross(a, b).abs().atan2(dot(a, b));
        let steps = (turn / 2.0 / FINE).ceil().max(1.0);
        // A line cut just past the point has no more of the curve than it has of the step.
        let long = length(sub(to, p));
        let mut out = Line::new();
        let mut k = 0.0;
        while k <= steps {
            let t = 0.5 + 0.5 * k / steps;
            let [u, v, w] = [(1.0 - t) * (1.0 - t), 2.0 * t * (1.0 - t), t * t];
            let q = [
                u * start[0] + v * p[0] + w * end[0],
                u * start[1] + v * p[1] + w * end[1],
            ];
            if dot(sub(q, p), near) <= long {
                out.push(q);
            }
            k += 1.0;
        }
        Some(thinned(&out, 0.04))
    }

    /// `line` with its bends curved.
    pub(crate) fn curved(&self, line: &Line) -> Line {
        let mut out = Line::new();
        for (i, &p) in line.iter().enumerate() {
            let before = i.checked_sub(1).map(|i| line[i]);
            let after = line.get(i + 1).copied();
            let back = before.and_then(|to| self.side(p, to));
            let on = after.and_then(|to| self.side(p, to));
            if back.is_none() && on.is_none() {
                out.push(p);
                continue;
            }
            if let Some(mut back) = back {
                back.reverse();
                out.extend(back);
            }
            out.extend(on.into_iter().flatten());
        }
        out.dedup_by(|a, b| length(sub(*a, *b)) < 1e-6);
        out
    }
}

/// Every street and lane, on the ground or not, with its bends curved.
pub(crate) fn curved(ways: &crate::Ways) -> crate::Ways {
    let mut ways = ways.clone();
    let streets = ways.streets.iter().chain(&ways.lanes).chain(&ways.tunnels);
    let decks = ways.decks.iter().map(|deck| &deck.street);
    let bends = Bends::new(streets.chain(decks).map(|street| &street.line));
    let streets = ways.streets.iter_mut().chain(&mut ways.lanes);
    let decks = ways.decks.iter_mut().map(|deck| &mut deck.street);
    for street in streets.chain(&mut ways.tunnels).chain(decks) {
        street.line = bends.curved(&street.line);
    }
    ways
}
