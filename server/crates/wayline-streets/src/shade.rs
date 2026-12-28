//! Where a bridge throws its shadow.

use crate::{
    Edge, Line,
    plane::{Measured, cross, dot, sub},
};

/// A shadow is about this wide, in metres.
const WIDE: f64 = 2.4;
/// Turning more than this over that way, in radians, folds it over itself.
const FOLDS: f64 = 0.6;
/// How finely an edge is gone along.
const STEP: f64 = 0.4;

/// The parts of an edge that throw a shadow: not those round the inside of a tight bend, such as
/// the tip of the gap between two bridges. A blurred line would fold over itself there, and leave
/// specks. The bridge is on the edge's left, so such a bend turns right.
pub(crate) fn shaded(edge: &Edge) -> Vec<Edge> {
    let along = Measured::new(&edge.line);
    let total = along.total();
    let tight = |at: f64| {
        let here = along.point(at);
        let before = sub(here, along.point(at - WIDE / 2.0));
        let after = sub(along.point(at + WIDE / 2.0), here);
        cross(before, after).atan2(dot(before, after)) < -FOLDS
    };
    let mut out: Vec<Edge> = Vec::new();
    let mut from = Some(0.0);
    let mut add = |from: f64, to: f64| {
        let line: Line = along.between(from, to);
        if line.len() >= 2 {
            let fades = [
                if from > 0.0 { 0.0 } else { edge.fades[0] },
                if to < total { 0.0 } else { edge.fades[1] },
            ];
            out.push(Edge { line, fades });
        }
    };
    let mut at = 0.0;
    while at < total {
        match (tight(at), from) {
            (true, Some(start)) => {
                add(start, at);
                from = None;
            }
            (false, None) => from = Some(at),
            _ => {}
        }
        at += STEP;
    }
    if let Some(start) = from {
        add(start, total);
    }
    out
}
