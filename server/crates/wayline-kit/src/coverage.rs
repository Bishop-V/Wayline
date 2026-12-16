//! Whether a position is inside the area a server or module covers.

/// Whether `point` (`[longitude, latitude]`) is inside any of `rings`, the closed outer rings of
/// a coverage area as written in the settings file. No rings means no stated limit, so every
/// position is covered. A point on a ring's edge may count either way.
pub fn covers(rings: &[Vec<[f64; 2]>], point: [f64; 2]) -> bool {
    rings.is_empty() || rings.iter().any(|ring| inside(ring, point))
}

/// Even-odd ray casting along the latitude line through `point`.
fn inside(ring: &[[f64; 2]], [x, y]: [f64; 2]) -> bool {
    let mut inside = false;
    for pair in ring.windows(2) {
        let ([x1, y1], [x2, y2]) = (pair[0], pair[1]);
        if (y1 > y) != (y2 > y) {
            let crossing = x1 + (y - y1) / (y2 - y1) * (x2 - x1);
            if x < crossing {
                inside = !inside;
            }
        }
    }
    inside
}

#[cfg(test)]
mod tests {
    use super::covers;

    fn square(west: f64, south: f64, east: f64, north: f64) -> Vec<[f64; 2]> {
        vec![
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south],
        ]
    }

    #[test]
    fn no_rings_covers_everywhere() {
        assert!(covers(&[], [151.2, -33.85]));
    }

    #[test]
    fn inside_and_outside_one_or_more_areas() {
        // Greater Lisbon and Greater Nairobi, roughly.
        let lisbon = square(-9.5, 38.6, -8.9, 38.9);
        let nairobi = square(36.6, -1.45, 37.1, -1.15);
        let rings = vec![lisbon, nairobi];
        assert!(covers(&rings, [-9.14, 38.72]));
        assert!(covers(&rings, [36.82, -1.29]));
        assert!(!covers(&rings, [2.35, 48.86]));
        assert!(!covers(&rings, [-9.14, 39.5]));
    }

    #[test]
    fn a_concave_area() {
        // An L shape: the notch at its top right is outside.
        let ring = vec![
            [0.0, 0.0],
            [2.0, 0.0],
            [2.0, 1.0],
            [1.0, 1.0],
            [1.0, 2.0],
            [0.0, 2.0],
            [0.0, 0.0],
        ];
        let rings = vec![ring];
        assert!(covers(&rings, [0.5, 1.5]));
        assert!(covers(&rings, [1.5, 0.5]));
        assert!(!covers(&rings, [1.5, 1.5]));
    }
}
