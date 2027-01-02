//! Which bike paths are lanes of a street, and the lines painted down the others.

use crate::{Footing, Path, Point, Street, Ways, plane::line_length, shapes};

/// A two-way bike path of `line`, with the words said of it.
fn bike(line: &[Point], words: Option<&str>) -> Path {
    Path {
        line: line.to_vec(),
        footing: Footing::Cycle,
        surface: None,
        oneway: false,
        paint: words.map(str::to_owned),
    }
}

fn street() -> Vec<Street> {
    vec![Street {
        line: vec![[0.0, 0.0], [100.0, 0.0]],
        width: 12.0,
    }]
}

#[test]
fn a_bike_path_is_a_lane_only_for_as_long_as_it_runs_beside_a_street() {
    // Beside the street, then off into a park.
    let drawn = shapes(&Ways {
        paths: vec![bike(&[[0.0, 8.0], [100.0, 8.0], [100.0, 80.0]], None)],
        streets: street(),
        ..Ways::default()
    });
    let said = |lane: bool| {
        let parts = drawn
            .path
            .iter()
            .filter(|path| path.paint.is_some() == lane);
        parts.map(|path| line_length(&path.line)).sum::<f64>()
    };
    assert!((said(true) - 100.0).abs() < 4.0, "{:?}", drawn.path);
    assert!((said(false) - 72.0).abs() < 4.0, "{:?}", drawn.path);
    // Only the lane has a line down its middle.
    assert!(drawn.cycle.iter().flatten().all(|point| point[1] < 12.0));
    assert!(!drawn.cycle.is_empty());
}

#[test]
fn a_shared_or_concrete_path_beside_a_street_is_no_lane() {
    for words in ["split", "shared", "surface=concrete"] {
        let drawn = shapes(&Ways {
            paths: vec![bike(&[[0.0, 8.0], [100.0, 8.0]], Some(words))],
            streets: street(),
            ..Ways::default()
        });
        let paint: Vec<_> = drawn
            .path
            .iter()
            .map(|path| path.paint.as_deref())
            .collect();
        assert_eq!(paint, [Some(words)]);
        assert!(drawn.cycle.is_empty(), "{words}");
    }
}

#[test]
fn what_is_said_of_a_cycleway_is_not_said_of_the_footway_beside_it() {
    let foot = Path {
        footing: Footing::Foot,
        ..bike(&[[0.0, 0.0], [40.0, 0.0]], None)
    };
    let drawn = shapes(&Ways {
        paths: vec![foot],
        painted_paths: vec![crate::Styled {
            of: vec![[0.0, 2.0], [40.0, 2.0]],
            style: Some("shared surface=concrete".to_owned()),
        }],
        ..Ways::default()
    });
    assert!(
        drawn
            .path
            .iter()
            .all(|path| path.footing == Footing::Foot && path.paint.is_none()),
        "{:?}",
        drawn.path
    );
}

#[test]
fn a_shared_path_on_a_bridge_says_so_and_a_lane_beside_a_deck_is_one() {
    let cycleway = |line: &[Point]| crate::Styled {
        of: line.to_vec(),
        style: Some("cycleway".to_owned()),
    };
    let drawn = shapes(&Ways {
        decks: vec![crate::Deck {
            street: street().remove(0),
            ..crate::Deck::default()
        }],
        walkways: vec![
            cycleway(&[[0.0, 8.0], [100.0, 8.0]]),
            cycleway(&[[0.0, 60.0], [100.0, 60.0]]),
        ],
        painted_paths: vec![crate::Styled {
            of: vec![[0.0, 60.5], [100.0, 60.5]],
            style: Some("split".to_owned()),
        }],
        ..Ways::default()
    });
    let paint = |y: f64| {
        let path = drawn
            .walkway
            .iter()
            .find(|path| (path.line[0][1] - y).abs() < 1.0);
        path.and_then(|path| path.paint.clone())
    };
    assert_eq!(paint(8.0).as_deref(), Some("lane"));
    assert_eq!(paint(60.0).as_deref(), Some("split"));
}

#[test]
fn a_split_path_mapped_twice_has_one_line_down_it() {
    let drawn = shapes(&Ways {
        paths: vec![
            bike(&[[0.0, 0.0], [60.0, 0.0]], Some("split")),
            bike(&[[0.0, 1.0], [60.0, 1.0]], Some("split")),
        ],
        ..Ways::default()
    });
    let along: f64 = drawn.splits[0].iter().map(|line| line_length(line)).sum();
    assert!((along - 60.0).abs() < 1.0, "{:?}", drawn.splits[0]);
}

#[test]
fn a_path_with_a_name_of_its_own_is_no_lane() {
    let named = |name: &str| crate::Named {
        line: vec![[0.0, 8.0], [100.0, 8.0]],
        bridge: false,
        said: vec![("name".to_owned(), name.to_owned())],
    };
    let drawn = |name: &str| {
        shapes(&Ways {
            paths: vec![bike(&[[0.0, 8.0], [100.0, 8.0]], None)],
            streets: street(),
            street_names: vec!["Memorial Drive".to_owned()],
            named: vec![named(name)],
            ..Ways::default()
        })
    };
    assert!(
        drawn("River Pathway")
            .path
            .iter()
            .all(|path| path.paint.is_none())
    );
    // A lane called after its street is still that street's lane.
    let after = drawn("Memorial Drive cycle track");
    assert_eq!(after.path[0].paint.as_deref(), Some("lane"));
    // A walkway's name up on a bridge is not the name of the path below it.
    let below = shapes(&Ways {
        paths: vec![bike(&[[0.0, 8.0], [100.0, 8.0]], None)],
        streets: street(),
        named: vec![crate::Named {
            bridge: true,
            ..named("Sky Walk")
        }],
        ..Ways::default()
    });
    assert_eq!(below.path[0].paint.as_deref(), Some("lane"));
}

#[test]
fn a_split_footbridge_open_to_bikes_has_its_line() {
    let drawn = shapes(&Ways {
        walkways: vec![crate::Styled {
            of: vec![[0.0, 60.0], [100.0, 60.0]],
            style: Some("footway".to_owned()),
        }],
        painted_paths: vec![crate::Styled {
            of: vec![[0.0, 60.5], [100.0, 60.5]],
            style: Some("split".to_owned()),
        }],
        ..Ways::default()
    });
    assert_eq!(drawn.walkway[0].paint.as_deref(), Some("split"));
    assert!(!drawn.splits[1].is_empty());
}

#[test]
fn a_footbridge_over_a_split_path_does_not_take_its_line() {
    let drawn = shapes(&Ways {
        paths: vec![bike(&[[0.0, 60.5], [100.0, 60.5]], None)],
        walkways: vec![crate::Styled {
            of: vec![[0.0, 60.0], [100.0, 60.0]],
            style: Some("footway".to_owned()),
        }],
        painted_paths: vec![crate::Styled {
            of: vec![[0.0, 60.5], [100.0, 60.5]],
            style: Some("split".to_owned()),
        }],
        ..Ways::default()
    });
    assert_eq!(drawn.walkway[0].paint, None);
    assert!(drawn.splits[1].is_empty());
}

#[test]
fn a_bike_path_that_crosses_several_others_stays_whole() {
    let painted = crate::once(&[
        bike(&[[-60.0, -10.0], [60.0, -10.0]], None),
        bike(&[[-60.0, 0.0], [60.0, 0.0]], None),
        bike(&[[-60.0, 10.0], [60.0, 10.0]], None),
        bike(&[[0.0, -20.0], [0.0, 20.0]], None),
    ]);
    let mut lengths: Vec<f64> = painted.iter().map(|p| line_length(&p.line)).collect();
    lengths.sort_by(f64::total_cmp);
    assert_eq!(lengths.len(), 4, "{lengths:?}");
    assert!((lengths[0] - 40.0).abs() < 0.1, "{lengths:?}");
}
