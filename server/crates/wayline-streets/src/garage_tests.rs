//! A garage entrance in a building's wall, drawn as simply as it can be.

use crate::{Garage, Shapes, Street, Ways, plane::Cutter, shapes};

/// A building north of y = 0, with a driveway from the south up to its wall.
fn entrance() -> Ways {
    Ways {
        lanes: vec![Street {
            line: vec![[0.0, -30.0], [0.0, 0.0]],
            width: 4.0,
        }],
        buildings: vec![vec![[-20.0, 0.0], [20.0, 0.0], [20.0, 30.0], [-20.0, 30.0]]],
        garages: vec![Garage {
            at: [0.0, 0.0],
            towards: vec![[0.0, -30.0]],
        }],
        ..Ways::default()
    }
}

fn tinted(drawn: &Shapes, x: f64, y: f64) -> bool {
    Cutter::new(&drawn.passage).holds([x, y])
}

#[test]
fn the_driveway_goes_on_a_short_way_under_the_building_with_a_sign_at_the_wall() {
    let drawn = shapes(&entrance());
    assert_eq!(drawn.garage_sign, [[0.0, 0.0]]);
    assert!(tinted(&drawn, 0.0, 4.0) && tinted(&drawn, 1.9, 7.0));
    assert!(!tinted(&drawn, 0.0, -1.0) && !tinted(&drawn, 0.0, 10.0));
    assert_eq!(drawn.garage_side.len(), 2);
}

#[test]
fn a_lane_past_the_wall_is_followed_and_stays_inside_the_building() {
    let mut ways = entrance();
    ways.tunnel_lanes = vec![Street {
        line: vec![[0.0, 0.0], [0.0, 10.0], [40.0, 10.0]],
        width: 4.0,
    }];
    ways.garages[0].towards.push([0.0, 10.0]);
    let drawn = shapes(&ways);
    assert!(tinted(&drawn, 10.0, 10.0));
    assert!(!tinted(&drawn, 22.0, 10.0));
}

#[test]
fn a_named_car_park_close_by_keeps_its_own_sign() {
    let mut ways = entrance();
    ways.car_parks = vec![[10.0, 15.0]];
    let drawn = shapes(&ways);
    assert!(drawn.garage_sign.is_empty());
    assert!(tinted(&drawn, 0.0, 4.0));
}
