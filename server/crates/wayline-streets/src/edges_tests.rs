//! Road edges from mapped grass and sidewalks.

use crate::{Line, Street, Walk, Ways, plane::Cutter, shapes};

/// A street 10 metres wide, east to west.
fn street() -> Ways {
    Ways {
        streets: vec![Street {
            line: vec![[-60.0, 0.0], [60.0, 0.0]],
            width: 10.0,
        }],
        ..Ways::default()
    }
}

/// A line beside it from `from` to `to` metres east, `out` metres north of its middle.
fn beside(from: f64, to: f64, out: f64) -> Line {
    vec![[from, out], [to, out]]
}

/// How far the road goes north of its middle, at `x` metres east.
fn north(ways: &Ways, x: f64) -> f64 {
    let road = shapes(ways).road;
    let road = Cutter::new(&road);
    let steps = (0..200).map(|i| f64::from(i) * 0.05);
    steps
        .take_while(|y| road.holds([x, *y]))
        .last()
        .unwrap_or_default()
}

fn about(found: f64, expected: f64) {
    assert!((found - expected).abs() < 0.1, "{found} is not {expected}");
}

#[test]
fn a_side_follows_the_grass_beside_it_and_the_other_keeps_its_width() {
    for (grass, edge) in [(4.0, 4.0), (6.5, 6.5)] {
        let mut ways = street();
        ways.grass.push(beside(-60.0, 60.0, grass));
        about(north(&ways, 0.0), edge);
        let road = shapes(&ways).road;
        let road = Cutter::new(&road);
        assert!(road.holds([0.0, -4.9]) && !road.holds([0.0, -5.1]));
    }
}

#[test]
fn a_sidewalk_counts_by_its_near_side() {
    let mut ways = street();
    ways.sidewalks.push(Walk {
        line: beside(-60.0, 60.0, 6.6),
        surface: None,
    });
    about(north(&ways, 0.0), 5.35);
}

#[test]
fn a_sidewalk_further_out_leaves_the_road_its_width() {
    let mut ways = street();
    ways.sidewalks.push(Walk {
        line: beside(-60.0, 60.0, 7.5),
        surface: None,
    });
    // Grass behind a sidewalk is not the road's edge either.
    ways.grass.push(beside(-60.0, 60.0, 9.0));
    about(north(&ways, 0.0), 5.0);
}

#[test]
fn what_doesnt_run_along_the_road_for_a_stretch_changes_nothing() {
    for grass in [
        // Too far, too near, too short, and across.
        beside(-60.0, 60.0, 12.0),
        beside(-60.0, 60.0, 1.0),
        beside(-4.0, 4.0, 6.0),
        vec![[0.0, 2.0], [0.0, 20.0]],
    ] {
        let mut ways = street();
        ways.grass.push(grass);
        about(north(&ways, 0.0), 5.0);
    }
}

#[test]
fn an_edge_starts_to_count_along_a_slant() {
    let mut ways = street();
    ways.grass.push(beside(0.0, 60.0, 6.5));
    about(north(&ways, -20.0), 5.0);
    about(north(&ways, -3.0), 5.0);
    let near = north(&ways, 3.0);
    assert!(near > 5.2 && near < 6.3, "{near}");
    about(north(&ways, 20.0), 6.5);
}

#[test]
fn a_junction_keeps_its_set_width() {
    let mut ways = street();
    ways.streets.push(Street {
        line: vec![[0.0, 0.0], [0.0, 60.0]],
        width: 10.0,
    });
    ways.grass.push(beside(-60.0, 60.0, -4.0));
    let road = shapes(&ways).road;
    let road = Cutter::new(&road);
    assert!(road.holds([0.0, -4.8]) && road.holds([9.0, -4.8]));
    assert!(!road.holds([30.0, -4.8]));
}

#[test]
fn a_notch_in_an_edge_leaves_the_road_edge_even() {
    let mut ways = street();
    for (from, to) in [(-60.0, -3.0), (3.0, 60.0)] {
        ways.grass.push(beside(from, to, 6.5));
    }
    about(north(&ways, 0.0), 6.5);
}
