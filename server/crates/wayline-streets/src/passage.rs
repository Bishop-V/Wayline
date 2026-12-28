//! Ways through buildings.
//!
//! The map marks a passage through a building as a tunnel. Left out as one, the lane stops dead on
//! both sides of the building. So a short tunnel that runs inside a building, with a way on the
//! ground at both mouths, is drawn on the ground up to the walls, and faintly over the building.

use crate::{
    Line, Point, Shape, Street, Ways,
    deck::{apart, share},
    plane::{
        Cutter, along, boxed, difference, intersection, length, line_length, start, stroke, sub,
        union, unit,
    },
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
    /// Square ends of the map's lanes and tunnels that stick out of a mouth's bend.
    pub(crate) spare: Vec<Shape>,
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

/// The way on the ground that ends at a mouth, from there on.
fn way_on(end: Point, ways: &Ways) -> Option<(Line, f64)> {
    ways.streets
        .iter()
        .chain(&ways.lanes)
        .filter(|on| on.line.len() >= 2)
        .find_map(|on| {
            let [first, last] = ends(&on.line);
            if length(sub(first, end)) < MEETS {
                Some((on.line.clone(), on.width))
            } else if length(sub(last, end)) < MEETS {
                Some((on.line.iter().rev().copied().collect(), on.width))
            } else {
                None
            }
        })
}

/// The square end that the map draws past where a line ends, `way` being where it heads.
fn square_end(end: Point, way: Point, width: f64) -> Shape {
    let half = width / 2.0 + 0.2;
    boxed(end, way, [0.0, half], [-half, half])
}

/// One mouth: the passage bending into the way that goes on from it, and the square ends that the
/// map draws on that way and on its tunnel, which would stick out of the bend.
fn bend(end: Point, before: Point, width: f64, ways: &Ways) -> Option<(Vec<Shape>, [Shape; 2])> {
    let back = unit(sub(before, end))?;
    let from = along(end, back, length(sub(before, end)).min(ON));
    let (on, on_width) = way_on(end, ways)?;
    let mut line = vec![from];
    line.extend(start(&on, ON));
    let out = unit(sub(end, on[1]))?;
    let ends = [
        square_end(end, out, on_width),
        square_end(end, unit(sub(end, before))?, width),
    ];
    Some((stroke(&line, width), ends))
}

/// What a passage covers of the ground, its lines bent into the ways at its mouths, and the square
/// ends of those ways.
fn floor(group: &[&Street], mouths: &[(Point, Point)], ways: &Ways) -> (Vec<Shape>, Vec<Shape>) {
    let mut ground: Vec<Shape> = group
        .iter()
        .flat_map(|s| stroke(&s.line, s.width))
        .collect();
    let mut caps = Vec::new();
    for (end, before) in mouths {
        if let Some((joined, ends)) = bend(*end, *before, group[0].width, ways) {
            ground.extend(joined);
            caps.extend(ends);
        }
    }
    (ground, caps)
}

/// The parts of the square ends that nothing else covers, to paint as land.
fn spare(caps: Vec<Shape>, ground: &Vec<Shape>, walls: &Vec<Shape>, ways: &Ways) -> Vec<Shape> {
    if caps.is_empty() {
        return caps;
    }
    let drawn = ways.streets.iter().chain(&ways.lanes);
    let others = drawn
        .filter(|on| on.line.len() >= 2)
        .flat_map(|on| stroke(&on.line, on.width))
        .collect();
    let left = difference(&union(&caps), ground);
    difference(&difference(&left, walls), &union(&others))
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
    let (mut drawn, mut caps) = (Vec::new(), Vec::new());
    for group in joined(tunnels) {
        let mouths = mouths(&group, ways);
        if short_and_inside(&group, &inside) && through(&mouths) {
            let (ground, ends) = floor(&group, &mouths, ways);
            drawn.extend(ground);
            caps.extend(ends);
        }
    }
    let ground = union(&drawn);
    Passages {
        covered: intersection(&ground, &walls),
        spare: spare(caps, &ground, &walls, ways),
        ground,
    }
}
