//! Squares by what they are paved with, out to the sidewalks beside them.

use crate::{
    Path, Shape, Styled,
    plane::{Cutter, area, difference, grow, intersection, ring_area, stroke, union},
    walkway::WALKWAY,
};

/// Sidewalks are drawn along the curb, a little off where they were mapped. A strip between one
/// and a square is paved too, up to twice this wide.
const REACH: f64 = 1.6;
/// What is left open between them is paved as well when it is no larger, in square metres.
const LEFT: f64 = 30.0;

/// How far round a square to look for what closes such a gap in.
const ROUND: f64 = 9.0;

/// `square` with the strips between it and what is `beside` it, and without what that covers.
fn filled(square: &Vec<Shape>, beside: &Vec<Shape>) -> Vec<Shape> {
    let near = intersection(beside, &grow(square, ROUND));
    let both = union(&square.iter().chain(&near).cloned().collect());
    // Grown and shrunk again, shapes keep their size but close what is narrow between them.
    let closed = grow(&grow(&both, REACH), -REACH);
    // What that leaves open in the middle, as shapes of its own.
    let gaps = closed
        .iter()
        .flat_map(|shape| &shape[1..])
        .filter(|ring| ring_area(ring).abs() < LEFT)
        .map(|ring| vec![ring.iter().rev().copied().collect()])
        .collect();
    let paved = [
        intersection(&closed, &grow(square, REACH * 2.0)),
        // A little over their edges, so that no seam shows.
        grow(&gaps, 0.05),
        square.clone(),
    ];
    let own = Cutter::new(&grow(square, 0.1));
    difference(&union(&paved.concat()), beside)
        .into_iter()
        // Not the corners that closing rounds off elsewhere along the sidewalk.
        .filter(|shape| area(shape) > 1.0 && shape.iter().flatten().any(|p| own.holds(*p)))
        .collect()
}

/// The squares, less the `streets` and `sidewalks`, which keep their place, as do `paths` outside them.
pub(crate) fn squares(
    mapped: &[Styled<Shape>],
    streets: &[Shape],
    sidewalks: &[Shape],
    paths: &[Path],
) -> Vec<Styled<Vec<Shape>>> {
    if mapped.is_empty() {
        return Vec::new();
    }
    let mut taken = union(&streets.iter().chain(sidewalks).cloned().collect());
    let paths = paths.iter().flat_map(|path| stroke(&path.line, WALKWAY));
    let paths = union(&paths.collect());
    let mut out = Vec::new();
    for square in mapped {
        let own = union(&vec![square.of.clone()]);
        let beside = difference(&paths, &own).into_iter().chain(taken.clone());
        let of = filled(&own, &union(&beside.collect()));
        taken = union(&taken.into_iter().chain(of.clone()).collect());
        out.push(Styled {
            of,
            style: square.style.clone(),
        });
    }
    out
}
