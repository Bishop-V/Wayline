//! The roadbed: every street on the ground, joined, with round corners.

use std::collections::HashMap;

use crate::{
    Street, Ways,
    plane::{
        Line, Near, Point, Shape, along, area, difference, dot, gaps, grow, intersection, length,
        line_length, ring_area, smooth, start, stroke, sub, union, unit,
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

/// The ends of streets that no other line goes on from: where, which way out, and how wide.
fn dead_ends(streets: &[Street]) -> Vec<(Point, Point, f64)> {
    let mut near = Near::default();
    for (at, street) in streets.iter().enumerate() {
        near.add_line(&street.line, at);
    }
    let mut out = Vec::new();
    for (at, street) in streets.iter().enumerate() {
        let [first, second, ..] = street.line[..] else {
            continue;
        };
        let n = street.line.len();
        for (last, before) in [(first, second), (street.line[n - 1], street.line[n - 2])] {
            let Some(back) = unit(sub(before, last)) else {
                continue;
            };
            // A copy of the street from a neighbouring tile heads the same way back.
            let goes_on = near.around(last, MEETS).any(|(a, b, of)| {
                let far = if length(sub(*a, last)) > length(sub(*b, last)) {
                    a
                } else {
                    b
                };
                *of != at
                    && crate::plane::nearest(last, *a, *b).1 < MEETS
                    && unit(sub(*far, last)).is_some_and(|way| dot(way, back) < 0.99)
            });
            if !goes_on {
                out.push((last, [-back[0], -back[1]], street.width));
            }
        }
    }
    out
}

/// Where a street ends and a lane leaves its end sideways, the street reaches to the lane's far
/// side, so the two turn one square corner and not a step.
fn elbows(streets: &[Street], lanes: &[Street]) -> Vec<Street> {
    let ends = dead_ends(streets);
    let mut out = Vec::new();
    for lane in crate::joined_lanes(lanes) {
        let [first, second, ..] = lane.line[..] else {
            continue;
        };
        let n = lane.line.len();
        for (end, next) in [(first, second), (lane.line[n - 1], lane.line[n - 2])] {
            let Some(off) = unit(sub(next, end)) else {
                continue;
            };
            let meets = ends.iter().filter(|(last, out_of, _)| {
                length(sub(*last, end)) <= MEETS && dot(*out_of, off).abs() < 0.5
            });
            out.extend(meets.map(|&(last, out_of, width)| Street {
                line: vec![last, along(last, out_of, lane.width / 2.0)],
                width,
            }));
        }
    }
    out
}

/// How far past a street's drawn edge parking mapped beside it may start and still join it.
const BESIDE: f64 = 4.0;

/// The parking mapped beside a street, each bay filled to the street's middle, so that no strip of
/// ground is left between them and the sidewalk goes round the outside.
fn bays(streets: &[Street], outlines: &[Line]) -> Vec<Shape> {
    let mut near = Near::default();
    for (at, street) in streets.iter().enumerate() {
        near.add_line(&street.line, at);
    }
    let widest = streets
        .iter()
        .map(|street| street.width)
        .fold(0.0, f64::max);
    let ring = |mut ring: Line| {
        if ring_area(&ring) < 0.0 {
            ring.reverse();
        }
        vec![ring]
    };
    let mut out = Vec::new();
    for outline in outlines {
        // A long edge is joined piece by piece, as a street may be cut into several along it.
        let pieces = outline.windows(2).flat_map(|edge| {
            let along_it = sub(edge[1], edge[0]);
            let count = (crate::plane::length(along_it) / 2.0).ceil().max(1.0);
            (0..count as usize).map(move |k| {
                let at = |k: usize| along(edge[0], along_it, k as f64 / count);
                [at(k), at(k + 1)]
            })
        });
        let joins: Vec<Shape> = pieces
            .filter_map(|edge| {
                let mid = along(edge[0], sub(edge[1], edge[0]), 0.5);
                let (p, q) = near
                    .around(mid, widest / 2.0 + BESIDE)
                    .filter(|(a, b, at)| {
                        crate::plane::nearest(mid, *a, *b).1 < streets[*at].width / 2.0 + BESIDE
                    })
                    .map(|(a, b, _)| (*a, *b))
                    .min_by(|x, y| {
                        let far = |s: &(Point, Point)| crate::plane::nearest(mid, s.0, s.1).1;
                        far(x).total_cmp(&far(y))
                    })?;
                let onto = |point: Point| crate::plane::nearest(point, p, q).0;
                Some(ring(vec![edge[0], edge[1], onto(edge[1]), onto(edge[0])]))
            })
            .filter(|join| area(join) > 0.1)
            .collect();
        // Parking away from any street is a lot of its own.
        if !joins.is_empty() {
            out.push(ring(outline[..outline.len().saturating_sub(1)].to_vec()));
            out.extend(joins);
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

/// Where a street only goes on as a narrower one, it narrows over this many times the
/// difference.
const EASE: f64 = 3.0;

/// The pieces that ease one width into the next, where a line goes on as a narrower one.
pub(crate) fn tapers<'a>(streets: impl Iterator<Item = &'a Street>) -> Vec<Shape> {
    /// A way the lines leave a point: which way, how far, and how wide.
    type Arm = (Point, f64, f64);
    #[allow(clippy::cast_possible_truncation, reason = "metres within a few tiles")]
    let key = |p: Point| ((p[0] * 20.0).round() as i32, (p[1] * 20.0).round() as i32);
    let mut points: HashMap<(i32, i32), (Point, Vec<Arm>)> = HashMap::new();
    for street in streets {
        for s in street.line.windows(2) {
            for (from, to) in [(s[0], s[1]), (s[1], s[0])] {
                let step = sub(to, from);
                let Some(way) = unit(step) else { continue };
                let arms = &mut points.entry(key(from)).or_insert((from, Vec::new())).1;
                match arms.iter_mut().find(|arm| dot(arm.0, way) > 0.999) {
                    Some(arm) => {
                        arm.1 = arm.1.max(length(step));
                        arm.2 = arm.2.max(street.width);
                    }
                    None => arms.push((way, length(step), street.width)),
                }
            }
        }
    }
    points
        .into_values()
        .filter_map(|(p, arms)| {
            let [a, b] = arms[..] else { return None };
            let (narrow, wide) = if a.2 < b.2 { (a, b) } else { (b, a) };
            let more = wide.2 - narrow.2;
            if more < 0.5 || dot(a.0, b.0) > -0.85 {
                return None;
            }
            let (way, long) = (narrow.0, (more * EASE).min(narrow.1.max(4.0)));
            let left = [-way[1], way[0]];
            let on = along(p, way, long);
            Some(vec![vec![
                along(p, left, -wide.2 / 2.0),
                along(on, left, -narrow.2 / 2.0),
                along(on, left, narrow.2 / 2.0),
                along(p, left, wide.2 / 2.0),
            ]])
        })
        .collect()
}

/// The ground that rounding the inner corners to `radius` adds, a corner at a time. More than
/// `most` square metres is not a corner.
pub(crate) fn corners(whole: &Vec<Shape>, radius: f64, most: f64, step: f64) -> Vec<Shape> {
    difference(&crate::plane::closed(whole, radius, step), whole)
        .into_iter()
        .filter(|shape| (0.02..most).contains(&area(shape)))
        .collect()
}

/// The shapes that reach open land. One with nothing but road, islands and medians round it is the
/// way down into a tunnel: taking it out would leave a block of bare ground in the middle of a street.
fn open_to_land(shapes: Vec<Shape>, solid: &[Shape]) -> Vec<Shape> {
    let filled: Vec<Shape> = solid
        .iter()
        .map(|shape| {
            let land = |(at, ring): &(usize, &Line)| *at == 0 || ring_area(ring).abs() >= MEDIAN;
            let rings = shape.iter().enumerate().filter(land);
            rings.map(|(_, ring)| ring.clone()).collect()
        })
        .collect();
    let reaches = |shape: &Shape| {
        let past = difference(&grow(&vec![shape.clone()], 0.5), &filled);
        past.iter().map(area).sum::<f64>() > 0.5
    };
    shapes.into_iter().filter(reaches).collect()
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
    let corners = corners(&whole, CORNER, LARGEST_CORNER, crate::plane::ROUND);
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
    let elbows = elbows(&ways.streets, &ways.lanes);
    whole.extend(drawn(elbows.iter()));
    // A service road has parking beside it too.
    let beside: Vec<Street> = ways.streets.iter().chain(&ways.lanes).cloned().collect();
    let bays = bays(&beside, &ways.bays);
    whole.extend(bays.iter().cloned());
    whole.extend(tapers(ways.streets.iter()));
    let mut whole = union(&whole);
    let islands = islands(&mut whole);
    let solid = rounded(whole);
    // An island loses the slivers and points that the drawn widths leave on it.
    let islands = grow(&grow(&islands, -0.9), 0.9);
    // A bridge covers its own start, but a tunnel is under the ground that begins there. That
    // ground is all that would be road without the tunnel, with what rounding fills: so a mouth
    // beside another street takes nothing out of it, and leaves no thread of road by an island.
    let under = if tunnels.is_empty() {
        Vec::new()
    } else {
        let mut above = streets;
        above.extend(drawn(bridges.iter().chain(&elbows)));
        above.extend(bays.iter().cloned());
        above.extend(tapers(ways.streets.iter()));
        let added = difference(&solid, &rounded(union(&above)));
        open_to_land(
            intersection(&added, &grow(&union(&drawn(tunnels.iter())), 1.0)),
            &solid,
        )
    };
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
