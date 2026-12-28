//! Faults that were seen on real bike paths, drawn as simply as they can be.

use crate::{Footing, Path, Point, Ways, plane::line_length, shapes};

#[test]
fn a_bike_path_mapped_in_parts_has_one_line_but_for_where_three_meet() {
    let part = |line: [Point; 2]| Path {
        line: line.to_vec(),
        footing: Footing::Cycle,
    };
    let mut ways = Ways {
        // The second part runs the other way.
        paths: vec![
            part([[0.0, 0.0], [20.0, 0.0]]),
            part([[40.0, 2.0], [20.0, 0.0]]),
        ],
        ..Ways::default()
    };
    assert_eq!(shapes(&ways).cycle.len(), 1);
    ways.paths.push(part([[20.0, 0.0], [20.0, 30.0]]));
    assert!(shapes(&ways).cycle.len() >= 3);
}

#[test]
fn bike_paths_side_by_side_have_one_line_and_those_that_cross_keep_theirs() {
    let path = |line: &[Point]| Path {
        line: line.to_vec(),
        footing: Footing::Cycle,
    };
    let drawn = shapes(&Ways {
        paths: vec![
            path(&[[-60.0, 0.0], [60.0, 0.0]]),
            path(&[[50.0, 2.0], [-50.0, 2.0]]),
            path(&[[0.0, -30.0], [0.0, 40.0]]),
        ],
        ..Ways::default()
    });
    assert_eq!(drawn.path.len(), 3);
    let along: f64 = drawn.cycle.iter().map(|line| line_length(line)).sum();
    assert!((along - 190.0).abs() < 1.0, "{along}");
}
