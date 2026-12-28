//! Each test is a fault that was seen on a real street, drawn as simply as it can be.

use crate::{
    Crossing, Line, SIDEWALK, Shape, Shapes, Street, Ways,
    plane::{Cutter, area, intersection},
    shapes,
};

const WIDTH: f64 = 8.0;

fn street(line: &[[f64; 2]]) -> Street {
    Street {
        line: line.to_vec(),
        width: WIDTH,
    }
}
fn total(shapes: &[Shape]) -> f64 {
    shapes.iter().map(area).sum()
}
/// A crossroads with a sidewalk mapped `gap` metres outside each curb.
fn crossroads(gap: f64) -> Ways {
    let (o, far) = (WIDTH / 2.0 + gap, 60.0);
    let corner = |x: f64, y: f64| vec![[x * far, y * o], [x * o, y * o], [x * o, y * far]];
    Ways {
        streets: vec![
            street(&[[-far, 0.0], [far, 0.0]]),
            street(&[[0.0, -far], [0.0, far]]),
        ],
        sidewalks: vec![
            corner(1.0, 1.0),
            corner(-1.0, 1.0),
            corner(1.0, -1.0),
            corner(-1.0, -1.0),
        ],
        ..Ways::default()
    }
}
fn paved(shapes: &Shapes, x: f64, y: f64) -> bool {
    Cutter::new(&shapes.sidewalk).holds([x, y])
}

#[test]
fn a_sidewalk_lies_against_the_curb_wherever_it_was_mapped() {
    for gap in [-1.0, 0.5, 2.0, 5.0] {
        let drawn = shapes(&crossroads(gap));
        for (x, y) in [(30.0, 1.0), (-30.0, 1.0), (30.0, -1.0), (-30.0, -1.0)] {
            let curb = WIDTH / 2.0;
            assert!(paved(&drawn, x, y * (curb + 0.1)), "touches at {gap}");
            assert!(paved(&drawn, x, y * (curb + SIDEWALK - 0.1)), "{gap}");
            assert!(!paved(&drawn, x, y * (curb + SIDEWALK + 0.1)), "{gap}");
        }
    }
}

#[test]
fn all_four_corners_are_round_and_the_same() {
    let drawn = shapes(&crossroads(2.0));
    let road = Cutter::new(&drawn.road);
    let curb = WIDTH / 2.0;
    for (x, y) in [(1.0, 1.0), (1.0, -1.0), (-1.0, 1.0), (-1.0, -1.0)] {
        // The square corner is road, and a rounded sidewalk goes round it.
        assert!(road.holds([x * (curb + 0.5), y * (curb + 0.5)]));
        assert!(paved(&drawn, x * (curb + 2.4), y * (curb + 2.4)));
    }
}

#[test]
fn it_makes_no_difference_how_the_lines_are_cut_or_whether_some_come_twice() {
    let whole = crossroads(2.0);
    let mut cut = Ways::default();
    for s in &whole.streets {
        let [a, b] = [s.line[0], s.line[1]];
        let at = |t: f64| [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        // Two tiles that share a strip, as the basemap's do.
        cut.streets.push(street(&[at(0.55), at(0.0)]));
        cut.streets.push(street(&[at(0.45), at(0.8), at(1.0)]));
    }
    for line in &whole.sidewalks {
        cut.sidewalks.push(line[..2].to_vec());
        cut.sidewalks
            .push(line[1..].iter().rev().copied().collect());
        cut.sidewalks.push(line.clone());
    }
    let (one, other) = (shapes(&whole), shapes(&cut));
    for (a, b) in [(&one.road, &other.road), (&one.sidewalk, &other.sidewalk)] {
        assert!((total(a) - total(b)).abs() < 0.5);
        assert!((total(&intersection(a, b)) - total(a)).abs() < 0.5);
    }
    assert_eq!(one.crossing.len(), other.crossing.len());
}

#[test]
fn nothing_overlaps() {
    let mut ways = crossroads(2.0);
    ways.lanes.push(Street {
        line: vec![[25.0, 0.0], [30.0, 30.0]],
        width: 5.0,
    });
    let drawn = shapes(&ways);
    let all = [&drawn.road, &drawn.sidewalk, &drawn.kerb, &drawn.slope];
    for (i, a) in all.iter().enumerate() {
        assert!(!a.is_empty());
        for b in &all[i + 1..] {
            assert!(total(&intersection(a, b)) < 0.05);
        }
    }
}

#[test]
fn a_lowered_kerb_carries_on_the_lanes_own_sides_at_any_angle() {
    for degrees in [50.0_f64, 65.0, 90.0, 115.0, 130.0] {
        let (sin, cos) = degrees.to_radians().sin_cos();
        let mut ways = crossroads(2.0);
        let line: Line = vec![[30.0, 0.0], [30.0 + 20.0 * cos, 20.0 * sin]];
        ways.lanes.push(Street { line, width: 5.0 });
        let drawn = shapes(&ways);
        assert_eq!(drawn.kerb.len(), 1, "{degrees}");
        for [x, y] in drawn.kerb.iter().flatten().flatten() {
            // How far each corner of the deck is from the lane's middle line.
            let off = ((x - 30.0) * sin - y * cos).abs();
            assert!((off - 2.5).abs() < 0.1, "{degrees}: {off}");
        }
        let across = 5.0 / sin * SIDEWALK;
        assert!((total(&drawn.kerb) - across).abs() < 0.4, "{degrees}");
    }
}

#[test]
fn a_sidewalk_runs_on_past_a_lane_and_the_lane_does_not_cut_it() {
    let mut ways = crossroads(2.0);
    ways.lanes.push(Street {
        line: vec![[30.0, 0.0], [30.0, 30.0]],
        width: 5.0,
    });
    let (with, without) = (shapes(&ways), shapes(&crossroads(2.0)));
    let ground = total(&with.sidewalk) + total(&with.kerb) + total(&with.slope);
    assert!((ground - total(&without.sidewalk)).abs() < 0.1);
}

#[test]
fn a_crosswalk_mapped_twice_is_drawn_once_from_curb_to_curb() {
    let mut ways = crossroads(2.0);
    for x in [12.0, 13.5] {
        ways.crossings.push(Crossing {
            line: vec![[x, -7.0], [x, 0.0], [x, 6.0]],
            style: None,
        });
    }
    let drawn = shapes(&ways);
    let there: Vec<_> = drawn
        .crossing
        .iter()
        .filter(|c| c.line[0][0] > 9.0 && c.line[0][1].abs() < 5.0)
        .collect();
    assert_eq!(there.len(), 1);
    for [_, y] in &there[0].line {
        assert!(y.abs() < WIDTH / 2.0 && y.abs() > WIDTH / 2.0 - 1.0);
    }
}

#[test]
fn an_unmarked_crossing_paints_nothing() {
    let mut ways = crossroads(2.0);
    let line = vec![[20.0, -7.0], [20.0, 7.0]];
    let before = shapes(&ways).crossing.len();
    ways.crossings.push(Crossing {
        line,
        style: Some("none".into()),
    });
    assert_eq!(shapes(&ways).crossing.len(), before);
}

#[test]
fn a_street_without_a_sidewalk_gets_none() {
    let mut ways = crossroads(2.0);
    ways.sidewalks.clear();
    let drawn = shapes(&ways);
    assert!(drawn.sidewalk.is_empty() && drawn.joint.is_empty() && drawn.edge.is_empty());
    assert!(!drawn.road.is_empty());
}

#[test]
fn a_dead_end_does_not_get_a_sidewalk_round_its_end() {
    let ways = Ways {
        streets: vec![street(&[[0.0, 0.0], [50.0, 0.0]])],
        sidewalks: vec![
            vec![[0.0, 6.0], [50.0, 6.0]],
            vec![[0.0, -6.0], [50.0, -6.0]],
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    assert!(paved(&drawn, 40.0, 5.0) && paved(&drawn, 40.0, -5.0));
    assert!(!paved(&drawn, 51.0, 0.0));
}

#[test]
fn a_divided_road_keeps_its_median() {
    let ways = Ways {
        streets: vec![
            street(&[[-60.0, 7.0], [60.0, 7.0]]),
            street(&[[-60.0, -7.0], [60.0, -7.0]]),
            street(&[[0.0, -60.0], [0.0, 60.0]]),
        ],
        ..Ways::default()
    };
    let road = Cutter::new(&shapes(&ways).road);
    assert!(!road.holds([30.0, 0.0]) && road.holds([0.0, 0.0]));
}
