//! Each test is a fault that was seen on a real street, drawn as simply as it can be.

use crate::{
    Area, Bridge, Crossing, Deck, Edge, Kerb, Line, Point, SIDEWALK, Shape, Shapes, Street, Styled,
    Walk, Ways,
    bends::Bends,
    plane::{Cutter, area, intersection, nearest, ring_area, sub},
    shapes,
};

const WIDTH: f64 = 8.0;

fn street(line: &[[f64; 2]]) -> Street {
    Street {
        line: line.to_vec(),
        width: WIDTH,
    }
}
fn walk(line: &[[f64; 2]]) -> Walk {
    Walk {
        line: line.to_vec(),
        surface: None,
    }
}
fn bridge(line: &[[f64; 2]], rank: u8) -> Deck {
    Deck {
        street: street(line),
        rank,
        layer: None,
    }
}
/// Every sidewalk, whatever it is made of.
fn walks(shapes: &Shapes) -> Vec<Shape> {
    shapes.sidewalk.iter().flat_map(|s| s.of.clone()).collect()
}
fn total(shapes: &[Shape]) -> f64 {
    shapes.iter().map(area).sum()
}
/// A crossroads with a sidewalk mapped `gap` metres outside each curb.
fn crossroads(gap: f64) -> Ways {
    let (o, far) = (WIDTH / 2.0 + gap, 60.0);
    let corner = |x: f64, y: f64| walk(&[[x * far, y * o], [x * o, y * o], [x * o, y * far]]);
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
    Cutter::new(&walks(shapes)).holds([x, y])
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
    for Walk { line, .. } in &whole.sidewalks {
        let back: Line = line[1..].iter().rev().copied().collect();
        cut.sidewalks.push(walk(&line[..2]));
        cut.sidewalks.push(walk(&back));
        cut.sidewalks.push(walk(line));
    }
    let (one, other) = (shapes(&whole), shapes(&cut));
    for (a, b) in [(&one.road, &other.road), (&walks(&one), &walks(&other))] {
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
    let all = [&drawn.road, &walks(&drawn), &drawn.kerb, &drawn.slope];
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
fn a_lowered_kerb_has_a_slanted_line_down_each_side_and_slabs_across() {
    let mut ways = crossroads(2.0);
    ways.lanes.push(Street {
        line: vec![[30.0, 0.0], [30.0, 30.0]],
        width: 5.0,
    });
    let drawn = shapes(&ways);
    let wings = drawn.joint.iter().filter(|j| j.style.is_some());
    let mut run: Vec<f64> = wings.map(|j| (j.of[0][0] - j.of[1][0]).abs()).collect();
    run.sort_by(f64::total_cmp);
    // One between two slabs, and one along each slope.
    assert_eq!(run.len(), 3, "{run:?}");
    assert!(run[0] < 0.05 && run[1] > 0.6 && run[2] > 0.6, "{run:?}");
}

#[test]
fn a_sidewalk_runs_on_past_a_lane_and_the_lane_does_not_cut_it() {
    let mut ways = crossroads(2.0);
    ways.lanes.push(Street {
        line: vec![[30.0, 0.0], [30.0, 30.0]],
        width: 5.0,
    });
    let (with, without) = (shapes(&ways), shapes(&crossroads(2.0)));
    let ground = total(&walks(&with)) + total(&with.kerb) + total(&with.slope);
    assert!((ground - total(&walks(&without))).abs() < 0.1);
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
fn a_crosswalk_over_a_street_mapped_as_two_is_one_but_for_an_island() {
    // The two ways of a street, whose roadbeds touch or leave an island between them.
    for (apart, count) in [(WIDTH - 0.5, 1), (WIDTH + 6.0, 2)] {
        let y = apart / 2.0;
        let ways = Ways {
            streets: vec![
                street(&[[-60.0, y], [60.0, y]]),
                street(&[[60.0, -y], [-60.0, -y]]),
            ],
            // Each mapped short of the other, as the data build makes them.
            crossings: [y, -y]
                .map(|y| Crossing {
                    line: vec![[0.0, y - 2.5], [0.3, y + 2.5]],
                    style: Some("lines".into()),
                })
                .to_vec(),
            ..Ways::default()
        };
        let drawn = shapes(&ways).crossing;
        assert_eq!(drawn.len(), count, "{apart}");
        if count == 1 {
            for [_, end] in &drawn[0].line {
                let curb = y + WIDTH / 2.0;
                assert!((end.abs() - curb).abs() < 1.0, "{end} of {curb}");
            }
        }
    }
}

#[test]
fn no_shadow_folds_over_itself_at_the_tip_of_a_gap() {
    // Down one side of a gap 2 m wide, round its tip, and back up, with the bridge on the left.
    let tip = (0..=8).map(|i| {
        let turn = f64::from(i) * std::f64::consts::PI / 8.0;
        [-turn.cos(), turn.sin()]
    });
    let mut line: Line = vec![[-1.0, -20.0]];
    line.extend(tip);
    line.push([1.0, -20.0]);
    let edge = Edge {
        line,
        fades: [5.0, 0.0],
    };
    let shade = crate::shade::shaded(&edge);
    assert_eq!(shade.len(), 2);
    assert_eq!(shade[0].fades, [5.0, 0.0]);
    for [_, y] in shade.iter().flat_map(|part| &part.line) {
        assert!(*y < 0.6, "{y}");
    }
    // Round the outside of the same bend it lies flat.
    let outside = Edge {
        line: edge.line.iter().rev().copied().collect(),
        fades: [0.0, 0.0],
    };
    assert_eq!(crate::shade::shaded(&outside).len(), 1);
}

#[test]
fn a_square_is_paved_up_to_the_sidewalk_beside_it() {
    let curb = WIDTH / 2.0 + SIDEWALK;
    // Its corner is cut off, and its sides stop a little short of the sidewalk.
    let (near, far) = (curb + 1.0, 30.0);
    let outline = vec![
        [near + 5.0, near],
        [far, near],
        [far, far],
        [near, far],
        [near, near + 5.0],
    ];
    let mut ways = crossroads(2.0);
    ways.squares.push(Styled {
        of: vec![outline],
        style: Some("brick".into()),
    });
    let drawn = shapes(&ways);
    assert_eq!(drawn.square.len(), 1);
    let square = Cutter::new(&drawn.square[0].of);
    for place in [
        [20.0, curb + 0.2],
        [curb + 0.2, 20.0],
        [near + 1.5, near + 1.5],
        [20.0, 20.0],
        [far - 0.2, 15.0],
    ] {
        assert!(square.holds(place), "{place:?}");
    }
    // Not over the sidewalk, nor beyond its other sides.
    for place in [[20.0, curb - 0.2], [far + 0.3, 15.0], [15.0, far + 0.3]] {
        assert!(!square.holds(place), "{place:?}");
    }
    assert!(total(&intersection(&drawn.square[0].of, &walks(&drawn))) < 0.05);
}

#[test]
fn an_unmarked_crossing_is_shown_and_nothing_is_built_for_it() {
    let mut ways = crossroads(2.0);
    let before = shapes(&ways);
    ways.crossings.push(Crossing {
        line: vec![[20.0, -7.0], [20.0, 7.0]],
        style: Some("none".into()),
    });
    let after = shapes(&ways);
    assert_eq!(after.crossing.len(), before.crossing.len() + 1);
    assert_eq!(total(&after.kerb), total(&before.kerb));
}

#[test]
fn a_corner_that_a_crosswalk_lands_on_is_paved_all_round() {
    let mut ways = crossroads(2.0);
    // One block's sidewalks stop well short of its corner, too far for either to be carried on.
    ways.sidewalks[0] = walk(&[[60.0, 6.0], [20.0, 6.0]]);
    ways.sidewalks.push(walk(&[[6.0, 60.0], [6.0, 28.0]]));
    let corner = |ways: &Ways| {
        let drawn = shapes(ways);
        [(4.5, 20.0), (15.0, 4.5)].map(|(x, y)| paved(&drawn, x, y))
    };
    assert_eq!(corner(&ways), [false, false]);
    ways.sidewalks.push(walk(&[[9.0, 12.0], [10.0, 13.0]]));
    ways.crossings.push(Crossing {
        line: vec![[-9.0, 12.0], [9.0, 12.0]],
        style: None,
    });
    assert_eq!(corner(&ways), [true, true]);
}

#[test]
fn every_crosswalk_on_a_paved_corner_has_its_ramp() {
    let mut ways = crossroads(2.0);
    ways.sidewalks[0] = walk(&[[60.0, 6.0], [20.0, 6.0]]);
    ways.sidewalks.push(walk(&[[6.0, 60.0], [6.0, 29.0]]));
    // Two crosswalks land on the corner, both further from a sidewalk than one is carried.
    for y in [11.0, 14.0] {
        ways.sidewalks.push(walk(&[[9.0, y], [10.0, y + 1.0]]));
        ways.crossings.push(Crossing {
            line: vec![[-9.0, y], [9.0, y]],
            style: None,
        });
    }
    let kerbs = Cutter::new(&shapes(&ways).kerb);
    assert!(kerbs.holds([4.5, 11.0]) && kerbs.holds([4.5, 14.0]));
}

#[test]
fn an_island_that_two_crosswalks_come_to_is_paved_all_over() {
    // Four streets round an island fourteen metres square.
    let side = 11.0;
    let mut ways = Ways {
        streets: vec![
            street(&[[-side, -side], [side, -side]]),
            street(&[[side, -side], [side, side]]),
            street(&[[side, side], [-side, side]]),
            street(&[[-side, side], [-side, -side]]),
        ],
        ..Ways::default()
    };
    let crosswalk = |line: [[f64; 2]; 2]| Crossing {
        line: line.to_vec(),
        style: None,
    };
    ways.crossings.push(crosswalk([[0.0, -18.0], [0.0, -7.0]]));
    assert!(!paved(&shapes(&ways), 0.0, 0.0));
    ways.crossings.push(crosswalk([[18.0, 0.0], [7.0, 0.0]]));
    let drawn = shapes(&ways);
    assert!(paved(&drawn, 0.0, 0.0));
    // With a lowered kerb where each comes to it.
    let kerbs = Cutter::new(&drawn.kerb);
    assert!(kerbs.holds([0.0, -6.8]) && kerbs.holds([6.8, 0.0]));
}

#[test]
fn a_street_without_a_sidewalk_gets_none() {
    let mut ways = crossroads(2.0);
    ways.sidewalks.clear();
    let drawn = shapes(&ways);
    assert!(walks(&drawn).is_empty() && drawn.joint.is_empty() && drawn.edge.is_empty());
    assert!(!drawn.road.is_empty());
}

#[test]
fn a_lane_in_a_loop_is_not_cut_where_another_meets_it() {
    let lane = |line: &[Point]| Street {
        line: line.to_vec(),
        width: 4.0,
    };
    let ring = [
        [0.0, 0.0],
        [30.0, 0.0],
        [30.0, 30.0],
        [0.0, 30.0],
        [0.0, 5.0],
        [0.0, 0.0],
    ];
    let (lanes, _) = super::ended(&Ways {
        lanes: vec![lane(&ring), lane(&[[-30.0, 5.0], [0.0, 5.0]])],
        ..Ways::default()
    });
    assert!(lanes.iter().any(|lane| lane.line.len() == ring.len()));
}

#[test]
fn a_lane_mapped_a_little_past_the_one_it_meets_ends_there() {
    let lane = |line: &[Point]| Street {
        line: line.to_vec(),
        width: 4.0,
    };
    let drawn = shapes(&Ways {
        lanes: vec![
            lane(&[[-30.0, 0.0], [0.0, 0.0], [4.0, 0.0]]),
            lane(&[[0.0, -30.0], [0.0, 0.0], [0.0, 30.0]]),
        ],
        ..Ways::default()
    });
    let east = drawn.lane.iter().flatten().flatten().map(|p| p[0]);
    assert!(east.fold(f64::MIN, f64::max) < 2.5);
}

#[test]
fn a_lane_at_the_closing_side_of_a_building_stays_square() {
    let (_, rounds) = super::ended(&Ways {
        lanes: vec![Street {
            line: vec![[-20.0, 0.0], [0.0, 0.0]],
            width: 4.0,
        }],
        // The side the lane comes to is the one from the last point back to the first.
        buildings: vec![vec![[1.0, 8.0], [9.0, 8.0], [9.0, -8.0], [1.0, -8.0]]],
        ..Ways::default()
    });
    // Only the far end, out in the open, is round.
    assert_eq!(rounds.len(), 1);
}

#[test]
fn a_dead_end_does_not_get_a_sidewalk_round_its_end() {
    let ways = Ways {
        streets: vec![street(&[[0.0, 0.0], [50.0, 0.0]])],
        sidewalks: vec![
            walk(&[[0.0, 6.0], [50.0, 6.0]]),
            walk(&[[0.0, -6.0], [50.0, -6.0]]),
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

/// A street east with a sidewalk on both sides, that leaves the ground at 0.
fn street_to(line: &[[f64; 2]]) -> Ways {
    Ways {
        streets: vec![street(&[[-60.0, 0.0], [0.0, 0.0]])],
        sidewalks: [6.0, -6.0].map(|y| walk(&[[-60.0, y], [60.0, y]])).into(),
        decks: vec![bridge(line, 1)],
        ..Ways::default()
    }
}

#[test]
fn a_sidewalk_does_not_run_across_the_start_of_a_bridge() {
    let on = [[0.0, 0.0], [60.0, 0.0]];
    let over = street_to(&on);
    let under = Ways {
        tunnels: vec![street(&on)],
        decks: Vec::new(),
        ..over.clone()
    };
    for ways in [&over, &under] {
        let drawn = shapes(ways);
        assert!(paved(&drawn, -10.0, 5.0) && paved(&drawn, -10.0, -5.0));
        for y in [-3.0, 0.0, 3.0] {
            assert!(!paved(&drawn, 0.5, y) && !paved(&drawn, 11.0, y));
        }
    }
    // The ground goes on over a tunnel.
    assert!(!Cutter::new(&shapes(&under).road).holds([5.0, 0.0]));
}

#[test]
fn a_corner_with_a_bridge_is_as_round_as_any() {
    let mut ways = crossroads(2.0);
    ways.streets[1] = street(&[[0.0, -60.0], [0.0, 0.0]]);
    ways.decks.push(bridge(&[[0.0, 0.0], [0.0, 60.0]], 1));
    let (drawn, curb) = (shapes(&ways), WIDTH / 2.0);
    let road = Cutter::new(&drawn.road);
    for x in [-1.0, 1.0] {
        assert!(road.holds([x * (curb + 0.5), curb + 0.5]));
        assert!(!paved(&drawn, x, curb + 1.0));
        assert!(paved(&drawn, x * 30.0, curb + 1.0));
    }
}

#[test]
fn a_bridge_over_a_street_changes_nothing_on_the_ground() {
    let mut ways = crossroads(2.0);
    let before = shapes(&ways);
    ways.decks.push(bridge(&[[-60.0, -50.0], [60.0, 40.0]], 3));
    let after = shapes(&ways);
    assert!((total(&before.road) - total(&after.road)).abs() < 0.01);
    assert!((total(&walks(&before)) - total(&walks(&after))).abs() < 0.01);
    assert_eq!(after.bridge.len(), 1);
}

fn pieces(bridge: &Bridge) -> Vec<(Line, u8)> {
    let edges = bridge.edge.iter();
    edges.flat_map(|edge| edge.pieces(0.05)).collect()
}

/// Whether a bridge has a whole edge that passes `at` metres along `axis`, on the side where the
/// other one is more than nothing.
fn edged(bridge: &Bridge, axis: usize, at: f64) -> bool {
    let pieces = pieces(bridge);
    let whole = pieces.iter().filter(|(_, faded)| *faded == 0);
    let mut steps = whole.flat_map(|(line, _)| line.windows(2));
    steps.any(|s| {
        let past = |p: [f64; 2]| p[axis] > at && p[1 - axis] > 0.0;
        past(s[0]) != past(s[1]) && s[0][1 - axis] > 0.0 && s[1][1 - axis] > 0.0
    })
}

#[test]
fn two_bridges_that_cross_stay_two_and_the_edges_of_both_are_whole() {
    for (ranks, layers, upper) in [
        ([1, 3], [None, None], 1),
        ([3, 1], [None, None], 0),
        ([3, 1], [Some(1), Some(2)], 1),
    ] {
        let mut decks = [
            bridge(&[[-50.0, 0.0], [50.0, 0.0]], ranks[0]),
            bridge(&[[0.0, -50.0], [0.0, 50.0]], ranks[1]),
        ];
        decks[0].layer = layers[0];
        decks[1].layer = layers[1];
        let drawn = shapes(&Ways {
            decks: decks.into(),
            ..Ways::default()
        });
        let [low, high] = &drawn.bridge[..] else {
            panic!("two bridges");
        };
        assert_eq!((low.level, high.level), (0, 1));
        assert!(edged(high, upper, 0.0) && edged(high, upper, 20.0));
        assert!(edged(low, 1 - upper, 0.0) && edged(low, 1 - upper, 20.0));
    }
}

#[test]
fn the_edge_of_a_bridge_fades_out_where_it_comes_down() {
    let ways = Ways {
        streets: vec![
            street(&[[-60.0, 0.0], [-25.0, 0.0]]),
            street(&[[0.0, -50.0], [0.0, 50.0]]),
        ],
        // In two pieces, as from two tiles.
        decks: vec![
            bridge(&[[-25.0, 0.0], [2.0, 0.0]], 1),
            bridge(&[[60.0, 0.0], [-1.0, 0.0]], 1),
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    assert_eq!(drawn.bridge.len(), 1);
    let bridge = &drawn.bridge[0];
    assert!(edged(bridge, 0, 0.0));
    assert!(edged(bridge, 0, 59.0) && !edged(bridge, 0, -20.0));
    let pieces = pieces(bridge);
    // Little by little: every step is there, and none is long enough to see.
    for step in 1..=crate::deck::STEPS {
        let long = |line: &Line| {
            line.windows(2)
                .map(|s| (s[1][0] - s[0][0]).abs())
                .sum::<f64>()
        };
        let mut parts = pieces.iter().filter(|(_, faded)| *faded == step);
        assert!(parts.any(|(line, _)| long(line) < 1.5), "no step {step}");
    }
}

#[test]
fn the_pieces_of_a_fading_edge_seldom_turn() {
    let mut turns = 0;
    for lean in 0..30 {
        let edge = Edge {
            line: vec![[0.0, 0.0], [90.0, 1.7 * f64::from(lean)]],
            fades: [14.0, 14.0],
        };
        let pieces = edge.pieces(0.05);
        assert_eq!(pieces.len(), 33);
        let strides = pieces[..16].iter().map(|(line, _)| sub(line[1], line[0]));
        let strides: Vec<Point> = strides.collect();
        let same = |a: Point, b: Point| (a[0] - b[0]).abs() + (a[1] - b[1]).abs() < 0.01;
        turns += strides.windows(2).filter(|s| !same(s[0], s[1])).count();
        // Nothing is left out between them.
        assert!(pieces[..16].windows(2).all(|s| s[0].0[1] == s[1].0[0]));
    }
    // Cut evenly, nearly all of the 450 places between two pieces would have a turn.
    assert!(turns < 45, "{turns}");
}

fn walkway(line: &[Point]) -> Styled<Line> {
    Styled {
        of: line.to_vec(),
        style: Some("cycleway".to_owned()),
    }
}
fn area_of(outline: &[Point]) -> Area {
    Area {
        // Clockwise, as in the tiles.
        shape: vec![outline.iter().rev().copied().collect()],
        ..Area::default()
    }
}

/// A bridge over a street, with a footpath along it.
fn bridge_with_a_footpath(area: [Point; 4]) -> Ways {
    Ways {
        streets: vec![
            street(&[[-120.0, 0.0], [-60.0, 0.0]]),
            street(&[[60.0, 0.0], [120.0, 0.0]]),
            street(&[[0.0, -50.0], [0.0, 50.0]]),
        ],
        decks: vec![bridge(&[[-60.0, 0.0], [60.0, 0.0]], 1)],
        walkways: vec![walkway(&[[-60.0, 7.0], [60.0, 7.0]])],
        areas: vec![area_of(&area)],
        ..Ways::default()
    }
}

#[test]
fn a_whole_bridge_has_the_edges_and_not_the_street_on_it() {
    let outline = [[-60.0, -5.0], [60.0, -5.0], [60.0, 9.0], [-60.0, 9.0]];
    let drawn = shapes(&bridge_with_a_footpath(outline));
    assert!(drawn.bridge.len() == 1 && drawn.bridge[0].edge.is_empty());
    let [span] = &drawn.span[..] else {
        panic!("one whole bridge");
    };
    assert!((total(&span.shape) - 120.0 * 14.0).abs() < 5.0);
    // One edge down each side, beyond the footpath, that fades out where the bridge comes down.
    assert_eq!(span.edge.len(), 2);
    for Edge { line, fades } in &span.edge {
        assert!(
            line.iter()
                .all(|p| (p[1] + 5.0).abs() < 0.2 || (p[1] - 9.0).abs() < 0.2)
        );
        assert!(line.iter().all(|p| p[0].abs() < 58.0) && fades.iter().all(|fade| *fade > 10.0));
    }
}

#[test]
fn a_path_bridge_passes_under_a_street_bridge_and_joins_it_further_on() {
    let outline = [[-60.0, -5.0], [60.0, -5.0], [60.0, 9.0], [-60.0, 9.0]];
    let mut ways = bridge_with_a_footpath(outline);
    // It goes under at 20, turns, and comes up to the side at 40.
    ways.areas.push(area_of(&[
        [18.0, -40.0],
        [22.0, -40.0],
        [22.0, 26.0],
        [38.0, 26.0],
        [38.0, 9.0],
        [42.0, 9.0],
        [42.0, 30.0],
        [18.0, 30.0],
    ]));
    ways.walkways.push(walkway(&[
        [20.0, -40.0],
        [20.0, 28.0],
        [40.0, 28.0],
        [40.0, 7.0],
    ]));
    let drawn = shapes(&ways);
    let [low, high] = &drawn.span[..] else {
        panic!("two bridges");
    };
    assert!(low.low && !high.low);
    // The path is on the lower one until it is on the side of the other, also where that covers it.
    let shows = |p: Point, low: bool| {
        let on_top = drawn.walkway.iter().filter(|path| path.low == low);
        let mut paths = on_top.flat_map(|path| path.line.windows(2));
        paths.any(|s| crate::plane::nearest(p, s[0], s[1]).1 < 0.1)
    };
    for p in [[20.0, -20.0], [20.0, 2.0], [20.0, 20.0], [40.0, 20.0]] {
        assert!(shows(p, true) && !shows(p, false), "{p:?}");
    }
    assert!(shows([40.0, 8.0], false) && !shows([40.0, 8.0], true));
    // The upper one has its edge over the path, and is open where the path joins it.
    let edge = |p: Point| {
        let mut edges = high.edge.iter().flat_map(|edge| edge.line.windows(2));
        edges.any(|s| crate::plane::nearest(p, s[0], s[1]).1 < 0.3)
    };
    assert!(edge([20.0, 9.0]) && edge([20.0, -5.0]) && !edge([40.0, 9.0]));
}

#[test]
fn the_edge_goes_round_a_street_and_sidewalk_wider_than_the_outline() {
    // Both parts are narrower than the street, and it is more than a little on each.
    let mut ways = bridge_with_a_footpath([[-60.0, -2.0], [0.0, -2.0], [0.0, 9.0], [-60.0, 9.0]]);
    ways.walkways[0] = Styled {
        of: vec![[-60.0, 8.0], [60.0, 8.0]],
        style: Some("sidewalk".to_owned()),
    };
    ways.areas.push(area_of(&[
        [0.0, -2.0],
        [60.0, -2.0],
        [60.0, 9.0],
        [0.0, 9.0],
    ]));
    let drawn = shapes(&ways);
    let [span] = &drawn.span[..] else {
        panic!("one whole bridge");
    };
    // Outside the sidewalk's band too, which is wider than the outline there.
    let mut points = span.edge.iter().flat_map(|edge| &edge.line);
    assert!(points.all(|p| p[1] < -WIDTH / 2.0 || p[1] > 9.4));
}

#[test]
fn a_square_under_a_bridge_is_no_bridge() {
    let square = [[-20.0, -30.0], [20.0, -30.0], [20.0, 30.0], [-20.0, 30.0]];
    let drawn = shapes(&bridge_with_a_footpath(square));
    assert!(drawn.span.is_empty() && !drawn.bridge[0].edge.is_empty());
}

#[test]
fn bridges_that_share_a_point_are_one() {
    let ways = Ways {
        decks: vec![
            bridge(&[[-50.0, 0.0], [0.0, 0.0], [50.0, 0.0]], 3),
            bridge(&[[0.0, -50.0], [0.0, 0.0], [0.0, 50.0]], 3),
            // The same bridge again, from the tile beside it.
            bridge(&[[10.0, 0.0], [50.0, 0.0], [90.0, 0.4]], 3),
            // A ramp.
            bridge(&[[20.0, 0.0], [45.0, -9.0]], 4),
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    assert_eq!(drawn.bridge.len(), 3);
    assert!(drawn.bridge.iter().all(|b| b.level == 0));
}

#[test]
fn a_ramp_opens_the_edge_of_the_bridge_it_joins() {
    let ways = Ways {
        decks: vec![
            bridge(&[[-60.0, 0.0], [90.0, 0.0]], 3),
            bridge(&[[45.0, 0.0], [45.0, 40.0]], 4),
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    let long = drawn.bridge.iter().find(|b| edged(b, 0, 10.0));
    let long = long.expect("the bridge has an edge");
    assert!(edged(long, 0, 70.0) && !edged(long, 0, 45.0));
}

#[test]
fn a_sidewalk_keeps_its_surface_round_a_corner_and_none_is_drawn_twice() {
    let mut ways = crossroads(2.0);
    ways.sidewalks[0].surface = Some("brick".into());
    let drawn = shapes(&ways);
    let brick = drawn.sidewalk.iter().find(|s| s.style.is_some());
    let brick = brick.expect("brick is laid");
    let laid = Cutter::new(&brick.of);
    assert!(laid.holds([30.0, 5.0]) && laid.holds([5.0, 30.0]) && laid.holds([6.4, 6.4]));
    assert!(!laid.holds([30.0, -5.0]));
    assert!(total(&intersection(&brick.of, &drawn.sidewalk[0].of)) < 0.01);
    assert!((total(&walks(&drawn)) - total(&walks(&shapes(&crossroads(2.0))))).abs() < 0.1);
}

#[test]
fn a_sidewalk_behind_a_lawn_has_slabs_and_a_surface_too() {
    // Mapped twice, half a metre apart, as the basemap and the street markings do.
    let mut ways = Ways {
        streets: vec![street(&[[-60.0, 0.0], [60.0, 0.0]])],
        sidewalks: vec![
            walk(&[[-60.0, 24.0], [60.0, 24.0]]),
            walk(&[[-50.0, 24.5], [50.0, 24.5]]),
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    let mut at: Vec<f64> = drawn.joint.iter().map(|joint| joint.of[0][0]).collect();
    at.sort_by(f64::total_cmp);
    assert!(at.len() > 35 && at.windows(2).all(|pair| pair[1] - pair[0] > 2.5));
    ways.sidewalks[0].surface = Some("brick".into());
    let drawn = shapes(&ways);
    let brick = drawn.sidewalk.iter().find(|s| s.style.is_some());
    assert!(Cutter::new(&brick.expect("brick is laid").of).holds([10.0, 24.0]));
}

#[test]
fn a_lane_lowers_a_sidewalk_behind_a_lawn_too() {
    let ways = Ways {
        streets: vec![street(&[[-60.0, 0.0], [60.0, 0.0]])],
        lanes: vec![Street {
            line: vec![[0.0, 0.0], [0.0, 60.0]],
            width: 4.0,
        }],
        sidewalks: vec![walk(&[[-60.0, 24.0], [60.0, 24.0]])],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    assert!((total(&drawn.kerb) - 4.0 * SIDEWALK).abs() < 0.1 && drawn.slope.is_empty());
    assert!(!paved(&drawn, 0.0, 24.0) && paved(&drawn, 2.5, 24.0));
}

#[test]
fn a_lane_opens_the_sidewalk_round_a_block() {
    let around = |corners: [Point; 4]| [&corners[..], &corners[..1]].concat();
    let block = around([[0.0, 0.0], [100.0, 7.0], [96.0, 70.0], [-5.0, 60.0]]);
    let inside = around([[7.0, 6.5], [93.0, 12.5], [90.0, 63.0], [2.0, 54.0]]);
    for step in 0..40 {
        // The lane comes in somewhere else each time, at another angle.
        let (at, lean) = (20.0 + f64::from(step) * 1.37, f64::from(step % 9) - 4.0);
        let ways = Ways {
            streets: vec![street(&block)],
            lanes: vec![Street {
                line: vec![[at, at * 0.07], [at + lean, 40.0]],
                width: 4.0,
            }],
            sidewalks: vec![walk(&inside)],
            ..Ways::default()
        };
        let drawn = shapes(&ways);
        assert!(!drawn.kerb.is_empty());
        let closed = |shape: &Shape| shape[1..].iter().any(|hole| ring_area(hole).abs() > 100.0);
        assert!(!walks(&drawn).iter().any(closed), "closed at {at}");
    }
}

#[test]
fn a_kerb_is_lowered_for_people_only_where_it_is_mapped() {
    let mut ways = crossroads(2.0);
    assert!(shapes(&ways).kerb.is_empty());
    ways.kerbs.push(Kerb {
        at: [30.0, 5.2],
        tactile: true,
    });
    let drawn = shapes(&ways);
    let kerb = Cutter::new(&drawn.kerb);
    assert!(kerb.holds([30.0, 4.5]) && !kerb.holds([30.0, 5.5]) && !kerb.holds([31.0, 4.5]));
    assert!(total(&drawn.tactile) > 0.2);
}

#[test]
fn a_kerb_for_people_is_in_the_middle_of_the_crosswalk_it_is_for() {
    let mut ways = crossroads(2.0);
    ways.crossings.push(Crossing {
        line: vec![[30.0, -6.0], [30.0, 6.0]],
        style: Some("zebra".to_owned()),
    });
    // One mapped two metres to the side, and one for nobody.
    for x in [32.0, 40.0] {
        ways.kerbs.push(Kerb {
            at: [x, 5.2],
            tactile: true,
        });
    }
    let drawn = shapes(&ways);
    let kerb = Cutter::new(&drawn.kerb);
    assert!(kerb.holds([30.3, 4.5]) && kerb.holds([29.7, 4.5]));
    assert!(!kerb.holds([32.0, 4.5]) && kerb.holds([40.0, 4.5]));
}

#[test]
fn a_lane_that_slants_over_a_wide_sidewalk_has_a_lowered_kerb_all_the_way() {
    let wide = |line: &[[f64; 2]], width| Street {
        line: line.to_vec(),
        width,
    };
    // A side lane from one street to another, past the corner where their sidewalks meet.
    let drawn = shapes(&Ways {
        streets: vec![
            wide(&[[24.5, 24.7], [-60.0, -61.0]], 12.0),
            wide(&[[-1.4, -1.6], [33.3, -37.2]], 11.7),
        ],
        sidewalks: vec![
            walk(&[[45.2, 24.7], [18.9, -2.7], [19.7, -7.0], [70.3, -59.8]]),
            walk(&[[8.4, -3.5], [11.1, -0.8]]),
            walk(&[[14.2, -1.8], [11.1, -0.8], [9.7, 1.0]]),
        ],
        lanes: vec![wide(
            &[[14.2, -17.5], [15.0, -6.4], [18.5, 6.4], [36.2, 24.7]],
            4.7,
        )],
        ..Ways::default()
    });
    let kerb = Cutter::new(&drawn.kerb);
    for y in [-9.0, -6.9, -4.5] {
        assert!(kerb.holds([15.0, y]), "{y}");
    }
}

#[test]
fn a_lane_under_a_building_has_no_lowered_kerb() {
    let mut ways = crossroads(2.0);
    ways.lanes.push(Street {
        line: vec![[30.0, 0.0], [30.0, 30.0]],
        width: 5.0,
    });
    ways.buildings
        .push(vec![[20.0, 6.6], [40.0, 6.6], [40.0, 25.0], [20.0, 25.0]]);
    assert!(shapes(&ways).kerb.is_empty());
}

#[test]
fn a_sidewalk_mapped_the_short_way_past_a_bend_follows_the_curb() {
    let ways = Ways {
        streets: vec![street(&[
            [-60.0, 0.0],
            [0.0, 0.0],
            [12.0, -16.0],
            [12.0, -60.0],
        ])],
        // It leaves the curb before the bend, and ends on the curb after it.
        sidewalks: vec![walk(&[[-60.0, 6.0], [2.0, 6.0], [16.0, -11.0]])],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    let road = Cutter::new(&drawn.road);
    // Nothing but sidewalk or road touches the curb all the way.
    for [x, y] in [[0.5, 4.8], [5.0, 1.0], [10.0, -5.0]] {
        assert!(paved(&drawn, x, y) || road.holds([x, y]), "{x}, {y}");
    }
}

#[test]
fn a_short_bridge_keeps_its_edges_over_the_street_it_crosses() {
    // A street that also joins the road on both sides of the bridge, so all of the ground is one.
    let ways = Ways {
        streets: vec![
            street(&[[-90.0, 0.0], [-15.0, 0.0]]),
            street(&[[15.0, 0.0], [90.0, 0.0]]),
            street(&[[0.0, -60.0], [0.0, 60.0]]),
            street(&[[0.0, 30.0], [-40.0, 30.0], [-40.0, 0.0]]),
        ],
        decks: vec![bridge(&[[-15.0, 0.0], [15.0, 0.0]], 1)],
        ..Ways::default()
    };
    let edge = pieces(&shapes(&ways).bridge[0]);
    for y in [-WIDTH / 2.0, WIDTH / 2.0] {
        let over = |(line, faded): &(Line, u8)| {
            let (low, high) = (line[0][0].min(line[1][0]), line[0][0].max(line[1][0]));
            *faded == 0 && (line[0][1] - y).abs() < 0.1 && low < -1.0 && high > 1.0
        };
        assert!(edge.iter().any(over), "no edge at {y}: {edge:?}");
    }
}

/// A quarter turn of a ring, mapped with a point every `degrees`.
fn arc(radius: f64, degrees: u32) -> Line {
    (0..=90 / degrees)
        .map(|i| {
            let (sin, cos) = f64::from(i * degrees).to_radians().sin_cos();
            [radius * cos, radius * sin]
        })
        .collect()
}
/// The sharpest turn from one step of a line to the next, in radians.
fn sharpest(line: &[Point]) -> f64 {
    line.windows(3)
        .map(|s| crate::curb::turn(sub(s[1], s[0]), sub(s[2], s[1])).abs())
        .fold(0.0, f64::max)
}

#[test]
fn a_bend_mapped_with_few_points_is_a_curve() {
    let line = arc(20.0, 30);
    let bends = Bends::new(std::iter::once(&line));
    let curve = bends.curved(&line);
    assert!(sharpest(&curve) < 0.2, "{}", sharpest(&curve));
    // It stays where it was mapped, give or take.
    for p in &curve {
        let from = line.windows(2).map(|s| nearest(*p, s[0], s[1]).1);
        assert!(from.fold(f64::MAX, f64::min) <= 1.0);
    }
}

#[test]
fn a_right_angle_and_a_junction_stay_as_they_are() {
    let corner = vec![[-30.0, 0.0], [0.0, 0.0], [0.0, 30.0]];
    let through = vec![[-30.0, 50.0], [0.0, 50.0], [30.0, 60.0]];
    let side = vec![[0.0, 50.0], [0.0, 80.0]];
    let bends = Bends::new([&corner, &through, &side].into_iter());
    assert_eq!(bends.curved(&corner), corner);
    assert_eq!(bends.curved(&through), through);
}

#[test]
fn a_curve_is_the_same_however_the_line_was_cut() {
    let line = arc(20.0, 30);
    // Cut at a mapped point, and again in the middle of a step as a tile's edge would.
    let mid = [
        (line[2][0] + line[3][0]) / 2.0,
        (line[2][1] + line[3][1]) / 2.0,
    ];
    let pieces = [
        line[..2].to_vec(),
        vec![line[1], line[2], mid],
        vec![line[1], line[2], line[3]],
    ];
    let whole = Bends::new(std::iter::once(&line)).curved(&line);
    let bends = Bends::new(pieces.iter());
    for piece in &pieces {
        for p in bends.curved(piece) {
            let from = whole.windows(2).map(|s| nearest(p, s[0], s[1]).1);
            assert!(from.fold(f64::MAX, f64::min) < 0.05, "{p:?}");
        }
    }
}

#[test]
fn there_is_no_sliver_of_ground_between_roads_side_by_side() {
    let ways = Ways {
        // Their edges are 1.2 metres apart, and they meet at one end.
        streets: vec![
            street(&[[0.0, 0.0], [60.0, 0.0], [70.0, 4.6]]),
            street(&[[0.0, 9.2], [60.0, 9.2], [70.0, 4.6]]),
        ],
        ..Ways::default()
    };
    let road = shapes(&ways).road;
    let road = Cutter::new(&road);
    for x in [5.0, 30.0, 55.0] {
        assert!(road.holds([x, 4.6]), "{x}");
    }
}

#[test]
fn a_medians_ends_are_round() {
    // A median five metres wide, closed by a street at each end.
    let ways = Ways {
        streets: vec![
            street(&[[-20.0, 0.0], [60.0, 0.0]]),
            street(&[[-20.0, 13.0], [60.0, 13.0]]),
            street(&[[0.0, -10.0], [0.0, 23.0]]),
            street(&[[40.0, -10.0], [40.0, 23.0]]),
        ],
        ..Ways::default()
    };
    let road = shapes(&ways).road;
    let road = Cutter::new(&road);
    // The median is from 4 to 36 across and 4 to 9 up. It stays, and its corners are road.
    assert!(!road.holds([20.0, 6.5]));
    assert!(road.holds([4.3, 4.3]) && road.holds([35.7, 8.7]));
}

#[test]
fn a_lane_has_its_own_curved_ground_outside_the_road() {
    let mut ways = crossroads(2.0);
    let line: Line = vec![[30.0, 0.0], [30.0, 30.0], [42.0, 50.0]];
    ways.lanes.push(Street { line, width: 5.0 });
    let drawn = shapes(&ways);
    let lane = Cutter::new(&drawn.lane);
    assert!(lane.holds([30.0, 20.0]));
    assert!(total(&intersection(&drawn.lane, &drawn.road)) < 0.05);
    assert!(total(&intersection(&drawn.lane, &walks(&drawn))) < 0.05);
}

#[test]
fn a_sidewalk_goes_on_to_the_crosswalk_it_was_mapped_to() {
    let mut ways = Ways {
        streets: vec![street(&[[-60.0, 0.0], [60.0, 0.0]])],
        // One stops short along the curb, and one comes from away to the crossing.
        sidewalks: vec![
            walk(&[[-60.0, -5.5], [-13.0, -5.5]]),
            walk(&[[0.0, -24.0], [0.0, -6.0]]),
        ],
        ..Ways::default()
    };
    let curb = -WIDTH / 2.0;
    assert!(!paved(&shapes(&ways), -5.0, curb - 1.0));
    ways.crossings.push(Crossing {
        line: vec![[0.0, -6.0], [0.0, 6.0]],
        style: None,
    });
    let drawn = shapes(&ways);
    for x in [-10.0, -5.0, -1.5] {
        assert!(paved(&drawn, x, curb - 1.0), "{x}");
    }
    assert!(Cutter::new(&drawn.kerb).holds([0.0, curb - 0.5]));
    // Nothing was mapped to the far side.
    assert!(!paved(&drawn, -5.0, -curb + 1.0));
}

fn lane(line: &[[f64; 2]]) -> Street {
    Street {
        line: line.to_vec(),
        width: 5.0,
    }
}

#[test]
fn a_lane_into_another_sticks_nothing_out_and_has_round_corners() {
    let ways = Ways {
        lanes: vec![
            lane(&[[-30.0, 0.0], [0.0, 0.0]]),
            lane(&[[0.0, 0.0], [30.0, 0.0]]),
            lane(&[[0.0, -30.0], [0.0, 0.0]]),
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    let ground = Cutter::new(&drawn.lane);
    // Nothing beyond the far side of the T, and its inner corners are filled.
    assert!(!ground.holds([0.0, 2.8]));
    assert!(ground.holds([2.9, -2.9]) && ground.holds([-2.9, -2.9]));
    // A dead end is round, half a width past its line.
    assert!(ground.holds([32.0, 0.0]) && !ground.holds([32.0, 2.0]));
}

#[test]
fn a_lane_that_stops_at_a_building_stays_square() {
    let ways = Ways {
        lanes: vec![lane(&[[-30.0, 0.0], [30.0, 0.0]])],
        buildings: vec![vec![
            [32.5, -5.0],
            [40.0, -5.0],
            [40.0, 5.0],
            [32.5, 5.0],
            [32.5, -5.0],
        ]],
        ..Ways::default()
    };
    let ground = Cutter::new(&shapes(&ways).lane);
    assert!(ground.holds([32.0, 2.0]) && !ground.holds([-32.0, 2.0]));
}

#[test]
fn a_fork_has_one_clean_edge() {
    let ways = Ways {
        lanes: vec![
            lane(&[[-30.0, 0.0], [0.0, 0.0]]),
            lane(&[[0.0, 0.0], [26.0, 15.0]]),
            lane(&[[0.0, 0.0], [26.0, -15.0]]),
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    assert_eq!(drawn.lane.len(), 1);
    // Behind the fork the edge goes straight on, with no end of either branch sticking out.
    let ground = Cutter::new(&drawn.lane);
    for x in [-6.0, -4.0, -2.5, -1.5] {
        assert!(!ground.holds([x, 2.8]) && !ground.holds([x, -2.8]), "{x}");
    }
}

#[test]
fn a_change_of_width_eases_in() {
    let ways = Ways {
        streets: vec![
            Street {
                line: vec![[-40.0, 0.0], [0.0, 0.0]],
                width: 12.0,
            },
            street(&[[0.0, 0.0], [40.0, 0.0]]),
        ],
        ..Ways::default()
    };
    let road = Cutter::new(&shapes(&ways).road);
    // Halfway along the taper, halfway between the two widths.
    assert!(road.holds([6.0, 4.8]) && !road.holds([6.0, 5.3]));
    assert!(!road.holds([14.0, 4.3]));
}

#[test]
fn an_edge_whose_first_fade_takes_all_of_it_still_draws() {
    for long in [0.3, 0.6, 1.0, 2.0, 3.5, 8.0] {
        let edge = crate::deck::Edge {
            line: vec![[0.0, 0.0], [long, 0.0]],
            fades: [8.0, 8.0],
        };
        for (line, _) in edge.pieces(0.15) {
            assert!(line.len() >= 2, "{long}");
        }
    }
}

/// A square 20 m across with a path from outside that ends in it, one along its edge and one beside it.
fn plaza(surface: Option<&str>) -> Ways {
    let ring = vec![[-10.0, -10.0], [10.0, -10.0], [10.0, 10.0], [-10.0, 10.0]];
    let path = |line: &[[f64; 2]], footing| crate::Path {
        line: line.to_vec(),
        footing,
        surface: None,
        oneway: false,
        paint: None,
    };
    Ways {
        squares: vec![Styled {
            of: vec![ring],
            style: surface.map(str::to_owned),
        }],
        paths: vec![
            path(&[[-30.0, 0.0], [5.0, 0.0]], crate::Footing::Foot),
            path(&[[-9.0, -10.4], [-7.0, -10.4]], crate::Footing::Steps),
            path(&[[0.0, 30.0], [0.0, -30.0]], crate::Footing::Cycle),
        ],
        surfaced_paths: vec![Styled {
            of: vec![[-30.0, 0.0], [5.0, 0.0]],
            style: Some("gravel".to_owned()),
        }],
        ..Ways::default()
    }
}

#[test]
fn a_path_over_a_paved_square_is_not_drawn() {
    let drawn = shapes(&plaza(Some("gravel")));
    let drawn_points = drawn.path.iter().flat_map(|path| &path.line);
    for &[x, y] in drawn_points.chain(drawn.cycle.iter().flatten()) {
        assert!(x.abs() > 11.0 || y.abs() > 11.0, "{x} {y}");
    }
    // The path from outside stops at the edge, and the piece along the edge is gone.
    assert!(
        drawn
            .path
            .iter()
            .any(|path| path.line.iter().any(|p| p[0] < -29.0))
    );
    assert!(
        drawn
            .path
            .iter()
            .all(|path| path.footing != crate::Footing::Steps)
    );
    // Made of the same as the square, so it is the square there.
    assert!(drawn.square_path.is_empty());
}

#[test]
fn a_path_of_something_else_is_still_drawn_across_a_square() {
    let drawn = shapes(&plaza(Some("stone")));
    let [path] = &drawn.square_path[..] else {
        panic!("one stretch, not {}", drawn.square_path.len());
    };
    assert_eq!(path.style.as_deref(), Some("gravel"));
    assert!(path.of.iter().all(|p| p[0] >= -10.01 && p[0] <= 5.01));
}

#[test]
fn a_name_is_not_written_along_the_stretch_a_square_hides() {
    let mut ways = plaza(Some("stone"));
    ways.named = [false, true]
        .map(|bridge| crate::Named {
            line: vec![[-40.0, 0.0], [5.0, 0.0]],
            bridge,
            said: vec![("name".to_owned(), "Sea Walk".to_owned())],
        })
        .to_vec();
    let named = shapes(&ways).path_name;
    let far = |named: &crate::Named| named.line.iter().map(|p| p[0]).fold(f64::MIN, f64::max);
    assert!(
        named.iter().any(|n| !n.bridge && far(n) < -10.0),
        "{named:?}"
    );
    assert!(
        named.iter().all(|n| n.bridge || far(n) < -10.0),
        "{named:?}"
    );
    assert!(named.iter().any(|n| n.bridge && far(n) > 4.9), "{named:?}");
}

#[test]
fn a_path_under_a_bridge_outline_stays_and_one_over_a_square_goes() {
    let mut ways = bridge_with_a_footpath([[-60.0, -5.0], [60.0, -5.0], [60.0, 9.0], [-60.0, 9.0]]);
    ways.areas.push(area_of(&[
        [20.0, 30.0],
        [60.0, 30.0],
        [60.0, 60.0],
        [20.0, 60.0],
    ]));
    let part = |line: [Point; 2]| crate::Path {
        line: line.to_vec(),
        footing: crate::Footing::Cycle,
        surface: None,
        oneway: false,
        paint: None,
    };
    ways.paths = vec![
        part([[-30.0, 8.0], [-10.0, 8.0]]),
        part([[25.0, 45.0], [55.0, 45.0]]),
    ];
    let drawn = shapes(&ways);
    let [kept] = &drawn.path[..] else {
        panic!("one path, not {}", drawn.path.len());
    };
    assert!((kept.line[0][1] - 8.0).abs() < 1.0);
}

#[test]
fn a_speed_bump_is_a_band_from_curb_to_curb() {
    let bumped = |style: &str| {
        let drawn = shapes(&Ways {
            streets: vec![street(&[[-60.0, 0.0], [60.0, 0.0]])],
            bumps: vec![crate::Bump {
                at: [10.0, 1.0],
                style: style.to_owned(),
            }],
            ..Ways::default()
        });
        (drawn.bump.len(), total(&drawn.bump))
    };
    let (pieces, size) = bumped("hump");
    assert_eq!(pieces, 1);
    assert!((size - 3.5 * WIDTH).abs() < 0.5, "{size}");
    // Two pieces, and strips that are thin.
    assert_eq!(bumped("cushion").0, 2);
    assert_eq!(bumped("rumble_strip").0, 5);
}

#[test]
fn a_footbridge_has_railings_and_a_shadow_only_over_something() {
    let flags = |ways: Ways| {
        let drawn = shapes(&ways);
        assert!(!drawn.walkway.is_empty());
        let railed = drawn.walkway.iter().all(|path| path.railed);
        let over = drawn.walkway.iter().any(|path| path.over);
        (railed, over)
    };
    let footbridge = || Ways {
        walkways: vec![walkway(&[[-20.0, 0.0], [20.0, 0.0]])],
        ..Ways::default()
    };
    assert_eq!(flags(footbridge()), (true, false));
    // Over a road, and over rails or a shore.
    let road = Ways {
        streets: vec![street(&[[0.0, -50.0], [0.0, 50.0]])],
        ..footbridge()
    };
    assert_eq!(flags(road), (true, true));
    let rails = Ways {
        below: vec![vec![[0.0, -50.0], [0.0, 50.0]]],
        ..footbridge()
    };
    assert_eq!(flags(rails), (true, true));
}

#[test]
fn a_tunnel_that_starts_beside_a_street_takes_nothing_out_of_the_ground_between() {
    // Two streets side by side, near enough that the ground between them is filled, and a
    // tunnel that starts where a third ends between them.
    let streets = vec![
        street(&[[-60.0, 0.0], [60.0, 0.0]]),
        street(&[[-60.0, 9.0], [60.0, 9.0]]),
        street(&[[-60.0, 4.5], [0.0, 4.5]]),
    ];
    let drawn = shapes(&Ways {
        streets,
        tunnels: vec![street(&[[0.0, 4.5], [40.0, 4.5]])],
        ..Ways::default()
    });
    let road = Cutter::new(&drawn.road);
    assert!(
        road.holds([3.0, 4.5]) && road.holds([20.0, 4.5]),
        "{:?}",
        drawn.road
    );
}

#[test]
fn a_whole_bridge_ends_where_its_street_comes_down() {
    // The outline runs 4 m past each end of the deck, over the street it leads to.
    let outline = [[-64.0, -5.0], [64.0, -5.0], [64.0, 9.0], [-64.0, 9.0]];
    let drawn = shapes(&bridge_with_a_footpath(outline));
    let mut ends = drawn
        .span
        .iter()
        .flat_map(|span| &span.shape)
        .flatten()
        .flatten();
    assert!(ends.all(|[x, _]| x.abs() < 60.1), "{:?}", drawn.span);
}

#[test]
fn a_bike_path_crossing_a_street_draws_a_bike_crossing_beside_a_crosswalk() {
    let cycle = || crate::Path {
        line: vec![[0.0, -25.0], [0.0, 25.0]],
        footing: crate::Footing::Cycle,
        surface: None,
        oneway: false,
        paint: None,
    };
    let base = Ways {
        streets: vec![street(&[[-40.0, 0.0], [40.0, 0.0]])],
        paths: vec![cycle()],
        crossings: vec![Crossing {
            line: vec![[3.0, -10.0], [3.0, 10.0]],
            style: Some("zebra".to_owned()),
        }],
        ..Ways::default()
    };
    let styles: Vec<_> = {
        let mut s: Vec<_> = shapes(&base)
            .crossing
            .into_iter()
            .map(|c| c.style.unwrap_or_default())
            .collect();
        s.sort();
        s
    };
    assert_eq!(styles, ["cycle", "zebra"]);

    // An explicit unmarked crossing at the same spot suppresses an implicit bike crossing.
    let unmarked = Ways {
        streets: vec![street(&[[-40.0, 0.0], [40.0, 0.0]])],
        paths: vec![cycle()],
        crossings: vec![Crossing {
            line: vec![[0.0, -10.0], [0.0, 10.0]],
            style: Some("none".to_owned()),
        }],
        ..Ways::default()
    };
    let styles: Vec<_> = shapes(&unmarked)
        .crossing
        .into_iter()
        .map(|c| c.style.unwrap_or_default())
        .collect();
    assert_eq!(styles, ["none"]);
}

#[test]
fn lanes_that_meet_at_the_sidewalk_share_one_opening() {
    // A lane that turns just behind the curb on its way out, and one that comes to meet it there.
    let node = [30.0, WIDTH / 2.0 + 0.5];
    let drawn = |joining: bool| {
        let mut ways = crossroads(0.0);
        ways.lanes.push(Street {
            line: vec![[30.0, 0.0], node, [50.0, 30.0]],
            width: 5.0,
        });
        if joining {
            ways.lanes.push(Street {
                line: vec![node, [20.0, 14.0]],
                width: 5.0,
            });
        }
        shapes(&ways)
    };
    let (alone, shared) = (drawn(false), drawn(true));
    let across = |shapes: &Shapes| {
        let at = shapes.kerb.iter().flatten().flatten().map(|p| p[0]);
        at.fold((f64::MAX, f64::MIN), |(low, high), x| {
            (low.min(x), high.max(x))
        })
    };
    let (alone_span, shared_span) = (across(&alone), across(&shared));
    assert!(
        shared_span.0 < alone_span.0 - 2.0,
        "{alone_span:?} {shared_span:?}"
    );
    assert_eq!(shared.kerb.len(), 1);
    assert_eq!(shared.slope.len(), 2);
}
