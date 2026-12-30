//! Where a footbridge passes over something, and which outlines are only a wider stretch of one.

use crate::{
    Line, Point, Shape, Ways,
    plane::{Cutter, Measured, crossing_at, line_length, nearest, stroke, sub},
    walkway::{WALKWAY, Walkway},
};

/// A shadow runs this far past what its path crosses, in metres.
const PAST: f64 = 3.0;
/// Paths that go on from each other end this near.
const MEETS: f64 = 0.8;
/// A path that is this little on an outline only touches it.
const TOUCHES: f64 = 2.0;

/// Whether the path that runs farthest on an outline runs mostly past it. The outline is then only
/// a wider stretch of that path's bridge, which would show as a slab across what it crosses, so the
/// bridge is drawn as its path all along.
pub(crate) fn overrun(shape: &Shape, ways: &Ways) -> bool {
    let inside = Cutter::new(std::slice::from_ref(shape));
    let paths = ways.walkways.iter().map(|path| {
        let parts = inside.clip(&path.of, true);
        let on: f64 = parts.iter().map(|part| line_length(part)).sum();
        (on, line_length(&path.of))
    });
    let farthest = paths
        .filter(|(on, _)| *on > TOUCHES)
        .max_by(|a, b| a.0.total_cmp(&b.0));
    farthest.is_some_and(|(on, all)| on < all / 2.0)
}

/// How far along the line its point nearest to `p` is.
fn far_along(line: &Measured, points: &Line, p: Point) -> f64 {
    let steps = points.windows(2).enumerate();
    let near = steps.map(|(i, s)| (i, nearest(p, s[0], s[1])));
    near.min_by(|a, b| a.1.1.total_cmp(&b.1.1))
        .map_or(0.0, |(i, (on, _))| {
            let [x, y] = sub(on, points[i]);
            line.at[i] + x.hypot(y)
        })
}

/// From how far to how far along `path` there is road, rails or a shore under it.
fn stretch(path: &Line, road: &[Shape], lines: &[Line]) -> Option<[f64; 2]> {
    let measured = Measured::new(path);
    let strip = Cutter::new(&stroke(path, WALKWAY));
    let mut under: Vec<Point> = Cutter::new(road)
        .clip(path, true)
        .into_iter()
        .flatten()
        .collect();
    for line in lines {
        under.extend(strip.clip(line, true).into_iter().flatten());
        for step in line.windows(2) {
            under.extend(path.windows(2).filter_map(|s| crossing_at(s, step)));
        }
    }
    let far = under.into_iter().map(|p| far_along(&measured, path, p));
    let [from, to] = far.fold([f64::MAX, f64::MIN], |[a, b], at| [a.min(at), b.max(at)]);
    (from <= to).then(|| [(from - PAST).max(0.0), (to + PAST).min(measured.total())])
}

/// Gives each footbridge path its shadow, only along what it passes over. A bridge drawn in
/// several lines is one: where two that go on from each other both cross something, the shadow runs
/// through, as over water from shore to shore.
pub(crate) fn shade(walkway: &mut [Walkway], road: &[Shape], lines: &[Line]) {
    let crossed: Vec<Option<[f64; 2]>> = walkway
        .iter()
        .map(|path| {
            path.over
                .then(|| stretch(&path.line, road, lines))
                .flatten()
        })
        .collect();
    let ends = |line: &Line| [line[0], line[line.len() - 1]];
    let goes_on = |one: usize, end: Point| {
        walkway.iter().enumerate().any(|(other, path)| {
            other != one
                && crossed[other].is_some()
                && ends(&path.line)
                    .iter()
                    .any(|p| (p[0] - end[0]).hypot(p[1] - end[1]) < MEETS)
        })
    };
    let shades: Vec<Line> = walkway
        .iter()
        .enumerate()
        .map(|(at, path)| {
            if !path.railed {
                return Line::new();
            }
            let [first, last] = ends(&path.line).map(|end| goes_on(at, end));
            let total = line_length(&path.line);
            let [from, to] = match crossed[at] {
                Some([from, to]) => [
                    if first { 0.0 } else { from },
                    if last { total } else { to },
                ],
                // The middle of a long bridge can have only water under it, and no shore.
                None if first && last => [0.0, total],
                None => return Line::new(),
            };
            Measured::new(&path.line).between(from, to)
        })
        .collect();
    for (path, shade) in walkway.iter_mut().zip(shades) {
        path.over = !shade.is_empty();
        path.shade = shade;
    }
}

#[cfg(test)]
mod tests {
    use crate::{Area, Line, Shapes, Street, Styled, Ways, shapes};

    /// A footbridge 100 m long over a road at its middle, and over rails too if `more`.
    fn bridge(more: Vec<Line>) -> Ways {
        Ways {
            walkways: vec![Styled {
                of: vec![[-50.0, 0.0], [50.0, 0.0]],
                style: Some("footway".to_owned()),
            }],
            streets: vec![Street {
                line: vec![[0.0, -60.0], [0.0, 60.0]],
                width: 10.0,
            }],
            below: more,
            ..Ways::default()
        }
    }

    /// With the outline of a deck 12 m wide from `-half` to `half`.
    fn outlined(half: f64) -> Ways {
        let ring = vec![[-half, -6.0], [half, -6.0], [half, 6.0], [-half, 6.0]];
        Ways {
            areas: vec![Area {
                shape: vec![ring],
                tile: [0, 0],
            }],
            ..bridge(Vec::new())
        }
    }

    fn shade(drawn: &Shapes) -> [f64; 2] {
        let xs = drawn.walkway.iter().flat_map(|path| &path.shade);
        xs.fold([f64::MAX, f64::MIN], |[a, b], p| [a.min(p[0]), b.max(p[0])])
    }

    #[test]
    fn an_outline_the_path_bridge_runs_far_past_is_no_slab() {
        let drawn = shapes(&outlined(15.0));
        assert!(drawn.span.iter().all(|span| !span.is_drawn()));
        assert!(drawn.walkway.iter().all(|path| path.railed));
        // Nor does it pave a square under the bridge.
        assert!(drawn.square.iter().all(|square| square.of.is_empty()));
        // One that is the shape of its bridge stays.
        let whole = shapes(&outlined(45.0));
        assert!(whole.span.iter().any(|span| span.is_drawn() && span.narrow));
    }

    #[test]
    fn a_footbridge_has_its_shadow_only_over_what_it_crosses() {
        let [from, to] = shade(&shapes(&bridge(Vec::new())));
        assert!(
            from > -12.0 && from < -5.0 && to > 5.0 && to < 12.0,
            "{from} {to}"
        );
        // Over a shore at each end it is over water between them.
        let shores = [-30.0, 30.0].map(|x| vec![[x, -60.0], [x, 60.0]]);
        let [from, to] = shade(&shapes(&bridge(shores.to_vec())));
        assert!(
            from < -30.0 && from > -36.0 && to > 30.0 && to < 36.0,
            "{from} {to}"
        );
    }
}
