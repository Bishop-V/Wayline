//! Faults that were seen on real bike paths, drawn as simply as they can be.

use crate::{Footing, Path, Point, Street, Ways, plane::line_length, shapes};

#[test]
fn a_bike_path_mapped_in_parts_has_one_line_but_for_where_three_meet() {
    let part = |line: [Point; 2]| Path {
        line: line.to_vec(),
        footing: Footing::Cycle,
        surface: None,
        oneway: false,
        paint: Some("lines".to_owned()),
    };
    let mut ways = Ways {
        // The second part runs the other way.
        paths: vec![
            part([[0.0, 0.0], [20.0, 0.0]]),
            part([[40.0, 2.0], [20.0, 0.0]]),
        ],
        ..Ways::default()
    };
    assert_eq!(shapes(&ways).cycle.len(), 1);
    ways.paths.push(part([[20.0, 0.0], [20.0, 30.0]]));
    assert!(shapes(&ways).cycle.len() >= 3);
}

#[test]
fn bike_paths_side_by_side_have_one_line_and_those_that_cross_keep_theirs() {
    let path = |line: &[Point]| Path {
        line: line.to_vec(),
        footing: Footing::Cycle,
        surface: None,
        oneway: false,
        paint: Some("lines".to_owned()),
    };
    let drawn = shapes(&Ways {
        paths: vec![
            path(&[[-60.0, 0.0], [60.0, 0.0]]),
            path(&[[50.0, 2.0], [-50.0, 2.0]]),
            path(&[[0.0, -30.0], [0.0, 40.0]]),
        ],
        ..Ways::default()
    });
    assert_eq!(drawn.path.len(), 3);
    let along: f64 = drawn.cycle.iter().map(|line| line_length(line)).sum();
    assert!((along - 190.0).abs() < 1.0, "{along}");
}

#[test]
fn a_surface_is_on_the_path_itself_and_the_path_is_cut_where_it_changes() {
    // The basemap's line, and the two mapped beside it, each a little off.
    let paved = |line: &[Point], surface: &str| crate::Styled {
        of: line.to_vec(),
        style: Some(surface.to_owned()),
    };
    let drawn = shapes(&Ways {
        paths: vec![Path {
            line: vec![[0.0, 0.0], [60.0, 0.0]],
            footing: Footing::Foot,
            surface: None,
            oneway: false,
            paint: None,
        }],
        surfaced_paths: vec![
            paved(&[[0.0, 1.2], [30.0, 1.2]], "asphalt"),
            paved(&[[30.0, -1.2], [60.0, -1.2]], "gravel"),
            // One that only crosses says nothing about it.
            paved(&[[15.0, -20.0], [15.0, 20.0]], "brick"),
        ],
        ..Ways::default()
    });
    let made: Vec<_> = drawn
        .path
        .iter()
        .map(|path| (path.surface.as_deref(), line_length(&path.line).round()))
        .collect();
    assert_eq!(made, [(Some("asphalt"), 30.0), (Some("gravel"), 30.0)]);
    assert!(
        drawn
            .path
            .iter()
            .all(|path| path.line.iter().all(|p| p[1] == 0.0))
    );
}

#[test]
fn a_sidewalk_behind_a_bike_lane_stays_there_and_does_not_cover_the_bike_lane() {
    let width = 12.0;
    let curb = width / 2.0;
    let drawn = shapes(&Ways {
        streets: vec![crate::Street {
            line: vec![[-60.0, 0.0], [60.0, 0.0]],
            width,
        }],
        paths: vec![Path {
            line: vec![[-60.0, curb + 2.0], [60.0, curb + 2.0]],
            footing: Footing::Cycle,
            surface: None,
            oneway: false,
            paint: None,
        }],
        sidewalks: vec![crate::Walk {
            line: vec![[-60.0, curb + 6.0], [60.0, curb + 6.0]],
            surface: None,
        }],
        ..Ways::default()
    });
    let paved: Vec<_> = drawn
        .sidewalk
        .iter()
        .flat_map(|s| s.of.iter().cloned())
        .collect();
    let paved = crate::plane::Cutter::new(&paved);
    assert!(!paved.holds([0.0, curb + 0.2]), "not on the curb");
    assert!(!paved.holds([0.0, curb + 2.0]), "bike lane stays clear");
    assert!(
        paved.holds([0.0, curb + 6.0]),
        "sidewalk stays where mapped"
    );
    assert!(
        !drawn.joint.is_empty(),
        "detached sidewalk keeps slab joints"
    );
}

#[test]
fn a_bus_island_sidewalk_between_a_street_and_a_bike_lane_keeps_both_clear() {
    let width = 12.0;
    let curb = width / 2.0;
    let drawn = shapes(&Ways {
        streets: vec![crate::Street {
            line: vec![[-60.0, 0.0], [60.0, 0.0]],
            width,
        }],
        paths: vec![Path {
            line: vec![[-60.0, curb + 2.6], [60.0, curb + 2.6]],
            footing: Footing::Cycle,
            surface: None,
            oneway: false,
            paint: None,
        }],
        sidewalks: vec![
            crate::Walk {
                line: vec![[-20.0, curb + 1.0], [20.0, curb + 1.0]],
                surface: None,
            },
            crate::Walk {
                line: vec![[-60.0, curb + 7.5], [60.0, curb + 7.5]],
                surface: None,
            },
        ],
        ..Ways::default()
    });
    let paved: Vec<_> = drawn
        .sidewalk
        .iter()
        .flat_map(|s| s.of.iter().cloned())
        .collect();
    let paved = crate::plane::Cutter::new(&paved);
    assert!(paved.holds([0.0, curb + 0.5]), "island stays at the curb");
    assert!(!paved.holds([0.0, curb + 2.6]), "bike lane stays clear");
    assert!(paved.holds([0.0, curb + 7.5]), "main sidewalk stays paved");
}

#[test]
fn a_sidewalk_at_a_curb_with_a_park_bike_path_behind_it_stays_at_the_curb() {
    let width = 12.0;
    let curb = width / 2.0;
    let drawn = shapes(&Ways {
        streets: vec![crate::Street {
            line: vec![[-60.0, 0.0], [60.0, 0.0]],
            width,
        }],
        sidewalks: vec![crate::Walk {
            line: vec![[-60.0, curb + 1.5], [60.0, curb + 1.5]],
            surface: None,
        }],
        paths: vec![Path {
            line: vec![[-60.0, curb + 5.5], [60.0, curb + 5.5]],
            footing: Footing::Cycle,
            surface: None,
            oneway: false,
            paint: None,
        }],
        ..Ways::default()
    });
    let paved: Vec<_> = drawn
        .sidewalk
        .iter()
        .flat_map(|s| s.of.iter().cloned())
        .collect();
    let paved = crate::plane::Cutter::new(&paved);
    assert!(paved.holds([0.0, curb + 0.1]), "touches the curb");
    assert!(paved.holds([0.0, curb + 2.4]), "full curb sidewalk width");
}

#[test]
fn a_sidewalk_behind_a_bike_lane_joins_the_cross_street_sidewalk_without_covering_the_bike_lane() {
    let width = 12.0;
    let curb = width / 2.0;
    let drawn = shapes(&Ways {
        streets: vec![
            crate::Street {
                line: vec![[-60.0, 0.0], [60.0, 0.0]],
                width,
            },
            crate::Street {
                line: vec![[0.0, -60.0], [0.0, 60.0]],
                width,
            },
        ],
        paths: vec![Path {
            line: vec![[curb + 0.5, curb + 1.8], [60.0, curb + 1.8]],
            footing: Footing::Cycle,
            surface: None,
            oneway: false,
            paint: None,
        }],
        sidewalks: vec![
            crate::Walk {
                line: vec![[curb + 1.5, curb + 5.5], [60.0, curb + 5.5]],
                surface: None,
            },
            crate::Walk {
                line: vec![[curb + 1.5, curb + 5.5], [curb + 1.5, 60.0]],
                surface: None,
            },
        ],
        ..Ways::default()
    });
    let paved: Vec<_> = drawn
        .sidewalk
        .iter()
        .flat_map(|s| s.of.iter().cloned())
        .collect();
    let paved = crate::plane::Cutter::new(&paved);
    assert!(
        !paved.holds([30.0, curb + 0.2]),
        "no curb sidewalk mid-block"
    );
    for x in [12.0, 15.0, 30.0] {
        assert!(!paved.holds([x, curb + 1.8]), "bike lane clear at x={x}");
    }
    assert!(paved.holds([30.0, curb + 5.5]), "detached sidewalk paved");
    assert!(
        paved.holds([curb + 1.5, 30.0]),
        "cross street curb sidewalk paved"
    );
}

#[test]
fn a_sidewalk_beside_a_bike_lane_grazing_the_curb_stays_clear() {
    let width = 12.0;
    let curb = width / 2.0;
    let drawn = shapes(&Ways {
        streets: vec![crate::Street {
            line: vec![[-60.0, 0.0], [60.0, 0.0]],
            width,
        }],
        paths: vec![Path {
            line: vec![[-60.0, curb - 0.2], [60.0, curb - 0.2]],
            footing: Footing::Cycle,
            surface: None,
            oneway: false,
            paint: None,
        }],
        sidewalks: vec![crate::Walk {
            line: vec![[-60.0, curb + 3.5], [60.0, curb + 3.5]],
            surface: None,
        }],
        ..Ways::default()
    });
    let paved: Vec<_> = drawn
        .sidewalk
        .iter()
        .flat_map(|s| s.of.iter().cloned())
        .collect();
    let paved = crate::plane::Cutter::new(&paved);
    assert!(!paved.holds([0.0, curb + 0.5]), "not pulled over curb");
    assert!(
        paved.holds([0.0, curb + 3.5]),
        "sidewalk stays where mapped"
    );
}

#[test]
fn a_bike_lane_well_inside_the_road_does_not_detach_a_normal_curb_sidewalk() {
    let width = 12.0;
    let curb = width / 2.0;
    let drawn = shapes(&Ways {
        streets: vec![crate::Street {
            line: vec![[-60.0, 0.0], [60.0, 0.0]],
            width,
        }],
        paths: vec![Path {
            line: vec![[-60.0, curb - 1.2], [60.0, curb - 1.2]],
            footing: Footing::Cycle,
            surface: None,
            oneway: false,
            paint: None,
        }],
        sidewalks: vec![crate::Walk {
            line: vec![[-60.0, curb + 1.5], [60.0, curb + 1.5]],
            surface: None,
        }],
        ..Ways::default()
    });
    let paved: Vec<_> = drawn
        .sidewalk
        .iter()
        .flat_map(|s| s.of.iter().cloned())
        .collect();
    let paved = crate::plane::Cutter::new(&paved);
    assert!(paved.holds([0.0, curb + 0.1]), "normal curb sidewalk snaps");
}

#[test]
fn a_parallel_bike_lane_inside_a_streets_drawn_width_stays_drawn_and_stops_at_cross_streets() {
    let width = 12.0;
    let drawn = shapes(&Ways {
        streets: vec![
            crate::Street {
                line: vec![[-60.0, 0.0], [60.0, 0.0]],
                width,
            },
            crate::Street {
                line: vec![[0.0, -60.0], [0.0, 60.0]],
                width,
            },
        ],
        paths: vec![Path {
            // Parallel to the east-west street and inside its 6.0 m drawn half-width.
            line: vec![[-60.0, 4.8], [60.0, 4.8]],
            footing: Footing::Cycle,
            surface: None,
            oneway: false,
            paint: None,
        }],
        ..Ways::default()
    });
    let cycle_paths: Vec<_> = drawn
        .path
        .iter()
        .filter(|path| path.footing == Footing::Cycle)
        .collect();
    assert_eq!(cycle_paths.len(), 2, "kept on both sides of cross street");
    let min_x = |p: &Path| p.line.iter().map(|pt| pt[0]).fold(f64::MAX, f64::min);
    let max_x = |p: &Path| p.line.iter().map(|pt| pt[0]).fold(f64::MIN, f64::max);
    assert!(
        cycle_paths
            .iter()
            .any(|p| min_x(p) <= -59.0 && (max_x(p) + 6.0).abs() < 0.5),
        "left block kept up to cross-street curb"
    );
    assert!(
        cycle_paths
            .iter()
            .any(|p| (min_x(p) - 6.0).abs() < 0.5 && max_x(p) >= 59.0),
        "right block kept from cross-street curb"
    );
    assert!(
        drawn
            .crossing
            .iter()
            .any(|c| c.style.as_deref() == Some("cycle")),
        "implicit bike crossing emitted over cross street"
    );
}

#[test]
fn a_short_sidewalk_behind_a_bike_lane_is_kept() {
    let width = 12.0;
    let curb = width / 2.0;
    let drawn = shapes(&Ways {
        streets: vec![crate::Street {
            line: vec![[-60.0, 0.0], [60.0, 0.0]],
            width,
        }],
        paths: vec![Path {
            line: vec![[-60.0, curb + 2.0], [60.0, curb + 2.0]],
            footing: Footing::Cycle,
            surface: None,
            oneway: false,
            paint: None,
        }],
        sidewalks: vec![crate::Walk {
            line: vec![[0.0, curb + 6.0], [2.5, curb + 6.0]],
            surface: None,
        }],
        ..Ways::default()
    });
    let paved: Vec<_> = drawn
        .sidewalk
        .iter()
        .flat_map(|s| s.of.iter().cloned())
        .collect();
    let paved = crate::plane::Cutter::new(&paved);
    assert!(!paved.holds([1.25, curb + 0.2]), "not pulled onto the curb");
    assert!(!paved.holds([1.25, curb + 2.0]), "bike lane stays clear");
    assert!(
        paved.holds([1.25, curb + 6.0]),
        "short detached sidewalk is preserved"
    );
}

#[test]
fn a_bike_path_beside_a_street_has_a_curb_on_its_street_side() {
    let path = |oneway| Path {
        line: vec![[0.0, 5.0], [100.0, 5.0]],
        footing: Footing::Cycle,
        surface: None,
        oneway,
        paint: None,
    };
    let mut ways = Ways {
        paths: vec![path(false)],
        streets: vec![
            Street {
                line: vec![[0.0, 0.0], [100.0, 0.0]],
                width: 12.0,
            },
            Street {
                line: vec![[50.0, -30.0], [50.0, 30.0]],
                width: 12.0,
            },
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    // Between the path and the street's middle, and open where the other street crosses.
    assert_eq!(drawn.cycle_curb.len(), 2, "{:?}", drawn.cycle_curb);
    for point in drawn.cycle_curb.iter().flatten() {
        assert!((point[1] - 3.7).abs() < 0.2, "{point:?}");
        assert!((point[0] - 50.0).abs() > 6.0, "{point:?}");
    }
    assert!(!drawn.cycle.is_empty());
    // One way has no line down its middle.
    ways.paths = vec![path(true)];
    let drawn = shapes(&ways);
    assert!(drawn.cycle.is_empty());
    assert!(drawn.path.iter().all(|path| path.oneway));
}

#[test]
fn a_bike_path_away_from_any_street_has_no_curb() {
    let ways = Ways {
        paths: vec![Path {
            line: vec![[0.0, 40.0], [100.0, 40.0]],
            footing: Footing::Cycle,
            surface: None,
            oneway: false,
            paint: None,
        }],
        streets: vec![Street {
            line: vec![[0.0, 0.0], [100.0, 0.0]],
            width: 12.0,
        }],
        ..Ways::default()
    };
    assert!(shapes(&ways).cycle_curb.is_empty());
}

#[test]
fn a_painted_path_says_so_where_it_is_painted() {
    let ways = Ways {
        paths: vec![Path {
            line: vec![[0.0, 0.0], [40.0, 0.0]],
            footing: Footing::Trail,
            surface: None,
            oneway: false,
            paint: None,
        }],
        painted_paths: vec![crate::Styled {
            of: vec![[0.0, 0.5], [20.0, 0.5]],
            style: Some("split green".to_owned()),
        }],
        ..Ways::default()
    };
    let paths = shapes(&ways).path;
    let painted: Vec<_> = paths.iter().filter(|p| p.paint.is_some()).collect();
    assert_eq!(painted.len(), 1, "{paths:?}");
    assert_eq!(painted[0].footing, Footing::Cycle);
    assert!((line_length(&painted[0].line) - 20.0).abs() < 4.0);
    assert!(
        paths
            .iter()
            .any(|p| p.footing == Footing::Trail && p.paint.is_none())
    );
}

#[test]
fn a_bike_path_that_slants_onto_a_street_stops_at_its_edge() {
    let (sin, cos) = 40.0_f64.to_radians().sin_cos();
    let drawn = shapes(&Ways {
        streets: vec![Street {
            line: vec![[-60.0, 0.0], [60.0, 0.0]],
            width: 12.0,
        }],
        paths: vec![Path {
            // Up to the street and on to its middle, where the bikes join the traffic.
            line: vec![
                [-40.0 * cos, -40.0 * sin],
                [-8.0 * cos, -8.0 * sin],
                [0.0, 0.0],
            ],
            footing: Footing::Cycle,
            surface: None,
            oneway: false,
            paint: None,
        }],
        ..Ways::default()
    });
    let drawn_in_road = drawn
        .path
        .iter()
        .flat_map(|path| path.line.iter())
        .any(|p| p[1] > -5.0);
    assert!(!drawn_in_road);
}

#[test]
fn paths_that_go_on_are_one_line_and_only_an_end_that_stops_is_marked() {
    let foot = |line: &[Point]| Path {
        line: line.to_vec(),
        footing: Footing::Foot,
        surface: None,
        oneway: false,
        paint: None,
    };
    let mut ways = Ways {
        // Mapped in two parts, round a corner.
        paths: vec![
            foot(&[[0.0, 0.0], [20.0, 0.0]]),
            foot(&[[20.0, 0.0], [20.0, 20.0]]),
        ],
        ..Ways::default()
    };
    let drawn = shapes(&ways);
    assert_eq!(drawn.path.len(), 1);
    assert_eq!(drawn.path_end.len(), 2);
    // A third comes off the middle of the first: its far end stops, and no other does anew.
    ways.paths = vec![
        foot(&[[0.0, 0.0], [10.0, 0.0], [20.0, 0.0]]),
        foot(&[[10.0, 0.0], [10.0, 20.0]]),
    ];
    let mut ends: Vec<Point> = shapes(&ways)
        .path_end
        .iter()
        .map(|end| end.line[0])
        .collect();
    ends.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    assert_eq!(ends, [[0.0, 0.0], [10.0, 20.0], [20.0, 0.0]]);
}

#[test]
fn a_raised_path_reaches_the_sidewalk_drawn_for_the_one_it_is_mapped_onto() {
    // Mapped 6.4 m out from the curb, where the sidewalk is drawn, and met aslant.
    let (half, out) = (5.0, 5.0 + 6.4);
    let drawn = shapes(&Ways {
        streets: vec![crate::Street {
            line: vec![[-60.0, 0.0], [60.0, 0.0]],
            width: half * 2.0,
        }],
        sidewalks: vec![crate::Walk {
            line: vec![[-60.0, out], [60.0, out]],
            surface: None,
        }],
        walkways: vec![crate::Styled {
            of: vec![[17.3, out + 10.0], [0.0, out]],
            style: Some("footway".to_owned()),
        }],
        ..Ways::default()
    });
    let [walkway] = &drawn.walkway[..] else {
        panic!("one walkway");
    };
    let nearest = walkway.line.iter().map(|p| p[1]).fold(f64::MAX, f64::min);
    assert!(nearest < half + crate::SIDEWALK, "{nearest}");
}

#[test]
fn only_a_plain_path_that_goes_on_lies_over_a_gravel_one_that_meets_it() {
    // One path goes through and the other ends on the middle of it.
    let through = [[0.0, 0.0], [20.0, 0.0], [40.0, 0.0]];
    let ending = [[20.0, 0.0], [20.0, 20.0]];
    let drawn = |plain: &[Point], gravel: &[Point]| {
        let foot = |line: &[Point]| Path {
            line: line.to_vec(),
            footing: Footing::Foot,
            surface: None,
            oneway: false,
            paint: None,
        };
        shapes(&Ways {
            paths: vec![foot(plain), foot(gravel)],
            surfaced_paths: vec![crate::Styled {
                of: gravel.to_vec(),
                style: Some("gravel".to_owned()),
            }],
            ..Ways::default()
        })
    };
    // Gravel ends on a plain path: a short piece of the plain one goes over its end.
    let over = drawn(&through, &ending).path_over;
    let [piece] = &over[..] else {
        panic!("one piece, not {over:?}");
    };
    assert!((line_length(&piece.line) - 2.4).abs() < 0.2, "{piece:?}");
    assert!(
        piece
            .line
            .iter()
            .all(|p| p[1] == 0.0 && (p[0] - 20.0).abs() < 1.5)
    );
    // A plain path ends on a gravel one: nothing goes over, so it stops at the gravel's edge.
    assert!(drawn(&ending, &through).path_over.is_empty());
}
