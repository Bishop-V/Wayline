//! Fast point-in-area tests for large outlines, such as a country's border.
//!
//! A border can have hundreds of thousands of points, and a build tests millions of places
//! against it, so a plain test of every edge for every place is far too slow. The index lays
//! a grid over the outline. A cell that no edge passes through is wholly inside or wholly
//! outside, so its answer is worked out once and reused. Points in the cells an edge passes
//! through are tested against only the edges in their row of the grid.

use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
};

use crate::geometry::{Point, Polygon};

/// Cells along each side of the grid, at most.
const GRID: f64 = 512.0;

/// The smallest cell, in degrees: about ten metres.
const SMALLEST_CELL: f64 = 0.000_1;

/// West, south, east and north edges.
pub type Bounds = [f64; 4];

/// The bounds of the polygons' outer rings.
pub fn bounds(polygons: &[Polygon]) -> Bounds {
    let mut bounds = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
    for &[lon, lat] in polygons
        .iter()
        .filter_map(|polygon| polygon.first())
        .flatten()
    {
        bounds = [
            bounds[0].min(lon),
            bounds[1].min(lat),
            bounds[2].max(lon),
            bounds[3].max(lat),
        ];
    }
    bounds
}

/// Whether the bounds hold the point.
pub fn bounds_contain([west, south, east, north]: Bounds, [lon, lat]: Point) -> bool {
    lon >= west && lon <= east && lat >= south && lat <= north
}

/// An outline made ready for many point-in-area tests.
#[derive(Debug)]
pub struct AreaIndex {
    bounds: Bounds,
    cell: [f64; 2],
    /// Every edge of every ring, holes included: the even-odd rule over all of them gives
    /// inside the outer rings and outside their holes.
    edges: Vec<[Point; 2]>,
    /// The edges that cross each row of the grid.
    rows: Vec<Vec<u32>>,
    /// Cells that an edge passes through.
    crossed: HashSet<(i32, i32)>,
    /// Answers for cells no edge passes through, worked out when first asked.
    settled: RefCell<HashMap<(i32, i32), bool>>,
}

impl AreaIndex {
    /// Indexes the polygons.
    pub fn new(polygons: &[Polygon]) -> Self {
        let bounds = bounds(polygons);
        let cell = [
            ((bounds[2] - bounds[0]) / GRID).max(SMALLEST_CELL),
            ((bounds[3] - bounds[1]) / GRID).max(SMALLEST_CELL),
        ];
        let mut index = Self {
            bounds,
            cell,
            edges: Vec::new(),
            rows: Vec::new(),
            crossed: HashSet::new(),
            settled: RefCell::new(HashMap::new()),
        };
        let rows = index.cell_of([bounds[2], bounds[3]]).1.max(0) as usize + 1;
        index.rows = vec![Vec::new(); rows];
        for ring in polygons.iter().flatten() {
            for pair in ring.windows(2) {
                index.add_edge([pair[0], pair[1]]);
            }
        }
        index
    }

    /// The outline's bounds.
    pub fn bounds(&self) -> Bounds {
        self.bounds
    }

    /// Whether the point is inside the outline.
    pub fn contains(&self, point: Point) -> bool {
        if !bounds_contain(self.bounds, point) {
            return false;
        }
        let cell = self.cell_of(point);
        if self.crossed.contains(&cell) {
            return self.crossing_test(point, cell.1);
        }
        if let Some(&inside) = self.settled.borrow().get(&cell) {
            return inside;
        }
        // No edge passes through this cell, so its centre answers for all of it.
        let centre = [
            self.bounds[0] + (f64::from(cell.0) + 0.5) * self.cell[0],
            self.bounds[1] + (f64::from(cell.1) + 0.5) * self.cell[1],
        ];
        let inside = self.crossing_test(centre, cell.1);
        self.settled.borrow_mut().insert(cell, inside);
        inside
    }

    fn cell_of(&self, [lon, lat]: Point) -> (i32, i32) {
        (
            ((lon - self.bounds[0]) / self.cell[0]).floor() as i32,
            ((lat - self.bounds[1]) / self.cell[1]).floor() as i32,
        )
    }

    fn add_edge(&mut self, edge: [Point; 2]) {
        let Ok(number) = u32::try_from(self.edges.len()) else {
            return;
        };
        let [[a, b], [c, d]] = edge;
        let (west, south) = self.cell_of([a.min(c), b.min(d)]);
        let (east, north) = self.cell_of([a.max(c), b.max(d)]);
        for row in south.max(0)..=north {
            if let Some(edges) = usize::try_from(row)
                .ok()
                .and_then(|row| self.rows.get_mut(row))
            {
                edges.push(number);
            }
            for column in west..=east {
                self.crossed.insert((column, row));
            }
        }
        self.edges.push(edge);
    }

    /// The even-odd test against the edges in one row of the grid.
    fn crossing_test(&self, [lon, lat]: Point, row: i32) -> bool {
        let Some(edges) = usize::try_from(row).ok().and_then(|row| self.rows.get(row)) else {
            return false;
        };
        let mut inside = false;
        for &number in edges {
            let [[a, b], [c, d]] = self.edges[number as usize];
            if (b > lat) != (d > lat) && lon < a + (c - a) * (lat - b) / (d - b) {
                inside = !inside;
            }
        }
        inside
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::polygon_contains;

    fn ring(points: &[Point]) -> Vec<Point> {
        let mut ring = points.to_vec();
        ring.push(points[0]);
        ring
    }

    #[test]
    fn answers_match_the_plain_test() {
        // A jagged outline with a hole and a second island.
        let mut outer = Vec::new();
        for step in 0..360 {
            let angle = f64::from(step).to_radians();
            let radius = 10.0 + 3.0 * (angle * 7.0).sin();
            outer.push([radius * angle.cos(), radius * angle.sin()]);
        }
        let main = vec![
            ring(&outer),
            ring(&[[-2.0, -2.0], [2.0, -2.0], [2.0, 2.0], [-2.0, 2.0]]),
        ];
        let island = vec![ring(&[
            [20.0, 20.0],
            [22.0, 20.0],
            [22.0, 22.0],
            [20.0, 22.0],
        ])];
        let polygons = vec![main, island];
        let index = AreaIndex::new(&polygons);

        let mut checked = 0;
        for x in -150..=230 {
            for y in -150..=230 {
                let point = [f64::from(x) / 10.0 + 0.003, f64::from(y) / 10.0 + 0.007];
                let expected = polygons
                    .iter()
                    .any(|polygon| polygon_contains(polygon, point));
                assert_eq!(index.contains(point), expected, "{point:?}");
                // Ask twice, so settled cells are checked too.
                assert_eq!(index.contains(point), expected, "{point:?} again");
                checked += 1;
            }
        }
        assert!(checked > 100_000);
        assert!(index.contains([0.0, 6.0]));
        assert!(!index.contains([0.0, 0.0]), "the hole");
        assert!(index.contains([21.0, 21.0]), "the island");
    }
}
