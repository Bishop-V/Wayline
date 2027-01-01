//! Footpaths, bike paths and trails on bridges.

use crate::{
    Deck, Line, Shape, Ways,
    deck::{apart, foot, share},
    plane::{Cutter, along, boxed, sub, unit},
};

/// How wide a footpath on a bridge is taken to be.
pub(crate) const WALKWAY: f64 = 2.5;

/// Two bridges are one this far around the place where a path goes from one to the other.
const NEARBY: f64 = 5.0;

/// A path on a bridge, or a part of one.
#[derive(Debug, Clone, Default)]
pub struct Walkway {
    /// Along the middle.
    pub line: Line,
    /// Its kind on the map.
    pub kind: Option<String>,
    /// Whether it is on a low bridge, under the others.
    pub low: bool,
    /// Whether it is out of sight, with another bridge over it.
    pub covered: bool,
    /// Whether it is on a footbridge that the map gives no outline, so it has railings of its own.
    pub railed: bool,
    /// Whether that footbridge passes over a road, rails or water, and so has a shadow.
    pub over: bool,
    /// Where along it that shadow is: the stretch over what it passes.
    pub shade: Line,
    /// Whether it ends square: a footbridge with no other path on it beside an end.
    pub flat: bool,
    /// How a bike path looks, as a path on the ground says in its `paint`.
    pub paint: Option<String>,
}
impl Walkway {
    /// Whether it is for bikes.
    pub(crate) fn is_cycleway(&self) -> bool {
        self.kind.as_deref() == Some("cycleway")
    }
}

/// Where paths on bridges go from the high bridges down to the low ones, and the paths, in parts
/// where some of one is low.
pub(crate) fn paths(ways: &Ways, low: &[Shape], high: &[Shape]) -> (Vec<Shape>, Vec<Walkway>) {
    let (below, above) = (Cutter::new(low), Cutter::new(high));
    let (mut joins, mut out) = (Vec::new(), Vec::new());
    for path in ways.walkways.iter().filter(|path| path.of.len() >= 2) {
        let mut show = |line: Line, [low, covered]: [bool; 2]| {
            out.push(Walkway {
                line,
                kind: path.style.clone(),
                low,
                covered,
                railed: false,
                over: false,
                shade: Line::new(),
                flat: false,
                paint: None,
            });
        };
        if below.clip(&path.of, true).is_empty() {
            show(path.of.clone(), [false; 2]);
            continue;
        }
        for part in above.clip(&path.of, false) {
            let on_low = share(&part, &below) > 0.5;
            show(part, [on_low, false]);
        }
        for part in above.clip(&path.of, true) {
            let back: Line = part.iter().rev().copied().collect();
            // Whether the path comes from a low bridge at each end of the part.
            let ends = [&part, &back].map(|part| {
                let way = unit(sub(part[1], part[0]))?;
                let before = along(part[0], way, -1.5);
                let goes_on = apart(before, &path.of) < 0.5;
                (goes_on && below.holds(before)).then_some((part[0], way))
            });
            let under = ends.iter().all(Option::is_some);
            if !under {
                for (at, way) in ends.into_iter().flatten() {
                    joins.push(boxed(at, way, [-NEARBY, NEARBY], [-NEARBY, NEARBY]));
                }
            }
            show(part, [under; 2]);
        }
    }
    (joins, out)
}

/// Where paths on bridges come down: at the ends that no other line on a bridge goes on from.
pub(crate) fn walkways_down(ways: &Ways, decks: &[Deck]) -> Vec<Shape> {
    let lines = || {
        let paths = ways.walkways.iter().map(|path| &path.of);
        decks.iter().map(|deck| &deck.street.line).chain(paths)
    };
    let mut out = Vec::new();
    for line in ways.walkways.iter().map(|path| &path.of) {
        if line.len() < 2 {
            continue;
        }
        let back: Line = line.iter().rev().copied().collect();
        for one in [line, &back] {
            // One line can come twice, whole or in part, from two tiles.
            let goes_on = lines().any(|other| {
                apart(one[0], other) < WALKWAY && other.iter().any(|p| apart(*p, line) > WALKWAY)
            });
            if !goes_on {
                out.extend(foot(one, WALKWAY * 2.0));
            }
        }
    }
    out
}
