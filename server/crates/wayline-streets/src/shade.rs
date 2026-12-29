//! Where a bridge throws its shadow.

use crate::{
    Edge,
    plane::{Measured, cross, dot, sub},
};

/// A shadow is about this wide, in metres.
const WIDE: f64 = 2.4;
/// Turning more than this over that way, in radians, folds it over itself.
const FOLDS: f64 = 0.9;
/// How finely an edge is gone along.
const STEP: f64 = 0.4;

/// Whether an edge turns right too tightly here for a shadow.
fn folds(along: &Measured, at: f64) -> bool {
    let here = along.point(at);
    let before = sub(here, along.point(at - WIDE / 2.0));
    let after = sub(along.point(at + WIDE / 2.0), here);
    cross(before, after).atan2(dot(before, after)) < -FOLDS
}

/// From where to where an edge has no such bend.
fn flat_parts(along: &Measured) -> Vec<[f64; 2]> {
    let total = along.total();
    let mut parts = Vec::new();
    let mut from = Some(0.0);
    let mut at = 0.0;
    while at < total {
        match (folds(along, at), from) {
            (true, Some(start)) => {
                parts.push([start, at]);
                from = None;
            }
            (false, None) => from = Some(at),
            _ => {}
        }
        at += STEP;
    }
    parts.extend(from.map(|start| [start, total]));
    parts
}

/// The parts of an edge that throw a shadow: not those round the inside of a tight bend, such as
/// the tip of the gap between two bridges. A blurred line would fold over itself there, and leave
/// specks. The bridge is on the edge's left, so such a bend turns right.
pub(crate) fn shaded(edge: &Edge) -> Vec<Edge> {
    let along = Measured::new(&edge.line);
    let total = along.total();
    flat_parts(&along)
        .into_iter()
        .map(|[from, to]| Edge {
            line: along.between(from, to),
            fades: [
                if from > 0.0 { 0.0 } else { edge.fades[0] },
                if to < total { 0.0 } else { edge.fades[1] },
            ],
        })
        .filter(|part| part.line.len() >= 2)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{Edge, shaded};

    fn parts(end: [f64; 2]) -> usize {
        let line = vec![[-10.0, 0.0], [0.0, 0.0], end];
        let fades = [0.0, 0.0];
        shaded(&Edge { line, fades }).len()
    }

    #[test]
    fn a_shadow_runs_on_round_a_gentle_bend_and_stops_at_a_fold() {
        // Turning right by 45 degrees, then by 135.
        assert_eq!(parts([7.0, -7.0]), 1);
        assert_eq!(parts([-7.0, -7.0]), 2);
    }
}
