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

/// A quiet street bending between two lawns, as mapped: Dr. Carpenter Circle NW, Calgary.
#[test]
fn a_bend_between_lawns_takes_its_edges_from_them() {
    let north = vec![
        [19.4, 11.1],
        [12.9, 7.5],
        [11.9, 7.9],
        [11.2, 7.5],
        [10.6, 6.4],
        [1.4, 3.0],
        [-6.5, 1.0],
        [-15.5, -0.2],
        [-20.2, -0.3],
        [-26.7, 0.4],
        [-31.6, 1.3],
        [-37.0, 3.2],
        [-42.9, 6.0],
        [-63.7, 18.8],
    ];
    let south = vec![
        [-63.7, 9.4],
        [-45.7, -1.7],
        [-39.3, -4.1],
        [-32.2, -5.8],
        [-25.2, -6.9],
        [-17.9, -6.7],
        [-9.6, -5.8],
        [2.0, -3.2],
        [8.9, -0.9],
        [19.2, 3.6],
        [30.7, 11.1],
    ];
    let line = vec![
        [-62.4, 13.9],
        [-45.3, 3.6],
        [-34.0, -1.5],
        [-23.3, -3.2],
        [-12.3, -3.2],
        [0.1, -1.1],
        [12.9, 3.4],
        [27.5, 10.9],
    ];
    let ways = Ways {
        streets: vec![Street { line, width: 13.5 }],
        grass: vec![north, south],
        ..Ways::default()
    };
    let road = shapes(&ways).road;
    let road = Cutter::new(&road);
    // Along the middle of the bend, the road ends where each lawn begins.
    for (x, lawn_north, lawn_south) in [(-20.2, -0.3, -6.6), (-6.5, 1.0, -5.1), (1.4, 3.0, -3.4)] {
        for (lawn, way) in [(lawn_north, -1.0), (lawn_south, 1.0)] {
            assert!(road.holds([x, lawn + way * 0.6]), "{x} short of {lawn}");
            assert!(!road.holds([x, lawn - way * 0.8]), "{x} over {lawn}");
        }
    }
}
