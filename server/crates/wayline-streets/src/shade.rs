//! Where a bridge throws its shadow.

use crate::{
    Edge,
    plane::{Measured, Point, cross, dot, length, sub, thinned},
};

/// A shadow is about this wide, in metres.
const WIDE: f64 = 2.4;
/// Turning more than this over that way, in radians, folds it over itself.
const FOLDS: f64 = 0.9;
/// A corner turning less than this, with straight sides, is mitred by the map and folds nothing.
const MITRED: f64 = 2.0;
/// A shadow strays this far from its edge to run straight: small hooks and tight curves would fold
/// it over itself, where a single corner does not.
const LOOSE: f64 = 0.5;
/// How finely an edge is gone along.
const STEP: f64 = 0.4;

/// Whether an edge turns right too tightly here for a shadow.
fn folds(along: &Measured, at: f64) -> bool {
    let here = along.point(at);
    let before = sub(here, along.point(at - WIDE / 2.0));
    let after = sub(along.point(at + WIDE / 2.0), here);
    cross(before, after).atan2(dot(before, after)) < -FOLDS
}

/// How far along an edge its clean corners are: single turns with long straight sides.
fn corners(line: &[Point]) -> Vec<f64> {
    let mut gone = 0.0;
    let mut out = Vec::new();
    for s in line.windows(3) {
        let [before, after] = [sub(s[1], s[0]), sub(s[2], s[1])];
        gone += length(before);
        let turn = cross(before, after).atan2(dot(before, after)).abs();
        if turn < MITRED && length(before).min(length(after)) >= WIDE {
            out.push(gone);
        }
    }
    out
}

/// From where to where an edge has no such bend.
fn flat_parts(along: &Measured, corners: &[f64]) -> Vec<[f64; 2]> {
    let total = along.total();
    let mut parts = Vec::new();
    let mut from = Some(0.0);
    let mut at = 0.0;
    while at < total {
        let mitred = corners.iter().any(|corner| (at - corner).abs() < WIDE);
        match (!mitred && folds(along, at), from) {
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
    let line = thinned(&edge.line, LOOSE);
    let along = Measured::new(&line);
    let total = along.total();
    flat_parts(&along, &corners(&line))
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
        // Turning right by 45 degrees, by 90 at a clean corner, then by 135.
        assert_eq!(parts([7.0, -7.0]), 1);
        assert_eq!(parts([0.0, -7.0]), 1);
        assert_eq!(parts([-7.0, -7.0]), 2);
    }
}
