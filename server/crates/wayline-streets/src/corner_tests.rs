//! Where one lane on a bridge meets another at a corner.

use crate::{Deck, Street, Ways, shapes};

fn lane(line: &[[f64; 2]]) -> Deck {
    Deck {
        street: Street {
            line: line.to_vec(),
            width: 4.0,
        },
        rank: 0,
        layer: None,
    }
}

#[test]
fn the_edges_of_lanes_that_meet_reach_into_the_corner() {
    let ways = Ways {
        decks: vec![
            lane(&[[-30.0, 0.0], [0.0, 0.0], [30.0, 0.0]]),
            lane(&[[0.0, 0.0], [0.0, 30.0]]),
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    let edged = |x: f64, y: f64| {
        let edges = drawn.bridge.iter().flat_map(|bridge| &bridge.edge);
        edges.flat_map(|edge| edge.line.windows(2)).any(|s| {
            let near = crate::plane::nearest([x, y], s[0], s[1]);
            near.1 < 0.05
        })
    };
    // Half a metre out from the corner along each edge, and none across the mouth.
    assert!(edged(2.5, 2.0) && edged(2.0, 2.5));
    assert!(edged(-2.5, 2.0) && edged(-2.0, 2.5));
    assert!(!edged(0.0, 2.0));
}
