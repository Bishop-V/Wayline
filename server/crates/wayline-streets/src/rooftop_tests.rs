//! A parkade with stairs on its roof, and footbridges that lead somewhere.

use crate::{Line, Styled, Ways, rooftop::leading};

fn square(west: f64, south: f64, side: f64) -> Line {
    let (east, north) = (west + side, south + side);
    vec![[west, south], [east, south], [east, north], [west, north]]
}

/// What is left of these paths beside two buildings, one at the middle and one 60 m east of it.
fn left(paths: &[&[[f64; 2]]]) -> Vec<Line> {
    let ways = Ways {
        buildings: vec![square(-20.0, -20.0, 40.0), square(40.0, -20.0, 40.0)],
        walkways: paths
            .iter()
            .map(|line| Styled {
                of: line.to_vec(),
                style: Some("steps".to_owned()),
            })
            .collect(),
        ..Ways::default()
    };
    leading(&ways).into_iter().map(|path| path.of).collect()
}

#[test]
fn stairs_that_stay_in_one_building_are_not_drawn() {
    assert!(left(&[&[[0.0, 0.0], [3.0, 0.0]], &[[3.0, 0.0], [3.0, 3.0]]]).is_empty());
}

#[test]
fn a_footbridge_and_a_skywalk_stay() {
    let footbridge: &[[f64; 2]] = &[[0.0, -40.0], [0.0, 40.0]];
    let skywalk: &[[f64; 2]] = &[[10.0, 0.0], [50.0, 0.0]];
    assert_eq!(left(&[footbridge, skywalk]).len(), 2);
}

#[test]
fn a_stub_off_a_footbridge_into_a_building_goes_and_the_bridge_stays() {
    let footbridge: &[[f64; 2]] = &[[0.0, -40.0], [0.0, 40.0]];
    let stub: &[[f64; 2]] = &[[0.0, 5.0], [6.0, 5.0]];
    assert_eq!(left(&[footbridge, stub]), [footbridge.to_vec()]);
}
