//! Speed bumps and the like: a band from curb to curb, square to the road.

use crate::{
    Bump, Point, Shape, Street,
    plane::{self, along, intersection, length, stroke, sub, union, unit},
};

/// A node this near a road's middle is on it.
const ON_IT: f64 = 3.0;

/// The bands' places across the road, each as how far from the mapped node it lies along the road,
/// and how long it is.
fn bands(style: &str) -> &'static [(f64, f64)] {
    match style {
        "hump" => &[(0.0, 3.5)],
        "table" => &[(0.0, 6.0)],
        "cushion" => &[(0.0, 2.2)],
        "rumble_strip" => &[
            (-1.0, 0.15),
            (-0.5, 0.15),
            (0.0, 0.15),
            (0.5, 0.15),
            (1.0, 0.15),
        ],
        _ => &[(0.0, 0.8)],
    }
}

/// The road a node is on: the nearest point of its middle, the way it runs and how wide it is.
fn road_at<'a>(at: Point, roads: impl Iterator<Item = &'a Street>) -> Option<(Point, Point, f64)> {
    let pieces = roads.flat_map(|road| road.line.windows(2).map(|p| (p[0], p[1], road.width)));
    let (distance, on, way, width) = pieces
        .filter_map(|(from, to, width)| {
            let (on, distance) = plane::nearest(at, from, to);
            Some((distance, on, unit(sub(to, from))?, width))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))?;
    (distance < ON_IT && length(way) > 0.0).then_some((on, way, width))
}

/// The bumps' shapes, cut to `ground`, the roads and lanes as drawn. The ground is only gathered
/// where there is a bump: most tiles have none.
pub(crate) fn shapes<'a>(
    bumps: &[Bump],
    roads: impl Iterator<Item = &'a Street> + Clone,
    ground: [&Vec<Shape>; 2],
) -> Vec<Shape> {
    let mut out = Vec::new();
    for bump in bumps {
        let Some((on, way, width)) = road_at(bump.at, roads.clone()) else {
            continue;
        };
        let side = [-way[1], way[0]];
        // A cushion is in two pieces, which wide vehicles pass between and beside.
        let across: &[(f64, f64)] = if bump.style == "cushion" {
            &[(-0.22, 0.26), (0.22, 0.26)]
        } else {
            &[(0.0, 1.0)]
        };
        for &(off, long) in bands(&bump.style) {
            for &(aside, share) in across {
                let middle = along(along(on, way, off), side, aside * width);
                // A whole band runs on past the curb, where the ground cuts it.
                let wide = if share < 1.0 {
                    share * width
                } else {
                    width + 1.5
                };
                let line = vec![
                    along(middle, way, -long / 2.0),
                    along(middle, way, long / 2.0),
                ];
                out.extend(stroke(&line, wide));
            }
        }
    }
    if out.is_empty() {
        return out;
    }
    let ground = ground.into_iter().flatten().cloned().collect();
    intersection(&union(&out), &ground)
}
