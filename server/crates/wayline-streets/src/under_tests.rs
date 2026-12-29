//! Streets under buildings and bridges, and paths that end on a bridge's road.

use crate::{
    Deck, Line, Point, Shapes, Street, Styled, Ways,
    plane::{Cutter, nearest},
    shapes,
};

fn lane(line: &[Point]) -> Street {
    Street {
        line: line.to_vec(),
        width: 4.0,
    }
}

/// A building from -10 to 10.
fn building() -> Vec<Line> {
    vec![vec![
        [-10.0, -20.0],
        [10.0, -20.0],
        [10.0, 20.0],
        [-10.0, 20.0],
    ]]
}

fn drawn(lanes: Vec<Street>) -> Shapes {
    shapes(&Ways {
        lanes,
        buildings: building(),
        ..Ways::default()
    })
}

#[test]
fn a_lane_that_runs_into_a_building_shows_faintly_over_it() {
    let through = drawn(vec![lane(&[[-30.0, 0.0], [30.0, 0.0]])]);
    let passage = Cutter::new(&through.passage);
    assert!(passage.holds([-9.0, 0.0]) && passage.holds([9.0, 0.0]));
    assert!(!passage.holds([-12.0, 0.0]));
    // No arrow goes over the building.
    assert!((-9..=9).all(|x| {
        let near = |p: &Point| (p[0] - f64::from(x)).abs() <= 2.0;
        through.arrow_clear.iter().any(near)
    }));
    // A lane that ends inside, but goes on there, shows too.
    let joined = drawn(vec![
        lane(&[[-30.0, 0.0], [0.0, 0.0]]),
        lane(&[[0.0, 0.0], [0.0, 30.0]]),
    ]);
    assert!(Cutter::new(&joined.passage).holds([-5.0, 0.0]));
}

#[test]
fn a_driveway_into_a_garage_stays_under_the_roof() {
    let drive = drawn(vec![lane(&[[-30.0, 0.0], [-2.0, 0.0]])]);
    assert!(drive.passage.is_empty() && drive.arrow_clear.is_empty());
}

fn path(line: &[Point]) -> Styled<Line> {
    Styled {
        of: line.to_vec(),
        style: Some("cycleway".to_owned()),
    }
}

/// A road on a bridge along x, and paths on the bridge.
fn on_a_bridge(walkways: Vec<Styled<Line>>) -> Shapes {
    shapes(&Ways {
        decks: vec![Deck {
            street: lane(&[[-30.0, 0.0], [30.0, 0.0]]),
            ..Deck::default()
        }],
        walkways,
        ..Ways::default()
    })
}

fn nearest_to(drawn: &Shapes, p: Point) -> f64 {
    drawn
        .walkway
        .iter()
        .flat_map(|path| path.line.windows(2))
        .map(|s| nearest(p, s[0], s[1]).1)
        .fold(f64::MAX, f64::min)
}

#[test]
fn a_path_that_ends_on_a_bridge_road_stops_at_its_edge() {
    let drawn = on_a_bridge(vec![path(&[[0.0, 0.0], [0.0, -4.0], [20.0, -4.0]])]);
    assert!(nearest_to(&drawn, [0.0, 0.0]) > 2.0);
    assert!(nearest_to(&drawn, [10.0, -4.0]) < 0.1);
}

#[test]
fn a_path_that_crosses_a_bridge_road_runs_on() {
    let drawn = on_a_bridge(vec![
        path(&[[0.0, 0.0], [0.0, -8.0]]),
        path(&[[0.0, 8.0], [0.0, 0.0]]),
    ]);
    assert!(nearest_to(&drawn, [0.0, 0.0]) < 0.1);
}

#[test]
fn a_footbridge_has_one_even_edge_down_each_side_and_none_across_its_ends() {
    let drawn = shapes(&Ways {
        walkways: vec![path(&[[-12.0, 0.0], [12.0, 0.0]])],
        ..Ways::default()
    });
    let edges: Vec<_> = drawn.span.iter().flat_map(|span| &span.edge).collect();
    assert_eq!(edges.len(), 2);
    assert!(edges.iter().all(|edge| edge.fades == [0.0, 0.0]));
    let points = || edges.iter().flat_map(|edge| &edge.line);
    // Down both sides, nearly end to end, and never across the middle of an end.
    assert!(points().any(|p| p[0] < -11.0) && points().any(|p| p[0] > 11.0));
    assert!(points().all(|p| p[1].abs() > 1.0));
}

#[test]
fn a_footbridge_path_that_ends_on_a_lane_stops_at_its_edge() {
    let drawn = shapes(&Ways {
        lanes: vec![lane(&[[0.0, -30.0], [0.0, 30.0]])],
        walkways: vec![path(&[[0.0, 0.0], [20.0, 0.0]])],
        ..Ways::default()
    });
    assert!(nearest_to(&drawn, [0.0, 0.0]) > 2.0);
}

#[test]
fn paths_that_meet_beside_a_road_stay_joined() {
    // One ends where the other passes by, on its way off the road.
    let drawn = shapes(&Ways {
        lanes: vec![lane(&[[0.0, -30.0], [0.0, 30.0]])],
        walkways: vec![
            path(&[[20.0, 3.0], [3.0, 3.0]]),
            path(&[[0.0, 0.0], [3.0, 3.0], [3.0, 20.0]]),
        ],
        ..Ways::default()
    });
    assert!(nearest_to(&drawn, [3.0, 3.0]) < 0.5);
}

#[test]
fn a_deck_covers_a_slit_of_bare_ground_beside_a_road() {
    // A street's edge at y = 2, and a deck's at 2.3.
    let drawn = shapes(&Ways {
        streets: vec![lane(&[[-30.0, 0.0], [30.0, 0.0]])],
        decks: vec![Deck {
            street: lane(&[[-30.0, 4.3], [30.0, 4.3]]),
            ..Deck::default()
        }],
        ..Ways::default()
    });
    let decks = drawn.bridge.iter().flat_map(|deck| deck.shape.clone());
    assert!(Cutter::new(&decks.collect::<Vec<_>>()).holds([0.0, 2.15]));
}
