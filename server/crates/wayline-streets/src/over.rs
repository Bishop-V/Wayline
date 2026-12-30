//! Where a footbridge passes over something, and which outlines are only a wider stretch of one.

use crate::{
    Line, Point, Shape, Ways,
    plane::{Cutter, Measured, crossing_at, dot, line_length, nearest, stroke, sub, unit},
    walkway::{WALKWAY, Walkway},
};

/// A shadow runs this far past what its path crosses, in metres.
const PAST: f64 = 3.0;
/// An end with another path this near is rounded off, so no edge shows across it.
const BESIDE: f64 = 5.0;
/// Lines that head this much the same way, as the cosine between them, are in line.
const IN_LINE: f64 = 0.95;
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

fn ends(line: &Line) -> [Point; 2] {
    [line[0], line[line.len() - 1]]
}

/// Whether another path that crosses something goes on from this end of path `one`.
fn goes_on(walkway: &[Walkway], crossed: &[Option<[f64; 2]>], one: usize, end: Point) -> bool {
    let mut others = walkway.iter().zip(crossed).enumerate();
    others.any(|(other, (path, crossed))| {
        let meets = |p: &Point| (p[0] - end[0]).hypot(p[1] - end[1]) < MEETS;
        other != one && crossed.is_some() && ends(&path.line).iter().any(meets)
    })
}

/// The shadow of a path that crosses something from `crossed`, run on to each end that `goes_on`.
fn shadow(path: &Line, crossed: Option<[f64; 2]>, goes_on: [bool; 2]) -> Line {
    let total = line_length(path);
    let [from, to] = match (crossed, goes_on) {
        (Some([from, to]), [first, last]) => [
            if first { 0.0 } else { from },
            if last { total } else { to },
        ],
        // The middle of a long bridge can have only water under it, and no shore.
        (None, [true, true]) => [0.0, total],
        (None, _) => return Line::new(),
    };
    Measured::new(path).between(from, to)
}

/// Gives each footbridge path its shadow, only along what it passes over. A bridge drawn in
/// several lines is one: where two that go on from each other both cross something, the shadow runs
/// through, as over water from shore to shore.
pub(crate) fn shade(walkway: &mut [Walkway], road: &[Shape], lines: &[Line]) {
    let under = |path: &Walkway| path.over.then(|| stretch(&path.line, road, lines));
    let crossed: Vec<_> = walkway.iter().map(|path| under(path).flatten()).collect();
    let shades: Vec<Line> = walkway
        .iter()
        .enumerate()
        .map(|(at, path)| {
            if !path.railed {
                return Line::new();
            }
            let goes_on = ends(&path.line).map(|end| goes_on(walkway, &crossed, at, end));
            shadow(&path.line, crossed[at], goes_on)
        })
        .collect();
    for (path, shade) in walkway.iter_mut().zip(shades) {
        path.over = !shade.is_empty();
        path.shade = shade;
    }
}

/// Whether `other` needs this end of a path rounded off: it runs a little to the side of it, or
/// leaves it at an angle. One that runs on in line with it, or comes a second time from another
/// tile, does not.
fn beside(end: Point, way: Point, other: &Line) -> bool {
    other.windows(2).any(|s| {
        let off = nearest(end, s[0], s[1]).1;
        let in_line = unit(sub(s[1], s[0]))
            .zip(unit(way))
            .is_some_and(|(a, b)| dot(a, b).abs() > IN_LINE);
        off < BESIDE && !(off < 0.4 && in_line)
    })
}

/// Says which footbridges end square. A round end would stick out past the railings onto the path
/// it leads to, but several paths side by side need theirs to cover each other's edges.
pub(crate) fn square_ends(walkway: &mut [Walkway]) {
    let flat: Vec<bool> = walkway
        .iter()
        .enumerate()
        .map(|(at, path)| {
            let line = &path.line;
            let n = line.len();
            let ends = [(line[n - 1], line[n - 2]), (line[0], line[1])];
            let others = walkway.iter().enumerate().filter(|(other, _)| *other != at);
            path.railed
                && !others.into_iter().any(|(_, other)| {
                    ends.iter()
                        .any(|(end, before)| beside(*end, sub(*end, *before), &other.line))
                })
        })
        .collect();
    for (path, flat) in walkway.iter_mut().zip(flat) {
        path.flat = flat;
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

    #[test]
    fn a_footbridge_on_its_own_ends_square_and_paths_side_by_side_round() {
        let mut ways = bridge(Vec::new());
        assert!(shapes(&ways).walkway.iter().all(|path| path.flat));
        // A part of it that comes a second time is no path beside it.
        let mut again = ways.walkways[0].clone();
        again.of = vec![[10.0, 0.0], [70.0, 0.0]];
        ways.walkways.push(again);
        assert!(shapes(&ways).walkway[0].flat);
        ways.walkways.pop();
        let mut beside = ways.walkways[0].clone();
        beside.of = vec![[-50.0, 2.5], [50.0, 2.5]];
        ways.walkways.push(beside);
        assert!(shapes(&ways).walkway.iter().all(|path| !path.flat));
    }
}
