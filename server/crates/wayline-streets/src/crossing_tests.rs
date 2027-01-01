//! Mapped crosswalks: each keeps its mapped line, and the curb comes to it.

use crate::{
    Crossing, Footing, Line, Path, Point, Street, Walk, Ways,
    plane::line_length,
    plane::{Cutter, along, cross, nearest, sub, unit},
    shapes,
};

/// Richards and Smithe in Vancouver as the basemap has them, in metres. The crosswalk over
/// Richards by the park, and the one over Smithe there, are each two pieces with an island
/// footway between them: one over the bike track, one over the road.
fn richards_and_smithe() -> Ways {
    let street = |line: &[Point]| Street {
        line: line.to_vec(),
        width: 11.69,
    };
    let walk = |line: &[Point]| Walk {
        line: line.to_vec(),
        surface: None,
    };
    let path = |line: &[Point], footing| Path {
        line: line.to_vec(),
        footing,
        surface: None,
        oneway: false,
        paint: None,
    };
    let crossing = |line: &[Point]| Crossing {
        line: line.to_vec(),
        style: None,
    };
    Ways {
        streets: vec![
            street(&[[-122.5, -108.1], [-16.6, 0.8], [70.1, 88.3]]),
            street(&[[-83.4, 67.2], [-47.9, 32.8], [-7.8, -7.9], [139.7, -149.9]]),
        ],
        sidewalks: vec![
            walk(&[[-84.7, 58.8], [-23.6, -2.1]]),
            walk(&[[-71.9, 70.5], [-9.5, 11.5]]),
            walk(&[[-14.8, 9.9], [91.4, 117.5]]),
            walk(&[[-1.4, -1.3], [102.5, 103.9]]),
            walk(&[[-1.6, 3.7], [-0.2, -0.4], [28.4, -29.7], [59.0, -58.8]]),
            walk(&[[-10.9, -11.2], [-118.2, -120.2]]),
            walk(&[[-14.6, -10.7], [16.9, -41.5], [46.7, -71.6]]),
            walk(&[[-130.7, -107.4], [-23.2, 1.4]]),
        ],
        paths: vec![
            path(&[[-3.9, 5.8], [-5.8, 7.8]], Footing::Foot),
            path(&[[-4.9, -5.0], [-3.5, -3.5]], Footing::Foot),
        ],
        crossings: vec![
            crossing(&[[-14.8, 9.9], [-23.2, 1.4]]),
            crossing(&[[-23.6, -2.1], [-14.6, -10.7]]),
            crossing(&[[-3.5, -3.5], [-1.4, -1.3]]),
            crossing(&[[-1.6, 3.7], [-3.9, 5.8]]),
            crossing(&[[-5.8, 7.8], [-9.5, 11.5]]),
            crossing(&[[-10.9, -11.2], [-4.9, -5.0]]),
        ],
        ..Ways::default()
    }
}

/// The mapped crossing whose line a crosswalk is on, lengthened or not.
fn mapped_under(line: &Line, ways: &Ways) -> Option<usize> {
    ways.crossings.iter().position(|crossing| {
        let [a, b] = [crossing.line[0], crossing.line[1]];
        let way = unit(sub(b, a)).unwrap_or_default();
        let (from, to) = (along(a, way, -5.0), along(b, way, 5.0));
        let middle = along(line[0], sub(line[line.len() - 1], line[0]), 0.5);
        line.iter().all(|p| nearest(*p, from, to).1 < 3.0) && nearest(middle, a, b).1 < 3.0
    })
}

#[test]
fn each_piece_is_on_its_own_mapped_line_and_ends_on_a_curb() {
    let ways = richards_and_smithe();
    let drawn = shapes(&ways);
    let mut pieces: Vec<_> = drawn
        .crossing
        .iter()
        .filter_map(|crosswalk| mapped_under(&crosswalk.line, &ways))
        .collect();
    pieces.sort_unstable();
    // All six, the two short ones over the bike track too, and none guessed beside them.
    assert_eq!(pieces, [0, 1, 2, 3, 4, 5]);
    assert_eq!(drawn.crossing.len(), 6);
    let road = Cutter::new(&drawn.road);
    for crosswalk in &drawn.crossing {
        let line = &crosswalk.line;
        let n = line.len();
        for (end, inner) in [(line[0], line[1]), (line[n - 1], line[n - 2])] {
            let way = unit(sub(end, inner)).unwrap_or_default();
            // On the road, with the curb a gutter or so further on.
            assert!(
                road.holds(along(end, way, -0.05)),
                "{end:?} is off the road"
            );
            assert!(
                !road.holds(along(end, way, 0.9)),
                "{end:?} is short of a curb"
            );
        }
    }
}

#[test]
fn an_island_between_the_pieces_is_not_road() {
    let drawn = shapes(&richards_and_smithe());
    let road = Cutter::new(&drawn.road);
    assert!(!road.holds([-4.85, 6.75]), "the island by Richards");
    assert!(!road.holds([-4.2, -4.25]), "the island by Smithe");
}

/// One line mapped right across a street with an island in the middle of it: paint on both sides.
#[test]
fn a_line_across_an_island_is_painted_on_both_sides_of_it() {
    let mut ways = richards_and_smithe();
    ways.sidewalks.clear();
    ways.paths.clear();
    ways.streets.clear();
    ways.crossings.clear();
    for y in [-4.0, 4.0] {
        ways.streets.push(Street {
            line: vec![[-60.0, y], [60.0, y]],
            width: 5.0,
        });
    }
    ways.crossings.push(Crossing {
        line: vec![[0.0, -7.0], [0.0, 7.0]],
        style: None,
    });
    let painted = shapes(&ways).crossing;
    assert_eq!(painted.len(), 2, "{painted:?}");
}

/// Two streets at right angles, a crosswalk over each, and the short bit of sidewalk that leads
/// round the corner between them, with a walk going on from it.
#[test]
fn the_walk_round_a_corner_is_no_island() {
    let line = |points: &[Point]| points.to_vec();
    let street = |points: &[Point]| Street {
        line: line(points),
        width: 10.0,
    };
    let ways = Ways {
        streets: vec![
            street(&[[0.0, -60.0], [0.0, 60.0]]),
            street(&[[-60.0, 0.0], [60.0, 0.0]]),
        ],
        sidewalks: [
            [[7.0, 7.0], [8.0, 5.5]],
            [[-7.0, 7.0], [-40.0, 7.0]],
            [[8.0, -7.0], [8.0, -40.0]],
        ]
        .iter()
        .map(|ends| Walk {
            line: line(ends),
            surface: None,
        })
        .collect(),
        paths: vec![Path {
            line: line(&[[7.0, 7.0], [40.0, 40.0]]),
            footing: Footing::Foot,
            surface: None,
            oneway: false,
            paint: None,
        }],
        crossings: [[[-7.0, 7.0], [7.0, 7.0]], [[8.0, -7.0], [8.0, 5.5]]]
            .iter()
            .map(|ends| Crossing {
                line: line(ends),
                style: None,
            })
            .collect(),
        ..Ways::default()
    };
    let road = Cutter::new(&shapes(&ways).road);
    assert!(!road.holds([6.3, 7.0]), "past the kerb of the north leg");
    assert!(!road.holds([8.0, 6.0]), "past the kerb of the east leg");
}

/// A crosswalk to an island at a corner, where the way on leaves at an angle, says nothing about
/// how wide the street is: the curb behind it stays where it was.
#[test]
fn a_slanted_island_does_not_widen_the_street_behind_its_crosswalk() {
    let walk = |ends: [Point; 2]| Walk {
        line: ends.to_vec(),
        surface: None,
    };
    let ways = Ways {
        streets: vec![Street {
            line: vec![[0.0, -40.0], [0.0, 40.0]],
            width: 10.0,
        }],
        sidewalks: vec![
            walk([[-7.0, 0.0], [-7.0, -30.0]]),
            walk([[7.0, 0.0], [8.0, 2.0]]),
        ],
        crossings: [[[-7.0, 0.0], [7.0, 0.0]], [[8.0, 2.0], [8.0, 20.0]]]
            .iter()
            .map(|ends| Crossing {
                line: ends.to_vec(),
                style: None,
            })
            .collect(),
        ..Ways::default()
    };
    let road = Cutter::new(&shapes(&ways).road);
    assert!(!road.holds([-5.5, 0.0]), "road past the curb");
}

/// Two pieces mapped a little short of each other in the road are one line of paint.
#[test]
fn pieces_just_short_of_each_other_are_painted_as_one() {
    let ways = Ways {
        streets: vec![Street {
            line: vec![[0.0, -40.0], [0.0, 40.0]],
            width: 12.0,
        }],
        crossings: [[[-7.0, 0.0], [-0.3, 0.0]], [[0.3, 0.0], [7.0, 0.0]]]
            .iter()
            .map(|ends| Crossing {
                line: ends.to_vec(),
                style: None,
            })
            .collect(),
        ..Ways::default()
    };
    assert_eq!(shapes(&ways).crossing.len(), 1);
}

#[test]
fn crosswalks_that_would_touch_at_a_corner_step_apart() {
    let mapped = |line: [Point; 2]| crate::Crossing {
        line: line.to_vec(),
        style: Some("lines".to_owned()),
    };
    let ways = Ways {
        streets: vec![
            crate::Street {
                line: vec![[-30.0, 0.0], [30.0, 0.0]],
                width: 12.0,
            },
            crate::Street {
                line: vec![[0.0, -30.0], [0.0, 30.0]],
                width: 12.0,
            },
        ],
        // Both come to the same corner.
        crossings: vec![
            mapped([[-6.0, -6.0], [6.0, -6.0]]),
            mapped([[-6.0, -6.0], [-6.0, 6.0]]),
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    let road = Cutter::new(&drawn.road);
    for crossing in &drawn.crossing {
        let (from, to) = (crossing.line[0], crossing.line[crossing.line.len() - 1]);
        for step in 1..10 {
            let part = f64::from(step) / 10.0;
            let at = [
                from[0] + (to[0] - from[0]) * part,
                from[1] + (to[1] - from[1]) * part,
            ];
            assert!(road.holds(at), "a curb on the paint at {at:?}");
        }
    }
    let ends: Vec<Vec<Point>> = drawn
        .crossing
        .iter()
        .map(|crossing| vec![crossing.line[0], crossing.line[crossing.line.len() - 1]])
        .collect();
    let [first, second] = &ends[..] else {
        panic!("two crosswalks, not {ends:?}");
    };
    let gap = first
        .iter()
        .flat_map(|p| second.iter().map(move |q| (p[0] - q[0]).hypot(p[1] - q[1])))
        .fold(f64::MAX, f64::min);
    assert!(gap > 2.0, "{ends:?}");
}

#[test]
fn a_crosswalk_mapped_with_a_slight_bend_is_painted_straight() {
    let ways = Ways {
        streets: vec![crate::Street {
            line: vec![[-30.0, 0.0], [30.0, 0.0]],
            width: 12.0,
        }],
        crossings: vec![crate::Crossing {
            line: vec![[0.0, -6.0], [1.5, 0.0], [0.0, 6.0]],
            style: Some("lines".to_owned()),
        }],
        ..Ways::default()
    };
    let drawn = shapes(&ways).crossing;
    assert_eq!(drawn.len(), 1);
    assert_eq!(drawn[0].line.len(), 2, "{drawn:?}");
}

#[test]
fn an_island_that_only_parts_off_a_bike_track_is_crossed_over() {
    let mut ways = richards_and_smithe();
    for line in [[[-6.0, -6.0], [1.0, 1.0]], [[-6.0, 8.0], [1.0, 1.0]]] {
        ways.paths.push(Path {
            line: line.to_vec(),
            footing: Footing::Cycle,
            surface: None,
            oneway: false,
            paint: None,
        });
    }
    let drawn = shapes(&ways);
    let road = Cutter::new(&drawn.road);
    assert!(road.holds([-4.85, 6.75]), "no island by Richards");
    assert!(road.holds([-4.2, -4.25]), "no island by Smithe");
}

#[test]
fn a_crossing_cut_in_two_where_tiles_meet_is_one_again() {
    let mut ways = richards_and_smithe();
    let whole: Vec<crate::Point> = vec![[-14.8, 9.9], [-19.0, 5.65], [-23.2, 1.4]];
    let [first, mid, last] = [whole[0], whole[1], whole[2]];
    ways.crossings.retain(|c| c.line[0] != first);
    for line in [
        vec![first, mid, [-20.0, 4.64]],
        vec![[-17.0, 7.67], mid, last],
    ] {
        ways.crossings.push(Crossing { line, style: None });
    }
    let painted: Vec<_> = shapes(&ways)
        .crossing
        .into_iter()
        .filter(|c| c.line.iter().all(|p| p[0] < -13.0 && p[1] > -2.0))
        .collect();
    assert_eq!(painted.len(), 1, "one crosswalk");
    assert!(line_length(&painted[0].line) > 7.0, "curb to curb");
}

#[test]
fn a_bike_paths_own_crossing_stays_where_it_is_mapped() {
    let mut ways = richards_and_smithe();
    ways.crossings.push(Crossing {
        line: vec![[-16.5, 9.6], [-7.1, 2.2]],
        style: Some("dots".to_owned()),
    });
    ways.paths.push(Path {
        line: vec![[-18.4, 11.1], [-5.2, 0.7]],
        footing: Footing::Cycle,
        surface: None,
        oneway: false,
        paint: None,
    });
    let dots = shapes(&ways)
        .crossing
        .into_iter()
        .find(|c| c.style.as_deref() == Some("dots"))
        .expect("the bike path's dots");
    for p in dots.line {
        // Off the mapped line, which goes (9.4, -7.4) from its first end.
        let far = cross([9.4, -7.4], sub(p, [-16.5, 9.6])).abs() / 9.4_f64.hypot(7.4);
        assert!(far < 0.05, "{p:?} {far}");
    }
}
