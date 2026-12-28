//! A lane through a building, and footbridges the map has no outline for, drawn as simply as they
//! can be.

use crate::{
    Line, Point, Shapes, Street, Styled, Ways,
    plane::{Cutter, area},
    shapes,
};

fn lane(line: &[Point]) -> Street {
    Street {
        line: line.to_vec(),
        width: 4.0,
    }
}
fn walkway(line: &[Point]) -> Styled<Line> {
    Styled {
        of: line.to_vec(),
        style: Some("footway".to_owned()),
    }
}

/// A building from -10 to 10, with a lane up to each wall and a tunnel lane through it, slantwise.
fn under_a_building() -> Ways {
    Ways {
        lanes: vec![
            lane(&[[-40.0, -12.0], [-10.0, -3.0]]),
            lane(&[[10.0, 3.0], [40.0, 12.0]]),
        ],
        tunnel_lanes: vec![lane(&[[-10.0, -3.0], [10.0, 3.0]])],
        buildings: vec![vec![
            [-10.0, -20.0],
            [10.0, -20.0],
            [10.0, 20.0],
            [-10.0, 20.0],
        ]],
        ..Ways::default()
    }
}

#[test]
fn a_lane_through_a_building_meets_both_walls_and_shows_inside() {
    let drawn = shapes(&under_a_building());
    let (road, passage) = (Cutter::new(&drawn.road), Cutter::new(&drawn.passage));
    assert!(road.holds([0.0, 0.0]) && passage.holds([0.0, 0.0]));
    // The ground runs on past each wall, and only the part inside is drawn over the building.
    for x in [-11.0, 11.0] {
        assert!(road.holds([x, x * 0.3]), "{x}");
        assert!(!passage.holds([x, x * 0.3]), "{x}");
    }
    assert!(passage.holds([-9.9, -3.0]) && passage.holds([9.9, 3.0]));
}

#[test]
fn a_tunnel_that_is_no_passage_is_not_drawn() {
    // No building over it, a building at one mouth only, and nothing on the ground at one end.
    let mut open = under_a_building();
    open.buildings.clear();
    let mut ramp = under_a_building();
    ramp.lanes.truncate(1);
    let mut long = under_a_building();
    long.tunnel_lanes = vec![lane(&[[-10.0, -3.0], [120.0, 30.0]])];
    for ways in [open, ramp, long] {
        assert!(shapes(&ways).passage.is_empty());
    }
}

#[test]
fn a_lane_that_turns_at_a_wall_bends_into_the_passage_with_nothing_sticking_out() {
    // The lane comes from the south and turns west through the building.
    let ways = Ways {
        lanes: vec![
            lane(&[[10.0, -30.0], [10.0, 0.0]]),
            lane(&[[-40.0, 0.0], [-10.0, 0.0]]),
        ],
        tunnel_lanes: vec![lane(&[[10.0, 0.0], [-10.0, 0.0]])],
        buildings: vec![vec![
            [-10.0, -20.0],
            [10.0, -20.0],
            [10.0, 20.0],
            [-10.0, 20.0],
        ]],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    let (road, mouth) = (Cutter::new(&drawn.road), Cutter::new(&drawn.mouth));
    // The outer corner is round: filled near the node, and not out to the square end's corner.
    assert!(road.holds([11.0, 1.0]));
    assert!(!road.holds([11.9, 1.9]));
    assert!(mouth.holds([11.9, 1.9]));
    assert!(!mouth.holds([11.0, 1.0]) && !mouth.holds([9.0, 1.9]));
}

fn edged(drawn: &Shapes, at: Point) -> bool {
    drawn.span.iter().flat_map(|span| &span.edge).any(|edge| {
        edge.line
            .windows(2)
            .any(|s| crate::plane::nearest(at, s[0], s[1]).1 < 0.3)
    })
}

#[test]
fn a_footbridge_has_edges_that_open_at_its_ends_and_none_across_a_joint() {
    let ways = Ways {
        walkways: vec![
            walkway(&[[-30.0, 0.0], [0.0, 0.0]]),
            walkway(&[[0.0, 0.0], [30.0, 0.0]]),
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    assert_eq!(drawn.span.len(), 1);
    assert!(area(&drawn.span[0].shape[0]) > 100.0);
    // Down both sides, straight past the joint, and not across the ends.
    assert!(edged(&drawn, [0.0, 1.65]) && edged(&drawn, [0.0, -1.65]));
    assert!(!edged(&drawn, [0.0, 0.0]));
    assert!(!edged(&drawn, [-30.0, 0.0]) && !edged(&drawn, [30.0, 0.0]));
}

#[test]
fn a_footbridge_under_a_street_bridge_stays_under_it() {
    let ways = Ways {
        decks: vec![crate::Deck {
            street: Street {
                line: vec![[0.0, -60.0], [0.0, 60.0]],
                width: 8.0,
            },
            rank: 2,
            layer: None,
        }],
        walkways: vec![walkway(&[[-40.0, 0.0], [40.0, 0.0]])],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    assert!(drawn.span.iter().all(|span| span.low));
    assert!(!drawn.span.is_empty());
}
