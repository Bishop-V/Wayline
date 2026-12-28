//! The roadbed: every street on the ground, joined, with round corners.

use crate::{
    Street, Ways,
    plane::{
        Line, Near, Shape, area, difference, gaps, grow, line_length, ring_area, smooth, start,
        stroke, union,
    },
};

/// The curb's radius at a corner.
const CORNER: f64 = 5.0;
/// Rounding fills a corner of at most this many square metres; more is a median or a yard.
const LARGEST_CORNER: f64 = 22.0;
/// Ground narrower than twice this between two roads is road.
pub(crate) const SLIVER: f64 = 1.0;
/// The radii a median's end is rounded with, the widest that leaves most of the median there.
const MEDIAN_ENDS: [f64; 2] = [2.5, 1.5];
/// Land inside the roadbed smaller than this may be a median.
const MEDIAN: f64 = 1500.0;
/// Land inside the roadbed smaller than this is a traffic island, with no sidewalk of its own.
const ISLAND: f64 = 80.0;
/// How much of a bridge or tunnel counts as road where it leaves the ground, so the corners and
/// curbs there are the ones of a street that goes on.
const OPENING: f64 = 10.0;
/// A line ends on another when it ends this close to it.
const MEETS: f64 = 0.8;

pub(crate) struct Roadbed {
    /// What is drawn.
    pub(crate) road: Vec<Shape>,
    /// The same without its traffic islands, and with the starts of tunnels.
    pub(crate) solid: Vec<Shape>,
    /// The middles of the bridges and tunnels where they leave the ground, a little way on from
    /// it, and half their widths. No curb there has a sidewalk.
    pub(crate) openings: Vec<(Line, f64)>,
}

fn drawn<'a>(streets: impl Iterator<Item = &'a Street>) -> Vec<Shape> {
    streets
        .filter(|street| street.line.len() >= 2)
        .flat_map(|street| stroke(&street.line, street.width))
        .collect()
}

/// The first metres of every line that leaves the ground, starting where it does.
fn starts<'a>(ground: &Near, over: impl Iterator<Item = &'a Street>) -> Vec<Street> {
    let mut out = Vec::new();
    for street in over {
        if line_length(&street.line) < 1.0 {
            continue;
        }
        let back: Line = street.line.iter().rev().copied().collect();
        for line in [&street.line, &back] {
            if ground.nearest(line[0], MEETS).is_some() {
                out.push(Street {
                    line: start(line, OPENING),
                    width: street.width,
                });
            }
        }
    }
    out
}

/// Takes the traffic islands out of the shapes' holes.
fn islands(whole: &mut [Shape]) -> Vec<Shape> {
    let mut found = Vec::new();
    for shape in whole {
        let mut at = 0;
        shape.retain(|ring| {
            at += 1;
            let island = at > 1 && ring_area(ring).abs() < ISLAND;
            if island {
                found.push(vec![ring.iter().rev().copied().collect()]);
            }
            !island
        });
    }
    found
}

/// What rounding the ends of the medians takes off them.
fn median_ends(whole: &[Shape]) -> Vec<Shape> {
    let holes = whole.iter().flat_map(|shape| shape.iter().skip(1));
    holes
        .filter(|ring| ring_area(ring).abs() < MEDIAN)
        .flat_map(|ring| {
            let land = vec![vec![ring.iter().rev().copied().collect::<Line>()]];
            let size: f64 = land.iter().map(area).sum();
            let rounded = MEDIAN_ENDS
                .iter()
                .map(|radius| grow(&grow(&land, -radius), *radius))
                .find(|rounded| rounded.iter().map(area).sum::<f64>() > size * 0.85);
            rounded.map_or_else(Vec::new, |rounded| difference(&land, &rounded))
        })
        .filter(|shape| area(shape) > 0.02)
        .collect()
}

/// Rounds every inner corner. Growing and shrinking back would also fill the median of a divided
/// road, so only the small pieces that adds are kept.
fn rounded(mut whole: Vec<Shape>) -> Vec<Shape> {
    let slivers = gaps(&whole, SLIVER);
    whole.extend(grow(&slivers, 0.03));
    let mut whole = union(&whole);
    // Thinned, or every later step pays for the points that the curves and rounding left.
    smooth(&mut whole, 0.04);
    let ends = median_ends(&whole);
    whole.extend(grow(&ends, 0.03));
    let whole = union(&whole);
    let all = grow(&grow(&whole, CORNER), -CORNER);
    let corners: Vec<Shape> = difference(&all, &whole)
        .into_iter()
        .filter(|shape| (0.02..LARGEST_CORNER).contains(&area(shape)))
        .collect();
    let mut whole = whole;
    whole.extend(grow(&corners, 0.03));
    let mut whole = union(&whole);
    smooth(&mut whole, 0.06);
    whole
}

pub(crate) fn roadbed(ways: &Ways) -> Roadbed {
    let mut ground = Near::default();
    for street in &ways.streets {
        ground.add_line(&street.line, 0);
    }
    let bridges = starts(&ground, ways.decks.iter().map(|deck| &deck.street));
    let tunnels = starts(&ground, ways.tunnels.iter());

    let streets = drawn(ways.streets.iter());
    let mut whole = streets.clone();
    whole.extend(drawn(bridges.iter().chain(&tunnels)));
    let mut whole = union(&whole);
    let islands = islands(&mut whole);
    let solid = rounded(whole);
    // An island loses the slivers and points that the drawn widths leave on it.
    let islands = grow(&grow(&islands, -0.9), 0.9);
    // A bridge covers its own start, but a tunnel is under the ground that begins there.
    let under = difference(&union(&drawn(tunnels.iter())), &union(&streets));
    let road = difference(&difference(&solid, &islands), &under);

    let openings = bridges
        .iter()
        .chain(&tunnels)
        .map(|street| {
            let mut line = street.line.clone();
            line.reverse();
            let long = line_length(&line);
            (start(&line, long - 0.5), street.width / 2.0)
        })
        .collect();
    Roadbed {
        road,
        solid,
        openings,
    }
}
