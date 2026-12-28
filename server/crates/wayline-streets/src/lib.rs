//! Works out what lies on the ground of a street from the centre lines that `OpenStreetMap` has:
//! the roadbed with its rounded corners, the sidewalks along its curbs, the lowered kerbs where
//! lanes cross them, the lines between slabs, and crosswalks from curb to curb.
//!
//! Three ideas carry it.
//!
//! 1. **The roadbed is one shape**: every street drawn at its width and joined. It doesn't matter
//!    how the lines are cut up or whether some come twice, and corners are rounded by growing the
//!    shape and shrinking it back, whatever the junction looks like.
//! 2. **The curb is that shape's edge, and a sidewalk is something a stretch of curb has.** Mapped
//!    sidewalk lines only say which stretches. So a sidewalk can't leave a gap, fold or be drawn
//!    twice, and a corner has one when the curb on both sides does.
//! 3. **Each bit of ground is one thing.** Sidewalks are cut by the roadbed, lowered kerbs are cut
//!    out of sidewalks and crosswalks are cut to the roadbed, so no draw order can hide a mistake.

mod curb;
mod plane;
#[cfg(test)]
mod tests;
pub mod tile;

pub use plane::{Line, Point, Shape};

use plane::{
    Cutter, Near, along, area, cross, difference, dot, grow, intersection, length, line_length,
    nearest, ring_area, smooth, stroke, sub, thinned, union, unit,
};

/// The curb's radius at a corner.
const CORNER: f64 = 5.0;
/// Rounding fills a corner of at most this many square metres; more is a median or a yard.
const LARGEST_CORNER: f64 = 22.0;
/// Land inside the roadbed smaller than this is a traffic island, with no sidewalk of its own.
const ISLAND: f64 = 80.0;
/// How wide a sidewalk is.
pub const SIDEWALK: f64 = 2.5;
/// Crosswalks stop this far from the curb.
const GUTTER: f64 = 0.45;

/// A street or lane: its centre line and how wide it is drawn.
#[derive(Debug, Clone)]
pub struct Street {
    /// Along the middle.
    pub line: Line,
    /// In metres.
    pub width: f64,
}
/// A footpath or steps.
#[derive(Debug, Clone)]
pub struct Path {
    /// Along the middle.
    pub line: Line,
    /// Whether it is steps.
    pub steps: bool,
}
/// A mapped crossing.
#[derive(Debug, Clone)]
pub struct Crossing {
    /// Across the road, or part of the way.
    pub line: Line,
    /// What is painted, or nothing when the map doesn't say. `none` is an unmarked one.
    pub style: Option<String>,
}
/// What the map has around one place, in metres. Lines may be cut anywhere and may come twice.
#[derive(Debug, Clone, Default)]
pub struct Ways {
    /// Streets on the ground, without service roads.
    pub streets: Vec<Street>,
    /// Lanes, driveways and other service roads on the ground.
    pub lanes: Vec<Street>,
    /// Sidewalks, however far from the curb they were mapped.
    pub sidewalks: Vec<Line>,
    /// Footpaths and steps.
    pub paths: Vec<Path>,
    /// Crossings.
    pub crossings: Vec<Crossing>,
}

/// The shapes to draw. No two of the areas overlap.
#[derive(Debug, Clone, Default)]
pub struct Shapes {
    /// The roadbed.
    pub road: Vec<Shape>,
    /// Sidewalks, less their lowered kerbs.
    pub sidewalk: Vec<Shape>,
    /// Lowered kerbs, where a lane crosses a sidewalk.
    pub kerb: Vec<Shape>,
    /// The slopes at a lowered kerb's sides.
    pub slope: Vec<Shape>,
    /// The sidewalks' edges away from the road.
    pub edge: Vec<Line>,
    /// The lines between slabs.
    pub joint: Vec<Line>,
    /// Footpaths outside the roadbed, joined to the sidewalks they lead to.
    pub path: Vec<Path>,
    /// Crosswalks, from curb to curb.
    pub crossing: Vec<Crossing>,
}

/// The roadbed: its shape, and the shape without its traffic islands.
fn roadbed(streets: &[Street]) -> (Vec<Shape>, Vec<Shape>) {
    let drawn: Vec<Shape> = streets
        .iter()
        .filter(|street| street.line.len() >= 2)
        .flat_map(|street| stroke(&street.line, street.width))
        .collect();
    let mut whole = union(&drawn);
    let mut islands: Vec<Shape> = Vec::new();
    for shape in &mut whole {
        let mut at = 0;
        shape.retain(|ring| {
            at += 1;
            let island = at > 1 && ring_area(ring).abs() < ISLAND;
            if island {
                islands.push(vec![ring.iter().rev().copied().collect()]);
            }
            !island
        });
    }
    // Growing by the radius and shrinking back rounds every inner corner. It would also fill the
    // median of a divided road, so only the small pieces it adds are kept.
    let rounded = grow(&grow(&whole, CORNER), -CORNER);
    let added = difference(&rounded, &whole);
    let corners: Vec<Shape> = added
        .into_iter()
        .filter(|shape| (0.02..LARGEST_CORNER).contains(&area(shape)))
        .collect();
    whole.extend(grow(&corners, 0.03));
    let mut whole = union(&whole);
    smooth(&mut whole, 0.06);
    // An island loses the slivers and points that the drawn widths leave on it.
    let islands = grow(&grow(&islands, -0.9), 0.9);
    (difference(&whole, &islands), whole)
}

/// Works out the shapes.
pub fn shapes(ways: &Ways) -> Shapes {
    let (road, solid) = roadbed(&ways.streets);
    let mut mapped = Near::default();
    for line in &ways.sidewalks {
        mapped.add_line(line, 0);
    }
    // A crossing over a lane's mouth is how many mappers carry a sidewalk on past it.
    let bed = Cutter::new(&solid);
    for crossing in &ways.crossings {
        for part in bed.clip(&crossing.line, false) {
            mapped.add_line(&part, 0);
        }
    }
    let curbs = curb::Curbs::new(&solid, &mapped);
    let mut paved: Vec<Shape> = curbs
        .runs
        .iter()
        .flat_map(|run| stroke(&thinned(&run.points, 0.02), SIDEWALK * 2.0))
        .collect();
    paved.extend(
        ways.sidewalks
            .iter()
            .flat_map(|line| curbs.away(line))
            .flat_map(|line| stroke(&line, SIDEWALK)),
    );
    let paved: Vec<Shape> = difference(&union(&paved), &solid)
        .into_iter()
        .filter(|shape| area(shape) > 2.0)
        .collect();

    let ground = Cutter::new(&paved);
    let mouths: Vec<Mouth> = ways
        .lanes
        .iter()
        .flat_map(|lane| mouths(lane, &ground, &curbs))
        .collect();
    let kerb = intersection(
        &union(&mouths.iter().flat_map(|m| m.deck.clone()).collect()),
        &paved,
    );
    let slope = difference(
        &intersection(
            &union(&mouths.iter().flat_map(|m| m.slopes.clone()).collect()),
            &paved,
        ),
        &kerb,
    );
    let sunken: Vec<Shape> = kerb.iter().chain(&slope).cloned().collect();
    let sidewalk = difference(&paved, &sunken);

    let sides: Vec<Point> = mouths.iter().flat_map(|m| m.sides.clone()).collect();
    let slabs = Cutter::new(&sidewalk);
    let mut joint: Vec<Line> = curbs
        .joints(&sides)
        .iter()
        .flat_map(|line| slabs.clip(line, true))
        .filter(|line| line_length(line) > SIDEWALK * 0.6)
        .collect();
    joint.extend(mouths.iter().flat_map(|m| m.seams.clone()));

    let by_road = Cutter::new(&grow(&solid, 0.08));
    let edge = paved
        .iter()
        .flatten()
        .flat_map(|ring| {
            let mut line = ring.clone();
            line.extend(ring.first());
            by_road.clip(&line, false)
        })
        .collect();

    let path = ways
        .paths
        .iter()
        .flat_map(|path| {
            bed.clip(&curbs.joined(&path.line, &mapped), false)
                .into_iter()
                .map(|line| Path {
                    line,
                    steps: path.steps,
                })
        })
        .filter(|path| line_length(&path.line) > 0.5)
        .collect();
    let crossing = crossings(ways, &Cutter::new(&road));
    Shapes {
        road,
        sidewalk,
        kerb,
        slope,
        edge,
        joint,
        path,
        crossing,
    }
}

/// Where a lane crosses the sidewalk to reach the street.
struct Mouth {
    deck: Vec<Shape>,
    slopes: Vec<Shape>,
    /// The lines down the deck's two sides.
    seams: Vec<Line>,
    /// Where those meet the curb.
    sides: Vec<Point>,
}

fn mouths(lane: &Street, paved: &Cutter, curbs: &curb::Curbs) -> Vec<Mouth> {
    let mut found = Vec::new();
    for part in paved.clip(&lane.line, true) {
        let (Some(&first), Some(&last)) = (part.first(), part.last()) else {
            continue;
        };
        let to_curb = |p: Point| {
            curbs
                .near
                .nearest(p, SIDEWALK * 2.0)
                .map_or(f64::MAX, |(_, d, _)| d)
        };
        let (from_first, from_last) = (to_curb(first), to_curb(last));
        // From the curb straight through to the far side, not along the sidewalk or into it.
        if from_first.min(from_last) > 0.3
            || from_first.max(from_last) < SIDEWALK * 0.8
            || line_length(&part) > SIDEWALK * 2.2
        {
            continue;
        }
        let (curb, back) = if from_first < from_last {
            (first, last)
        } else {
            (last, first)
        };
        let Some(inward) = unit(sub(back, curb)) else {
            continue;
        };
        let across = [-inward[1], inward[0]];
        let half = lane.width / 2.0;
        // Straight on both ways, so the deck's sides carry on the lane's own at any angle.
        let middle = vec![along(curb, inward, -half), along(back, inward, half)];
        let mut mouth = Mouth {
            deck: stroke(&middle, lane.width),
            slopes: Vec::new(),
            seams: Vec::new(),
            sides: Vec::new(),
        };
        for side in [-1.0, 1.0] {
            let line: Line = middle
                .iter()
                .map(|p| along(*p, across, half * side))
                .collect();
            for seam in paved.clip(&line, true) {
                let (Some(&a), Some(&b)) = (seam.first(), seam.last()) else {
                    continue;
                };
                let (curb, back) = if to_curb(a) < to_curb(b) {
                    (a, b)
                } else {
                    (b, a)
                };
                if line_length(&seam) < SIDEWALK * 0.6 {
                    continue;
                }
                if let Some((_, _, (p, q, _))) = curbs.near.nearest(curb, 1.0)
                    && let Some(tangent) = unit(sub(*q, *p))
                {
                    let away = if dot(tangent, across) * side > 0.0 {
                        0.8
                    } else {
                        -0.8
                    };
                    let foot = along(curb, tangent, away);
                    let mut ring = vec![back, curb, foot];
                    if ring_area(&ring) < 0.0 {
                        ring.reverse();
                    }
                    mouth.slopes.push(vec![ring]);
                    mouth.sides.push(foot);
                }
                mouth.seams.push(seam);
            }
        }
        found.push(mouth);
    }
    found
}

/// Crosswalks from curb to curb: the mapped ones, and one wherever a path or sidewalk goes over a
/// street with none mapped.
fn crossings(ways: &Ways, road: &Cutter) -> Vec<Crossing> {
    let mut middles = Near::default();
    for (at, street) in ways.streets.iter().enumerate() {
        middles.add_line(&street.line, at);
    }
    let mapped = ways
        .crossings
        .iter()
        .map(|c| (&c.line, Some(c.style.as_deref())));
    let walked = ways
        .sidewalks
        .iter()
        .chain(ways.paths.iter().map(|p| &p.line));
    let mut found: Vec<(u8, [Point; 2], Option<String>)> = Vec::new();
    for (line, said) in mapped.chain(walked.map(|line| (line, None))) {
        for part in road.clip(line, true) {
            let (a, b) = (part[0], part[part.len() - 1]);
            let Some(direction) = unit(sub(b, a)) else {
                continue;
            };
            // The street it crosses is the one whose middle it passes over.
            let over = part.windows(2).find_map(|step| {
                middles
                    .around(step[0], length(sub(step[1], step[0])) + 1.0)
                    .find_map(|(p, q, _)| {
                        let heading = unit(sub(*q, *p))?;
                        let (d, e) = (sub(step[1], step[0]), sub(*q, *p));
                        let across = cross(d, e);
                        let t = cross(sub(*p, step[0]), e) / across;
                        let u = cross(sub(*p, step[0]), d) / across;
                        ((-0.02..=1.02).contains(&t)
                            && (-0.02..=1.02).contains(&u)
                            && cross(direction, heading).abs() > 0.5)
                            .then(|| (along(step[0], d, t), heading))
                    })
            });
            let Some((middle, heading)) = over else {
                continue;
            };
            // Nearly square to the street is square to it.
            let square = [-heading[1], heading[0]];
            let facing = dot(square, direction);
            let direction = if facing.abs() > 0.9 {
                [square[0] * facing.signum(), square[1] * facing.signum()]
            } else {
                direction
            };
            let reach = 45.0;
            let through = vec![
                along(middle, direction, -reach),
                along(middle, direction, reach),
            ];
            let Some(span) = road
                .clip(&through, true)
                .into_iter()
                .find(|s| nearest(middle, s[0], s[s.len() - 1]).1 < 0.1)
            else {
                continue;
            };
            let (a, b) = (span[0], span[span.len() - 1]);
            let size = length(sub(b, a));
            if size < 3.0 {
                continue;
            }
            // Much longer than it was mapped: that way lies another street, not the far curb.
            let long = line_length(&part);
            let (a, b) = if size <= long * 1.6 + 4.0 {
                (a, b)
            } else if said.is_some() && long >= 5.0 {
                (part[0], part[part.len() - 1])
            } else {
                continue;
            };
            let (Some(d), painted) = (unit(sub(b, a)), said.flatten().map(str::to_owned)) else {
                continue;
            };
            let rank = match (said.is_some(), painted.as_deref()) {
                (true, Some("none")) => 0,
                (true, Some("unknown") | None) => 2,
                (true, Some(_)) => 1,
                (false, _) => 3,
            };
            found.push((rank, [along(a, d, GUTTER), along(b, d, -GUTTER)], painted));
        }
    }
    found.sort_by_key(|(rank, _, _)| *rank);
    let mut kept: Vec<[Point; 2]> = Vec::new();
    let mut out = Vec::new();
    for (_, [a, b], style) in found {
        // Two over the same spot are one crosswalk mapped twice. Two that only meet at an island
        // are not.
        let near = kept.iter().any(|[c, d]| {
            let middle = |a: Point, b: Point| along(a, sub(b, a), 0.5);
            let gap = nearest(middle(a, b), *c, *d)
                .1
                .min(nearest(middle(*c, *d), a, b).1);
            gap < 4.0
                || cross(sub(b, a), sub(*c, a)) * cross(sub(b, a), sub(*d, a)) < 0.0
                    && cross(sub(*d, *c), sub(a, *c)) * cross(sub(*d, *c), sub(b, *c)) < 0.0
        });
        if near {
            continue;
        }
        kept.push([a, b]);
        if style.as_deref() != Some("none") {
            out.push(Crossing {
                line: vec![a, b],
                style,
            });
        }
    }
    out
}
