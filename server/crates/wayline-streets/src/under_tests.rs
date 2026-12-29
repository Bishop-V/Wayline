//! Streets under buildings and bridges, and paths that end on a bridge's road.

use crate::{
    Bridge, Deck, Line, Point, Shapes, Street, Styled, Ways,
    plane::{Cutter, nearest},
    shapes, under,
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

/// A building whose walls lean, at x = y - 10 and x = y + 10.
fn leaning() -> Vec<Line> {
    vec![vec![
        [-30.0, -20.0],
        [-10.0, -20.0],
        [30.0, 20.0],
        [10.0, 20.0],
    ]]
}

#[test]
fn a_covered_lane_runs_to_a_leaning_wall_across_its_whole_width() {
    let drawn = shapes(&Ways {
        lanes: vec![lane(&[[-40.0, 0.0], [40.0, 0.0]])],
        buildings: leaning(),
        ..Ways::default()
    });
    let passage = Cutter::new(&drawn.passage);
    // Just inside each wall, near both sides of the lane.
    assert!(passage.holds([-11.4, -1.7]) && passage.holds([-8.0, 1.7]));
    assert!(passage.holds([8.0, -1.7]) && passage.holds([11.4, 1.7]));
}

#[test]
fn a_covered_piece_that_leads_nowhere_in_sight_is_not_drawn() {
    // It goes on only into a stub that ends under the roof, which doesn't show.
    let drawn = drawn(vec![
        lane(&[[-30.0, 0.0], [0.0, 0.0]]),
        lane(&[[0.0, 0.0], [0.0, 8.0]]),
    ]);
    assert!(drawn.passage.is_empty());
}

#[test]
fn a_slit_is_covered_without_the_sidewalk_beside_it() {
    let square = |south: f64, north: f64| {
        vec![vec![vec![
            [-10.0, south],
            [10.0, south],
            [10.0, north],
            [-10.0, north],
        ]]]
    };
    let mut bridges = [Bridge {
        shape: square(2.6, 6.0),
        ..Bridge::default()
    }];
    // A road to y = 2, and a sidewalk over half of the gap, from x = 0 on.
    let road = square(-2.0, 2.0);
    let paved = vec![vec![vec![[0.0, 2.0], [10.0, 2.0], [10.0, 2.6], [0.0, 2.6]]]];
    under::close_slits(&mut bridges, &road, &paved);
    let deck = Cutter::new(&bridges[0].shape);
    assert!(deck.holds([-5.0, 2.3]));
    assert!(!deck.holds([5.0, 2.3]));
}

#[test]
fn lanes_side_by_side_under_one_roof_show_as_one() {
    let two = drawn(vec![
        lane(&[[-30.0, -3.0], [30.0, -3.0]]),
        lane(&[[-30.0, 3.0], [30.0, 3.0]]),
    ]);
    assert!(Cutter::new(&two.passage).holds([0.0, 0.0]));
}
