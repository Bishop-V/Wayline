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
const ROUND: f64 = 0.16;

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
    /// The parts of a line inside the shapes, or outside them.
    pub(crate) fn clip(&self, line: &[Point], inside: bool) -> Vec<Line> {
        let mut parts: Vec<Line> = Vec::new();
        let mut part: Line = Vec::new();
        let mut known: Option<bool> = None;
        for s in line.windows(2) {
            let span = sub(s[1], s[0]);
            let size = length(span);
            if size < 1e-9 {
                continue;
            }
            let middle = along(s[0], span, 0.5);
            let mut cuts: Vec<f64> = self
                .edges
                .around(middle, size / 2.0)
                .filter_map(|(a, b, _)| {
                    let edge = sub(*b, *a);
                    let across = cross(span, edge);
                    if across == 0.0 {
                        return None;
                    }
                    let t = cross(sub(*a, s[0]), edge) / across;
                    let u = cross(sub(*a, s[0]), span) / across;
                    (t > 0.0 && t < 1.0 && (0.0..=1.0).contains(&u)).then_some(t)
                })
                .collect();
            cuts.sort_by(f64::total_cmp);
            cuts.dedup_by(|a, b| (*a - *b) * size < 1e-6);
            if cuts.is_empty() && known.is_none() {
                known = Some(self.holds(middle));
            }
            let mut from = 0.0;
            for to in cuts.iter().copied().chain([1.0]) {
                let holds = if cuts.is_empty() {
                    known.unwrap_or_default()
                } else {
                    self.holds(along(s[0], span, (from + to) / 2.0))
                };
                if holds == inside {
                    if part.is_empty() {
                        part.push(along(s[0], span, from));
                    }
                    part.push(along(s[0], span, to));
                } else if part.len() >= 2 {
                    parts.push(std::mem::take(&mut part));
                } else {
                    part.clear();
                }
                known = Some(holds);
                from = to;
            }
        }
        if part.len() >= 2 {
            parts.push(part);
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
