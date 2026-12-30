//! Faults that were seen on real bike paths, drawn as simply as they can be.

use crate::{Footing, Path, Point, Ways, plane::line_length, shapes};

#[test]
fn a_bike_path_mapped_in_parts_has_one_line_but_for_where_three_meet() {
    let part = |line: [Point; 2]| Path {
        line: line.to_vec(),
        footing: Footing::Cycle,
        surface: None,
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
        surface: None,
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

#[test]
fn a_surface_is_on_the_path_itself_and_the_path_is_cut_where_it_changes() {
    // The basemap's line, and the two mapped beside it, each a little off.
    let paved = |line: &[Point], surface: &str| crate::Styled {
        of: line.to_vec(),
        style: Some(surface.to_owned()),
    };
    let drawn = shapes(&Ways {
        paths: vec![Path {
            line: vec![[0.0, 0.0], [60.0, 0.0]],
            footing: Footing::Foot,
            surface: None,
        }],
        surfaced_paths: vec![
            paved(&[[0.0, 1.2], [30.0, 1.2]], "asphalt"),
            paved(&[[30.0, -1.2], [60.0, -1.2]], "gravel"),
            // One that only crosses says nothing about it.
            paved(&[[15.0, -20.0], [15.0, 20.0]], "brick"),
        ],
        ..Ways::default()
    });
    let made: Vec<_> = drawn
        .path
        .iter()
        .map(|path| (path.surface.as_deref(), line_length(&path.line).round()))
        .collect();
    assert_eq!(made, [(Some("asphalt"), 30.0), (Some("gravel"), 30.0)]);
    assert!(
        drawn
            .path
            .iter()
            .all(|path| path.line.iter().all(|p| p[1] == 0.0))
    );
}

#[test]
fn a_bike_path_between_a_street_and_its_sidewalk_is_a_lane_of_the_road() {
    let line = |y: f64| vec![[-30.0, y], [30.0, y]];
    let ways = Ways {
        streets: vec![crate::Street {
            line: line(0.0),
            width: 11.7,
        }],
        sidewalks: vec![crate::Walk {
            line: line(-12.0),
            surface: None,
        }],
        paths: vec![Path {
            line: line(-8.4),
            footing: Footing::Cycle,
            surface: None,
        }],
        ..Ways::default()
    };
    let road = shapes(&ways).road;
    let road = crate::plane::Cutter::new(&road);
    assert!(road.holds([0.0, -9.0]), "out to the bike lane");
    assert!(!road.holds([0.0, 9.0]), "not on the side with none");
}
