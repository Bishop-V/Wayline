//! Ways through buildings.
//!
//! The map marks a passage through a building as a tunnel. Left out as one, the lane stops dead on
//! both sides of the building. So a short tunnel that runs inside a building, with a way on the
//! ground at both mouths, is drawn on the ground up to the walls, and faintly over the building.

use crate::{
    Line, Point, Shape, Street, Ways,
    deck::{apart, share},
    plane::{Cutter, along, intersection, length, line_length, stroke, sub, union, unit},
};

/// No passage is longer than this from one end to the other: longer is a tunnel.
const LONGEST: f64 = 60.0;
/// This share of it has to be inside a building.
const INSIDE: f64 = 0.6;
/// Lines meet when they are this close.
const MEETS: f64 = 0.8;
/// Its two mouths are at least this far apart.
const MOUTHS: f64 = 4.0;
/// How far the ground runs on past a mouth, so no corner of the lane's end shows at the wall.
const ON: f64 = 2.0;

/// The passages: what they cover of the ground, and what of that is inside a building.
#[derive(Debug, Default)]
pub(crate) struct Passages {
    pub(crate) ground: Vec<Shape>,
    pub(crate) covered: Vec<Shape>,
}

fn ends(line: &Line) -> [Point; 2] {
    [line[0], line[line.len() - 1]]
}

/// The tunnels in groups that are joined to each other.
fn joined(mut left: Vec<&Street>) -> Vec<Vec<&Street>> {
    let meets = |a: &Line, b: &Line| {
        ends(a).iter().any(|p| apart(*p, b) < MEETS) || ends(b).iter().any(|p| apart(*p, a) < MEETS)
    };
    let mut out = Vec::new();
    while let Some(first) = left.pop() {
        let mut group = vec![first];
        let mut at = 0;
        while at < group.len() {
            let one = &group[at].line;
            let (more, rest): (Vec<_>, Vec<_>) =
                left.into_iter().partition(|other| meets(one, &other.line));
            group.extend(more);
            left = rest;
            at += 1;
        }
        out.push(group);
    }
    out
}

/// The ends of a group's lines that a way on the ground goes on from.
fn mouths(group: &[&Street], ways: &Ways) -> Vec<(Point, Point)> {
    let ground = || ways.streets.iter().chain(&ways.lanes);
    group
        .iter()
        .flat_map(|street| {
            let line = &street.line;
            let n = line.len();
            [(line[0], line[1]), (line[n - 1], line[n - 2])]
        })
        .filter(|(end, _)| ground().any(|on| on.line.len() >= 2 && apart(*end, &on.line) < MEETS))
        .collect()
}

/// Whether no two points of a group are far apart, and most of it is inside a building.
fn short_and_inside(group: &[&Street], inside: &Cutter) -> bool {
    let points: Vec<Point> = group.iter().flat_map(|s| s.line.iter().copied()).collect();
    let long = points
        .iter()
        .flat_map(|a| points.iter().map(|b| length(sub(*a, *b))))
        .fold(0.0, f64::max);
    let total: f64 = group.iter().map(|s| line_length(&s.line)).sum();
    let within: f64 = group
        .iter()
        .map(|s| share(&s.line, inside) * line_length(&s.line))
        .sum();
    long <= LONGEST && within >= total * INSIDE
}

/// Whether there is a way in at one place and out at another.
fn through(mouths: &[(Point, Point)]) -> bool {
    mouths
        .iter()
        .any(|(a, _)| mouths.iter().any(|(b, _)| length(sub(*a, *b)) > MOUTHS))
}

/// What a passage covers of the ground: its lines, and a little on past each mouth.
fn floor(group: &[&Street], mouths: &[(Point, Point)]) -> Vec<Shape> {
    let lines = group.iter().flat_map(|s| stroke(&s.line, s.width));
    let past = mouths.iter().filter_map(|(end, before)| {
        let way = unit(sub(*end, *before))?;
        Some(stroke(&vec![*end, along(*end, way, ON)], group[0].width))
    });
    lines.chain(past.flatten()).collect()
}

pub(crate) fn passages(ways: &Ways) -> Passages {
    let tunnels: Vec<&Street> = ways
        .tunnels
        .iter()
        .chain(&ways.tunnel_lanes)
        .filter(|street| street.line.len() >= 2)
        .collect();
    if tunnels.is_empty() || ways.buildings.is_empty() {
        return Passages::default();
    }
    let rings = ways.buildings.iter().map(|ring| vec![ring.clone()]);
    let walls = union(&rings.collect());
    let inside = Cutter::new(&walls);
    let mut drawn = Vec::new();
    for group in joined(tunnels) {
        let mouths = mouths(&group, ways);
        if short_and_inside(&group, &inside) && through(&mouths) {
            drawn.extend(floor(&group, &mouths));
        }
    }
    let ground = union(&drawn);
    Passages {
        covered: intersection(&ground, &walls),
        ground,
    }
}
