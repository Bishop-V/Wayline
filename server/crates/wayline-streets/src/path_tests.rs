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
fn paths_that_go_on_are_one_line_and_only_an_end_that_stops_is_marked() {
    let foot = |line: &[Point]| Path {
        line: line.to_vec(),
        footing: Footing::Foot,
        surface: None,
    };
    let mut ways = Ways {
        // Mapped in two parts, round a corner.
        paths: vec![
            foot(&[[0.0, 0.0], [20.0, 0.0]]),
            foot(&[[20.0, 0.0], [20.0, 20.0]]),
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    assert_eq!(drawn.path.len(), 1);
    assert_eq!(drawn.path_end.len(), 2);
    // A third comes off the middle of the first: its far end stops, and no other does anew.
    ways.paths = vec![
        foot(&[[0.0, 0.0], [10.0, 0.0], [20.0, 0.0]]),
        foot(&[[10.0, 0.0], [10.0, 20.0]]),
    ];
    let mut ends: Vec<Point> = shapes(&ways)
        .path_end
        .iter()
        .map(|end| end.line[0])
        .collect();
    ends.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    assert_eq!(ends, [[0.0, 0.0], [10.0, 20.0], [20.0, 0.0]]);
}

#[test]
fn a_raised_path_reaches_the_sidewalk_drawn_for_the_one_it_is_mapped_onto() {
    // Mapped 6.4 m out from the curb, where the sidewalk is drawn, and met aslant.
    let (half, out) = (5.0, 5.0 + 6.4);
    let drawn = shapes(&Ways {
        streets: vec![crate::Street {
            line: vec![[-60.0, 0.0], [60.0, 0.0]],
            width: half * 2.0,
        }],
        sidewalks: vec![crate::Walk {
            line: vec![[-60.0, out], [60.0, out]],
            surface: None,
        }],
        walkways: vec![crate::Styled {
            of: vec![[17.3, out + 10.0], [0.0, out]],
            style: Some("footway".to_owned()),
        }],
        ..Ways::default()
    });
    let [walkway] = &drawn.walkway[..] else {
        panic!("one walkway");
    };
    let nearest = walkway.line.iter().map(|p| p[1]).fold(f64::MAX, f64::min);
    assert!(nearest < half + crate::SIDEWALK, "{nearest}");
}

#[test]
fn only_a_plain_path_that_goes_on_lies_over_a_gravel_one_that_meets_it() {
    // One path goes through and the other ends on the middle of it.
    let through = [[0.0, 0.0], [20.0, 0.0], [40.0, 0.0]];
    let ending = [[20.0, 0.0], [20.0, 20.0]];
    let drawn = |plain: &[Point], gravel: &[Point]| {
        let foot = |line: &[Point]| Path {
            line: line.to_vec(),
            footing: Footing::Foot,
            surface: None,
        };
        shapes(&Ways {
            paths: vec![foot(plain), foot(gravel)],
            surfaced_paths: vec![crate::Styled {
                of: gravel.to_vec(),
                style: Some("gravel".to_owned()),
            }],
            ..Ways::default()
        })
    };
    // Gravel ends on a plain path: a short piece of the plain one goes over its end.
    let over = drawn(&through, &ending).path_over;
    let [piece] = &over[..] else {
        panic!("one piece, not {over:?}");
    };
    assert!((line_length(&piece.line) - 2.4).abs() < 0.2, "{piece:?}");
    assert!(
        piece
            .line
            .iter()
            .all(|p| p[1] == 0.0 && (p[0] - 20.0).abs() < 1.5)
    );
    // A plain path ends on a gravel one: nothing goes over, so it stops at the gravel's edge.
    assert!(drawn(&ending, &through).path_over.is_empty());
}
