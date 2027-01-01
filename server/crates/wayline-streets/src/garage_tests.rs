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

/// The step of the fade at a place, the wall's being 0.
fn step(drawn: &Shapes, x: f64, y: f64) -> Option<usize> {
    drawn
        .garage_fade
        .iter()
        .position(|shapes| Cutter::new(shapes).holds([x, y]))
}

fn tinted(drawn: &Shapes, x: f64, y: f64) -> bool {
    step(drawn, x, y).is_some()
}

#[test]
fn the_driveway_goes_on_a_short_way_under_the_building_with_a_sign_at_the_wall() {
    let drawn = shapes(&entrance());
    assert_eq!(drawn.garage_sign, [[0.0, 0.0]]);
    assert_eq!(step(&drawn, 0.0, 0.25), Some(0));
    assert_eq!(step(&drawn, 1.9, 4.3), Some(8));
    assert!(!tinted(&drawn, 0.0, -1.0) && !tinted(&drawn, 0.0, 5.5));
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
    // Along the lane, for as far as the fade goes.
    assert!(tinted(&drawn, 0.0, 3.0));
    assert!(!tinted(&drawn, 10.0, 10.0));
}

#[test]
fn a_named_car_park_close_by_keeps_its_own_sign() {
    let mut ways = entrance();
    ways.car_parks = vec![[10.0, 15.0]];
    let drawn = shapes(&ways);
    assert!(drawn.garage_sign.is_empty());
    assert!(tinted(&drawn, 0.0, 4.0));
}

#[test]
fn an_entrance_under_a_bridge_is_not_shown_on_it() {
    let mut ways = entrance();
    ways.decks.push(crate::Deck {
        street: Street {
            line: vec![[-60.0, -3.0], [60.0, -3.0]],
            width: 8.0,
        },
        rank: 3,
        layer: None,
    });
    let drawn = shapes(&ways);
    assert!(drawn.garage_sign.is_empty() && !tinted(&drawn, 0.0, 2.0));
}
