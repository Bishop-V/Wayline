//! Plane geometry in metres, and the few polygon steps the streets need, on `i_overlay`.

use i_overlay::{
    core::{fill_rule::FillRule, overlay_rule::OverlayRule},
    float::{simplify::SimplifyShape as _, single::SingleFloatOverlay as _},
    mesh::float::{
        outline::offset::OutlineOffset as _,
        stroke::offset::StrokeOffset as _,
        style::{LineJoin, OutlineStyle, StrokeStyle},
    },
};

/// East and north, in metres.
pub type Point = [f64; 2];
/// A line, or a ring whose last point leads back to its first.
pub type Line = Vec<Point>;
/// An outer ring counterclockwise, then its holes clockwise: the shape is always on the left.
pub type Shape = Vec<Line>;

/// How finely round joins turn, in radians a step.
pub(crate) const ROUND: f64 = 0.16;

pub(crate) fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}
pub(crate) fn along(from: Point, direction: Point, distance: f64) -> Point {
    [
        from[0] + direction[0] * distance,
        from[1] + direction[1] * distance,
    ]
}
pub(crate) fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
pub(crate) fn cross(a: Point, b: Point) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
pub(crate) fn length(a: Point) -> f64 {
    a[0].hypot(a[1])
}
pub(crate) fn unit(a: Point) -> Option<Point> {
    let size = length(a);
    (size > 1e-9).then(|| [a[0] / size, a[1] / size])
}
pub(crate) fn line_length(line: &[Point]) -> f64 {
    line.windows(2).map(|s| length(sub(s[1], s[0]))).sum()
}

/// The first `reach` metres of a line.
pub(crate) fn start(line: &[Point], reach: f64) -> Line {
    let mut out = Line::new();
    let mut left = reach;
    for s in line.windows(2) {
        out.push(s[0]);
        let size = length(sub(s[1], s[0]));
        if size >= left {
            out.push(along(s[0], sub(s[1], s[0]), left / size.max(1e-9)));
            return out;
        }
        left -= size;
    }
    out.extend(line.last());
    out
}
/// Where two steps cross.
pub(crate) fn crossing_at(s: &[Point], t: &[Point]) -> Option<Point> {
    let (d, e) = (sub(s[1], s[0]), sub(t[1], t[0]));
    let across = cross(d, e);
    if across == 0.0 {
        return None;
    }
    let from = sub(t[0], s[0]);
    let (on, other) = (cross(from, e) / across, cross(from, d) / across);
    let inside = -0.02..=1.02;
    (inside.contains(&on) && inside.contains(&other)).then(|| along(s[0], d, on))
}

/// The nearest point of the segment `a` to `b`, and how far it is.
pub(crate) fn nearest(p: Point, a: Point, b: Point) -> (Point, f64) {
    let d = sub(b, a);
    let square = dot(d, d);
    let t = if square > 0.0 {
        (dot(sub(p, a), d) / square).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let at = along(a, d, t);
    (at, length(sub(p, at)))
}

fn thin(points: &[Point], tolerance: f64, out: &mut Line) {
    let (first, last) = (points[0], points[points.len() - 1]);
    let far = (1..points.len().max(1) - 1)
        .map(|i| (i, nearest(points[i], first, last).1))
        .max_by(|a, b| a.1.total_cmp(&b.1));
    match far {
        Some((i, distance)) if distance > tolerance => {
            thin(&points[..=i], tolerance, out);
            thin(&points[i..], tolerance, out);
        }
        _ => out.push(first),
    }
}
/// A line without the points it does as well without.
pub(crate) fn thinned(line: &[Point], tolerance: f64) -> Line {
    let mut out = Line::new();
    if let Some(last) = line.last() {
        thin(line, tolerance, &mut out);
        out.push(*last);
    }
    out
}
/// Shapes without the steps and slivers that joining leaves on their edges, none of which is
/// `tolerance` metres wide.
pub(crate) fn smooth(shapes: &mut Vec<Shape>, tolerance: f64) {
    for ring in shapes.iter_mut().flatten() {
        // From the point farthest from the first, so both halves have fixed ends.
        let half = (0..ring.len())
            .max_by(|a, b| {
                length(sub(ring[*a], ring[0])).total_cmp(&length(sub(ring[*b], ring[0])))
            })
            .unwrap_or_default();
        if half == 0 {
            continue;
        }
        let mut out = Line::new();
        thin(&ring[..=half], tolerance, &mut out);
        let mut rest = ring[half..].to_vec();
        rest.push(ring[0]);
        thin(&rest, tolerance, &mut out);
        *ring = out;
    }
    shapes
        .iter_mut()
        .for_each(|shape| shape.retain(|ring| ring.len() >= 3));
    shapes.retain(|shape| !shape.is_empty());
}

/// A ring's area, less than nothing when it runs clockwise.
pub(crate) fn ring_area(ring: &[Point]) -> f64 {
    (0..ring.len())
        .map(|i| cross(ring[i], ring[(i + 1) % ring.len()]))
        .sum::<f64>()
        / 2.0
}
pub(crate) fn area(shape: &Shape) -> f64 {
    shape.iter().map(|ring| ring_area(ring)).sum()
}

/// A line drawn `width` wide, with square ends and round bends.
pub(crate) fn stroke(line: &Line, width: f64) -> Vec<Shape> {
    line.stroke(
        StrokeStyle::new(width).line_join(LineJoin::Round(ROUND)),
        false,
    )
}
/// Shapes that may overlap, as one.
pub(crate) fn union(shapes: &Vec<Shape>) -> Vec<Shape> {
    shapes.simplify_shape(FillRule::NonZero)
}
pub(crate) fn difference(from: &Vec<Shape>, less: &Vec<Shape>) -> Vec<Shape> {
    if from.is_empty() || less.is_empty() {
        return from.clone();
    }
    from.overlay(less, OverlayRule::Difference, FillRule::NonZero)
}
pub(crate) fn intersection(a: &Vec<Shape>, b: &Vec<Shape>) -> Vec<Shape> {
    if a.is_empty() || b.is_empty() {
        return Vec::new();
    }
    a.overlay(b, OverlayRule::Intersect, FillRule::NonZero)
}
/// Shapes grown by `distance` all round, or shrunk when it is negative, with round corners.
pub(crate) fn grow(shapes: &Vec<Shape>, distance: f64) -> Vec<Shape> {
    if shapes.is_empty() {
        return Vec::new();
    }
    shapes.outline(&OutlineStyle::new(distance).line_join(LineJoin::Round(ROUND)))
}
/// [`grow`] with corners cut flat, far cheaper, for working out where something is.
pub(crate) fn grow_flat(shapes: &Vec<Shape>, distance: f64) -> Vec<Shape> {
    if shapes.is_empty() {
        return Vec::new();
    }
    shapes.outline(&OutlineStyle::new(distance).line_join(LineJoin::Bevel))
}
/// The shapes with every inner corner rounded to `radius`: grown, then shrunk, in arcs of
/// `step` radians.
pub(crate) fn closed(shapes: &Vec<Shape>, radius: f64, step: f64) -> Vec<Shape> {
    let round = |by: f64| OutlineStyle::new(by).line_join(LineJoin::Round(step));
    shapes.outline(&round(radius)).outline(&round(-radius))
}
/// The shapes with the gaps under twice `reach` filled. Its corners are cut flat, which is far
/// cheaper than rounding them when only the gaps are wanted.
pub(crate) fn gaps(shapes: &Vec<Shape>, reach: f64) -> Vec<Shape> {
    if shapes.is_empty() {
        return Vec::new();
    }
    let flat = |by: f64| OutlineStyle::new(by).line_join(LineJoin::Bevel);
    let closed = shapes.outline(&flat(reach)).outline(&flat(-reach));
    difference(&closed, shapes)
        .into_iter()
        .filter(|shape| area(shape) > 0.05)
        .collect()
}
/// A line with how far along it each of its points is.
pub(crate) struct Measured<'a> {
    pub(crate) points: &'a Line,
    pub(crate) at: Vec<f64>,
}

impl<'a> Measured<'a> {
    pub(crate) fn new(points: &'a Line) -> Self {
        let mut at = vec![0.0];
        for s in points.windows(2) {
            at.push(at[at.len() - 1] + length(sub(s[1], s[0])));
        }
        Self { points, at }
    }
    pub(crate) fn total(&self) -> f64 {
        self.at[self.at.len() - 1]
    }
    pub(crate) fn point(&self, far: f64) -> Point {
        if let [only] = self.points[..] {
            return only;
        }
        let far = far.clamp(0.0, self.total());
        let i = self.at.partition_point(|d| *d <= far);
        let i = i.clamp(1, self.points.len() - 1);
        let size = (self.at[i] - self.at[i - 1]).max(1e-9);
        let (a, b) = (self.points[i - 1], self.points[i]);
        along(a, sub(b, a), (far - self.at[i - 1]) / size)
    }
    /// How far along a point beside the line is.
    pub(crate) fn place(&self, p: Point) -> Option<f64> {
        let steps = self.points.windows(2).enumerate();
        let (i, (on, distance)) = steps
            .map(|(i, s)| (i, nearest(p, s[0], s[1])))
            .min_by(|a, b| a.1.1.total_cmp(&b.1.1))?;
        (distance < 0.4).then(|| self.at[i] + length(sub(on, self.points[i])))
    }
    /// The part between two places along the line, as far as it goes.
    pub(crate) fn between(&self, from: f64, to: f64) -> Line {
        let (from, to) = (from.max(0.0), to.min(self.total()));
        if to - from < 0.05 {
            return Line::new();
        }
        let inside = self.points.iter().zip(&self.at);
        let inside = inside.filter(|(_, at)| **at > from && **at < to);
        let mut out = vec![self.point(from)];
        out.extend(inside.map(|(p, _)| *p));
        out.push(self.point(to));
        out
    }
}

/// The corners of a box: `long` metres on from `at`, and `wide` metres to the right of that way.
pub(crate) fn boxed(at: Point, way: Point, long: [f64; 2], wide: [f64; 2]) -> Shape {
    let right = [way[1], -way[0]];
    let corner = |l: f64, w: f64| along(along(at, way, l), right, w);
    vec![vec![
        corner(long[0], wide[1]),
        corner(long[1], wide[1]),
        corner(long[1], wide[0]),
        corner(long[0], wide[0]),
    ]]
}
/// Shapes that lines are cut by. Many short lines are cut by few large shapes, so their edges are
/// filed by place once.
pub(crate) struct Cutter {
    edges: Near,
    /// The edges that pass each row of the map, each as high as a cell.
    rows: std::collections::HashMap<i32, Vec<(Point, Point)>>,
}
impl Cutter {
    /// For shapes that don't overlap.
    pub(crate) fn new(shapes: &[Shape]) -> Self {
        let mut edges = Near::default();
        let mut rows: std::collections::HashMap<i32, Vec<(Point, Point)>> =
            std::collections::HashMap::new();
        for ring in shapes.iter().flatten() {
            for (i, &a) in ring.iter().enumerate() {
                let b = ring[(i + 1) % ring.len()];
                edges.add(a, b, 0);
                for row in cell(a[1].min(b[1]))..=cell(a[1].max(b[1])) {
                    rows.entry(row).or_default().push((a, b));
                }
            }
        }
        Self { edges, rows }
    }
    pub(crate) fn holds(&self, [x, y]: Point) -> bool {
        self.rows
            .get(&cell(y))
            .into_iter()
            .flatten()
            .filter(|([ax, ay], [bx, by])| {
                (*ay > y) != (*by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax
            })
            .count()
            % 2
            == 1
    }
    /// How far along a step the shapes' edges cross it, as shares of its length.
    fn cuts(&self, from: Point, span: Point) -> Vec<f64> {
        let size = length(span);
        let mut cuts: Vec<f64> = self
            .edges
            .around(along(from, span, 0.5), size / 2.0)
            .filter_map(|(a, b, _)| {
                let edge = sub(*b, *a);
                let across = cross(span, edge);
                if across == 0.0 {
                    return None;
                }
                let t = cross(sub(*a, from), edge) / across;
                let u = cross(sub(*a, from), span) / across;
                (t > 0.0 && t < 1.0 && (0.0..=1.0).contains(&u)).then_some(t)
            })
            .collect();
        cuts.sort_by(f64::total_cmp);
        cuts.dedup_by(|a, b| (*a - *b) * size < 1e-6);
        cuts
    }
    /// The parts of a line inside the shapes, or outside them.
    pub(crate) fn clip(&self, line: &[Point], inside: bool) -> Vec<Line> {
        let mut parts: Vec<Line> = Vec::new();
        let mut part: Line = Vec::new();
        let mut known: Option<bool> = None;
        for s in line.windows(2) {
            let span = sub(s[1], s[0]);
            if length(span) < 1e-9 {
                continue;
            }
            let cuts = self.cuts(s[0], span);
            let mut from = 0.0;
            for to in cuts.iter().copied().chain([1.0]) {
                // Only an edge changes the answer.
                let holds = known
                    .filter(|_| cuts.is_empty())
                    .unwrap_or_else(|| self.holds(along(s[0], span, f64::midpoint(from, to))));
                if holds == inside {
                    if part.is_empty() {
                        part.push(along(s[0], span, from));
                    }
                    part.push(along(s[0], span, to));
                } else {
                    parts.push(std::mem::take(&mut part));
                }
                known = Some(holds);
                from = to;
            }
        }
        parts.push(part);
        parts.retain(|part| part.len() >= 2);
        parts
    }
    /// The parts of a ring inside the shapes, or outside them. One that runs on past the ring's
    /// first point is one part.
    pub(crate) fn clip_ring(&self, ring: &[Point], inside: bool) -> Vec<Line> {
        let mut line = ring.to_vec();
        line.extend(ring.first());
        let mut parts = self.clip(&line, inside);
        let last = parts.last().and_then(|part| part.last());
        if parts.len() > 1 && last == ring.first() && parts[0].first() == ring.first() {
            let first = parts.swap_remove(0);
            // The last part is the first now.
            parts[0].extend_from_slice(&first[1..]);
        }
        parts
    }
}

/// Segments filed by the squares they pass, so a point asks only those near it.
#[derive(Debug, Default)]
pub(crate) struct Near {
    cells: std::collections::HashMap<(i32, i32), Vec<u32>>,
    segments: Vec<(Point, Point, usize)>,
}
const CELL: f64 = 16.0;
#[allow(clippy::cast_possible_truncation, reason = "metres within a few tiles")]
fn cell(value: f64) -> i32 {
    (value / CELL).floor() as i32
}
impl Near {
    pub(crate) fn add(&mut self, a: Point, b: Point, tag: usize) {
        let at = u32::try_from(self.segments.len()).unwrap_or(u32::MAX);
        self.segments.push((a, b, tag));
        for x in cell(a[0].min(b[0]))..=cell(a[0].max(b[0])) {
            for y in cell(a[1].min(b[1]))..=cell(a[1].max(b[1])) {
                self.cells.entry((x, y)).or_default().push(at);
            }
        }
    }
    pub(crate) fn add_line(&mut self, line: &[Point], tag: usize) {
        for s in line.windows(2) {
            self.add(s[0], s[1], tag);
        }
    }
    /// Every segment that may pass within `reach` of a point, some more than once.
    pub(crate) fn around(
        &self,
        p: Point,
        reach: f64,
    ) -> impl Iterator<Item = &(Point, Point, usize)> {
        let (x0, x1) = (cell(p[0] - reach), cell(p[0] + reach));
        let (y0, y1) = (cell(p[1] - reach), cell(p[1] + reach));
        (x0..=x1)
            .flat_map(move |x| (y0..=y1).map(move |y| (x, y)))
            .filter_map(|key| self.cells.get(&key))
            .flatten()
            .map(|at| &self.segments[*at as usize])
    }
    /// The nearest segment within `reach`: the point on it, how far, and the segment.
    pub(crate) fn nearest(
        &self,
        p: Point,
        reach: f64,
    ) -> Option<(Point, f64, &(Point, Point, usize))> {
        self.around(p, reach)
            .map(|s| {
                let (at, distance) = nearest(p, s.0, s.1);
                (at, distance, s)
            })
            .filter(|(_, distance, _)| *distance <= reach)
            .min_by(|a, b| a.1.total_cmp(&b.1))
    }
}
