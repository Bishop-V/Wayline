//! Plane geometry on longitude and latitude, as the Node place script does it.

use std::{cmp::Ordering, collections::BinaryHeap};

/// A longitude and latitude.
pub type Point = [f64; 2];

/// A closed ring: its first and last points are the same.
pub type Ring = Vec<Point>;

/// An outer ring followed by its holes.
pub type Polygon = Vec<Ring>;

/// A place's shape: one point, or one or more polygons.
#[derive(Debug, Clone, PartialEq)]
pub enum Shape {
    /// A node.
    Point(Point),
    /// A closed way, or a multipolygon or boundary relation.
    Polygons(Vec<Polygon>),
}

/// Twice the ring's area in square degrees, always positive.
pub fn double_area(ring: &[Point]) -> f64 {
    let Some(&[lon, lat]) = ring.first() else {
        return 0.0;
    };
    let mut sum = 0.0;
    for pair in ring.windows(2) {
        let [a, b] = pair[0];
        let [c, d] = pair[1];
        sum += (a - lon) * (d - lat) - (c - lon) * (b - lat);
    }
    sum.abs()
}

/// Whether the point is inside the ring, by the even-odd rule.
pub fn ring_contains(ring: &[Point], [lon, lat]: Point) -> bool {
    let mut inside = false;
    let mut j = ring.len().wrapping_sub(1);
    for (i, &[a, b]) in ring.iter().enumerate() {
        let [c, d] = ring[j];
        if (b > lat) != (d > lat) && lon < a + (c - a) * (lat - b) / (d - b) {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Whether the point is inside the polygon's outer ring and outside its holes.
pub fn polygon_contains(polygon: &Polygon, point: Point) -> bool {
    match polygon.split_first() {
        Some((outer, holes)) => {
            ring_contains(outer, point) && !holes.iter().any(|ring| ring_contains(ring, point))
        }
        None => false,
    }
}

/// The point that labels a shape: the point itself, or the pole of inaccessibility of the
/// largest polygon, the point inside it farthest from its edges.
pub fn label_point(shape: &Shape) -> Option<Point> {
    match shape {
        Shape::Point(point) => Some(*point),
        Shape::Polygons(polygons) => {
            let main = polygons.iter().max_by(|a, b| {
                let a = a.first().map_or(0.0, |ring| double_area(ring));
                let b = b.first().map_or(0.0, |ring| double_area(ring));
                a.partial_cmp(&b).unwrap_or(Ordering::Equal)
            })?;
            Some(pole_of_inaccessibility(main, 0.000_001))
        }
    }
}

/// Twice the polygons' area in square degrees, holes taken away.
pub fn polygons_double_area(polygons: &[Polygon]) -> f64 {
    polygons
        .iter()
        .map(|polygon| match polygon.split_first() {
            Some((outer, holes)) => {
                double_area(outer) - holes.iter().map(|ring| double_area(ring)).sum::<f64>()
            }
            None => 0.0,
        })
        .sum()
}

/// The polylabel algorithm: covers the polygon with square cells, then keeps splitting the
/// cells that could hold a point farther from the edges than the best found so far.
pub fn pole_of_inaccessibility(polygon: &Polygon, precision: f64) -> Point {
    let Some(outer) = polygon.first().filter(|ring| !ring.is_empty()) else {
        return [0.0, 0.0];
    };
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for &[x, y] in outer {
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x);
        max_y = max_y.max(y);
    }
    let width = max_x - min_x;
    let height = max_y - min_y;
    let cell_size = precision.max(width.min(height));
    if cell_size == precision {
        return [min_x, min_y];
    }

    let mut queue = BinaryHeap::new();
    let mut best = centroid_cell(polygon);
    let middle = Cell::new(min_x + width / 2.0, min_y + height / 2.0, 0.0, polygon);
    if middle.distance > best.distance {
        best = middle;
    }

    let half = cell_size / 2.0;
    let mut x = min_x;
    while x < max_x {
        let mut y = min_y;
        while y < max_y {
            queue.push(Cell::new(x + half, y + half, half, polygon));
            y += cell_size;
        }
        x += cell_size;
    }

    while let Some(cell) = queue.pop() {
        if cell.distance > best.distance {
            best = cell;
        }
        if cell.max - best.distance <= precision {
            continue;
        }
        let half = cell.half / 2.0;
        for (dx, dy) in [(-1.0, -1.0), (1.0, -1.0), (-1.0, 1.0), (1.0, 1.0)] {
            queue.push(Cell::new(
                cell.x + dx * half,
                cell.y + dy * half,
                half,
                polygon,
            ));
        }
    }
    [best.x, best.y]
}

#[derive(Debug, Clone, Copy)]
struct Cell {
    x: f64,
    y: f64,
    half: f64,
    distance: f64,
    max: f64,
}

impl Cell {
    fn new(x: f64, y: f64, half: f64, polygon: &Polygon) -> Self {
        let distance = signed_distance([x, y], polygon);
        Self {
            x,
            y,
            half,
            distance,
            max: distance + half * std::f64::consts::SQRT_2,
        }
    }
}

impl PartialEq for Cell {
    fn eq(&self, other: &Self) -> bool {
        self.max == other.max
    }
}

impl Eq for Cell {}

impl PartialOrd for Cell {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Cell {
    fn cmp(&self, other: &Self) -> Ordering {
        self.max.partial_cmp(&other.max).unwrap_or(Ordering::Equal)
    }
}

/// The distance from the point to the polygon's nearest edge, negative outside it.
fn signed_distance(point: Point, polygon: &Polygon) -> f64 {
    let mut inside = false;
    let mut nearest = f64::INFINITY;
    for ring in polygon {
        let mut j = ring.len().wrapping_sub(1);
        for (i, &a) in ring.iter().enumerate() {
            let b = ring[j];
            if (a[1] > point[1]) != (b[1] > point[1])
                && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]
            {
                inside = !inside;
            }
            nearest = nearest.min(segment_distance_squared(point, a, b));
            j = i;
        }
    }
    let distance = nearest.sqrt();
    if inside { distance } else { -distance }
}

fn segment_distance_squared(point: Point, a: Point, b: Point) -> f64 {
    let [mut x, mut y] = a;
    let mut dx = b[0] - x;
    let mut dy = b[1] - y;
    if dx != 0.0 || dy != 0.0 {
        let t = ((point[0] - x) * dx + (point[1] - y) * dy) / (dx * dx + dy * dy);
        if t > 1.0 {
            [x, y] = b;
        } else if t > 0.0 {
            x += dx * t;
            y += dy * t;
        }
    }
    dx = point[0] - x;
    dy = point[1] - y;
    dx * dx + dy * dy
}

fn centroid_cell(polygon: &Polygon) -> Cell {
    let Some(ring) = polygon.first() else {
        return Cell::new(0.0, 0.0, 0.0, polygon);
    };
    let (mut area, mut x, mut y) = (0.0, 0.0, 0.0);
    let mut j = ring.len().wrapping_sub(1);
    for (i, &a) in ring.iter().enumerate() {
        let b = ring[j];
        let f = a[0] * b[1] - b[0] * a[1];
        x += (a[0] + b[0]) * f;
        y += (a[1] + b[1]) * f;
        area += f * 3.0;
        j = i;
    }
    if area == 0.0 {
        return Cell::new(ring[0][0], ring[0][1], 0.0, polygon);
    }
    Cell::new(x / area, y / area, 0.0, polygon)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(west: f64, south: f64, size: f64) -> Ring {
        vec![
            [west, south],
            [west + size, south],
            [west + size, south + size],
            [west, south + size],
            [west, south],
        ]
    }

    #[test]
    fn a_square_is_labelled_at_its_middle() {
        let [x, y] = pole_of_inaccessibility(&vec![square(0.0, 0.0, 2.0)], 0.000_001);
        assert!((x - 1.0).abs() < 0.000_01 && (y - 1.0).abs() < 0.000_01);
    }

    #[test]
    fn a_hole_pushes_the_label_aside() {
        let polygon = vec![square(0.0, 0.0, 4.0), square(1.0, 1.0, 2.0)];
        let point = pole_of_inaccessibility(&polygon, 0.000_001);
        assert!(polygon_contains(&polygon, point));
    }

    #[test]
    fn the_largest_polygon_holds_the_label() {
        let shape = Shape::Polygons(vec![
            vec![square(0.0, 0.0, 1.0)],
            vec![square(10.0, 10.0, 3.0)],
        ]);
        let [x, y] = label_point(&shape).unwrap_or_default();
        assert!(x > 10.0 && y > 10.0);
    }

    #[test]
    fn areas_take_holes_away() {
        let polygon = vec![square(0.0, 0.0, 4.0), square(1.0, 1.0, 2.0)];
        assert_eq!(polygons_double_area(&[polygon]), 2.0 * (16.0 - 4.0));
    }
}
