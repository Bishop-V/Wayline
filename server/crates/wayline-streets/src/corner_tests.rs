//! Where one lane on a bridge meets another: at a corner, at a change of width, or beside it.

use crate::{Deck, Shapes, Street, Ways, deck::Edge, plane::nearest, shapes};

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
