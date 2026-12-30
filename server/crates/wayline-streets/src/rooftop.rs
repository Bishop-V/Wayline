//! The stairs and short walks of a building, such as those of a parkade: mapped as bridges, but no
//! way over anything, and a tangle if they are drawn over its roof.

use crate::{
    Line, Point, Styled, Ways,
    plane::{Cutter, length, nearest, sub, union},
};

/// Ends this near a path join it.
const TOUCH: f64 = 0.6;

fn touches(at: Point, line: &Line) -> bool {
    line.windows(2)
        .any(|s| length(sub(nearest(at, s[0], s[1]).0, at)) < TOUCH)
}

/// The paths that touch, as groups of their places in the list.
fn groups(paths: &[&Line]) -> Vec<Vec<usize>> {
    let mut left: Vec<usize> = (0..paths.len()).collect();
    let mut out = Vec::new();
    while let Some(first) = left.pop() {
        let mut group = vec![first];
        let mut next = 0;
        while let Some(&one) = group.get(next) {
            next += 1;
            let joined = |other: &usize| {
                let ends = |a: &Line, b: &Line| a.iter().any(|p| touches(*p, b));
                ends(paths[one], paths[*other]) || ends(paths[*other], paths[one])
            };
            let (met, rest): (Vec<usize>, Vec<usize>) = left.into_iter().partition(joined);
            left = rest;
            group.extend(met);
        }
        out.push(group);
    }
    out
}

/// The building that holds all of these places.
fn holding<'a>(
    buildings: &[Cutter],
    places: impl Iterator<Item = &'a Point> + Clone,
) -> Option<usize> {
    buildings
        .iter()
        .position(|walls| places.clone().all(|p| walls.holds(*p)))
}

/// Whether a path of a group goes nowhere: it ends in the air, and it starts and ends in one
/// building.
fn stub(at: usize, group: &[usize], paths: &[&Line], buildings: &[Cutter]) -> bool {
    let line = paths[at];
    let (Some(first), Some(last)) = (line.first(), line.last()) else {
        return false;
    };
    let free = |end: &Point| {
        !group
            .iter()
            .any(|other| *other != at && touches(*end, paths[*other]))
    };
    (free(first) || free(last)) && holding(buildings, [first, last].into_iter()).is_some()
}

/// The paths on bridges that lead somewhere.
pub(crate) fn leading(ways: &Ways) -> Vec<Styled<Line>> {
    if ways.walkways.is_empty() || ways.buildings.is_empty() {
        return ways.walkways.clone();
    }
    let rings = ways.buildings.iter().map(|ring| vec![ring.clone()]);
    let buildings: Vec<Cutter> = union(&rings.collect())
        .into_iter()
        .map(|shape| Cutter::new(&[shape]))
        .collect();
    let paths: Vec<&Line> = ways.walkways.iter().map(|path| &path.of).collect();
    let mut kept = vec![true; paths.len()];
    for mut group in groups(&paths) {
        // All of it in one building, round and round or not.
        if holding(&buildings, group.iter().flat_map(|at| paths[*at])).is_some() {
            group.iter().for_each(|at| kept[*at] = false);
            continue;
        }
        while let Some(found) = group
            .iter()
            .position(|at| stub(*at, &group, &paths, &buildings))
        {
            kept[group.remove(found)] = false;
        }
    }
    let kept = ways.walkways.iter().zip(kept);
    kept.filter(|(_, kept)| *kept)
        .map(|(path, _)| path.clone())
        .collect()
}
