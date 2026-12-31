//! Where one lane on a bridge meets another: at a corner, at a change of width, or beside it.

use crate::{
    Deck, Shapes, Street, Ways,
    deck::Edge,
    plane::{Cutter, nearest},
    shapes,
};

fn wide(line: &[[f64; 2]], width: f64) -> Deck {
    Deck {
        street: Street {
            line: line.to_vec(),
            width,
        },
        rank: 0,
        layer: None,
    }
}

fn drawn(decks: Vec<Deck>) -> Shapes {
    shapes(&Ways {
        decks,
        ..Ways::default()
    })
}

fn edged(drawn: &Shapes, x: f64, y: f64) -> bool {
    let edges = drawn.bridge.iter().flat_map(|bridge| &bridge.edge);
    edges
        .flat_map(|edge| edge.line.windows(2))
        .any(|s| nearest([x, y], s[0], s[1]).1 < 0.05)
}

#[test]
fn the_edges_of_lanes_that_meet_reach_into_the_corner() {
    let drawn = drawn(vec![
        wide(&[[-30.0, 0.0], [0.0, 0.0], [30.0, 0.0]], 4.0),
        wide(&[[0.0, 0.0], [0.0, 30.0]], 4.0),
    ]);
    // Half a metre out from the corner along each edge, and none across the mouth.
    assert!(edged(&drawn, 2.5, 2.0) && edged(&drawn, 2.0, 2.5));
    assert!(edged(&drawn, -2.5, 2.0) && edged(&drawn, -2.0, 2.5));
    assert!(!edged(&drawn, 0.0, 2.0));
}

#[test]
fn a_change_of_width_has_an_edge_round_its_shoulders() {
    let drawn = drawn(vec![
        wide(&[[-30.0, 0.0], [0.0, 0.0]], 8.0),
        wide(&[[0.0, 0.0], [30.0, 0.0]], 4.0),
    ]);
    // Up to the step on the wide side, across each shoulder, and on along the narrow one.
    for side in [1.0, -1.0] {
        assert!(edged(&drawn, -0.3, 4.0 * side));
        assert!(edged(&drawn, 0.0, 3.0 * side));
        assert!(edged(&drawn, 0.3, 2.0 * side));
    }
    assert!(!edged(&drawn, 0.0, 0.0) && !edged(&drawn, 0.0, 1.5));
}

#[test]
fn a_lane_that_ends_beside_another_slants_into_it() {
    let drawn = drawn(vec![
        wide(&[[-30.0, 0.0], [30.0, 0.0]], 4.0),
        wide(&[[-30.0, 1.8], [0.0, 1.8]], 4.0),
    ]);
    // Nothing sticks out where it ends, and the edge comes back to the other lane's.
    let top = drawn.bridge.iter().flat_map(|bridge| &bridge.shape);
    let top = top.flatten().flatten().filter(|p| p[0] > -0.8);
    assert!(top.map(|p| p[1]).fold(0.0, f64::max) < 2.6);
    assert!(edged(&drawn, -20.0, 3.8) && edged(&drawn, 10.0, 2.0));
    // Where the two edges meet they are one line, so their shadow has no nick.
    let mut lines = drawn.bridge.iter().flat_map(|bridge| &bridge.edge);
    assert!(lines.any(|edge| {
        let reaches = |x: f64| {
            edge.line
                .iter()
                .any(|p| (p[0] - x).abs() < 1.0 && p[1] > 1.5)
        };
        reaches(-24.0) && reaches(30.0)
    }));
    // And the other lane's edge is whole where it lands.
    assert!((-30..=20).all(|x| edged(&drawn, f64::from(x) / 10.0, -2.0)));
    assert!((1..=20).all(|x| edged(&drawn, f64::from(x) / 10.0, 2.0)));
}

#[test]
fn a_short_edge_that_fades_from_both_ends_is_drawn() {
    let edge = Edge {
        line: vec![[0.0, 0.0], [0.4, 0.0]],
        fades: [14.0, 14.0],
    };
    assert!(!edge.pieces(0.15).is_empty());
}

#[test]
fn lanes_side_by_side_have_no_edge_between_them() {
    let drawn = drawn(vec![
        wide(&[[-30.0, 1.0], [30.0, 1.0]], 4.0),
        wide(&[[-30.0, -1.0], [20.0, -1.0], [30.0, 1.0]], 4.0),
    ]);
    assert!((-20..10).all(|x| !edged(&drawn, f64::from(x), 1.0)));
    assert!((-20..10).all(|x| !edged(&drawn, f64::from(x), -1.0)));
    assert!(edged(&drawn, 0.0, 3.0) && edged(&drawn, 0.0, -3.0));
}

/// Three aisles mapped on top of one another, one of which stops partway: the outer edges run on.
#[test]
fn an_edge_beside_a_lane_that_stops_is_whole() {
    let drawn = drawn(vec![
        wide(&[[-40.0, 0.0], [40.0, 0.0]], 4.7),
        wide(&[[-40.0, 2.0], [10.0, 2.0], [14.0, 1.2], [40.0, 1.2]], 4.7),
        wide(&[[-5.0, 2.5], [40.0, 2.5]], 4.7),
    ]);
    assert!((-30..=30).all(|x| edged(&drawn, f64::from(x), -2.35)));
    assert!((-30..=30).all(|x| !edged(&drawn, f64::from(x), 0.0)));
}

/// Two copies of one aisle a few centimetres apart don't erase each other's edges.
#[test]
fn copies_of_a_lane_keep_one_edge_along_each_side() {
    let drawn = drawn(vec![
        wide(&[[-40.0, 0.0], [40.0, 0.0]], 4.7),
        wide(
            &[[-40.0, -7.0], [-34.0, 0.03], [34.0, 0.03], [40.0, 7.0]],
            4.7,
        ),
    ]);
    assert!((-25..=25).all(|x| edged(&drawn, f64::from(x), -2.34)));
    assert!((-25..=25).all(|x| edged(&drawn, f64::from(x), 2.36)));
}

#[test]
fn a_lane_leaving_a_street_end_sideways_makes_one_square_corner() {
    let street = |line: &[[f64; 2]], width| Street {
        line: line.to_vec(),
        width,
    };
    let drawn = shapes(&Ways {
        streets: vec![street(&[[-30.0, 0.0], [0.0, 0.0]], 7.0)],
        lanes: vec![street(&[[0.0, 0.0], [0.0, 20.0]], 4.7)],
        ..Ways::default()
    });
    let road = Cutter::new(&drawn.road);
    // The street reaches the lane's far side, and no farther.
    assert!(road.holds([1.8, -2.5]));
    assert!(!road.holds([3.2, -2.5]));
}

#[test]
fn a_street_end_is_one_whether_its_lines_come_twice_or_cut() {
    let street = |line: &[[f64; 2]], width| Street {
        line: line.to_vec(),
        width,
    };
    let end = street(&[[-30.0, 0.0], [0.0, 0.0]], 7.0);
    let road = |streets, lanes| {
        let drawn = shapes(&Ways {
            streets,
            lanes,
            ..Ways::default()
        });
        Cutter::new(&drawn.road).holds([1.8, -2.5])
    };
    // The same street from two tiles still ends there.
    let lane = street(&[[0.0, 0.0], [0.0, 20.0]], 4.7);
    assert!(road(vec![end.clone(), end.clone()], vec![lane]));
    // A lane that goes on past the end does not turn a corner there, in one line or two.
    let whole = vec![street(&[[0.0, -20.0], [0.0, 20.0]], 4.7)];
    let cut = vec![
        street(&[[0.0, -20.0], [0.0, 0.0]], 4.7),
        street(&[[0.0, 0.0], [0.0, 20.0]], 4.7),
    ];
    assert_eq!(road(vec![end.clone()], whole), road(vec![end], cut));
}

#[test]
fn parking_beside_a_street_is_part_of_its_road() {
    let bay = |y: f64| {
        vec![
            [-10.0, y],
            [10.0, y],
            [10.0, y + 2.5],
            [-10.0, y + 2.5],
            [-10.0, y],
        ]
    };
    let drawn = shapes(&Ways {
        streets: vec![Street {
            line: vec![[-30.0, 0.0], [30.0, 0.0]],
            width: 7.0,
        }],
        // One a little off the street's drawn edge, one far from any street.
        bays: vec![bay(4.5), bay(30.0)],
        ..Ways::default()
    });
    let road = Cutter::new(&drawn.road);
    assert!(road.holds([0.0, 4.0]) && road.holds([0.0, 6.5]));
    assert!(!road.holds([0.0, 8.0]) && !road.holds([0.0, 31.0]));
    let walks = drawn.sidewalk.iter().flat_map(|walk| walk.of.clone());
    assert!(!Cutter::new(&walks.collect::<Vec<_>>()).holds([0.0, 5.0]));
}

#[test]
fn a_long_bay_joins_a_street_cut_into_short_pieces_and_a_service_road() {
    let outline = vec![
        [-20.0, 4.5],
        [20.0, 4.5],
        [20.0, 7.0],
        [-20.0, 7.0],
        [-20.0, 4.5],
    ];
    let line: Vec<_> = (0..=12)
        .map(|k| [-30.0 + 5.0 * f64::from(k), 0.0])
        .collect();
    let street = Street { line, width: 7.0 };
    for ways in [
        Ways {
            streets: vec![street.clone()],
            bays: vec![outline.clone()],
            ..Ways::default()
        },
        Ways {
            lanes: vec![street.clone()],
            bays: vec![outline.clone()],
            ..Ways::default()
        },
    ] {
        let road = Cutter::new(&shapes(&ways).road);
        assert!(road.holds([17.0, 4.0]) && road.holds([-17.0, 4.0]) && road.holds([2.5, 5.5]));
    }
}
