use super::*;
use crate::plane::area;

fn track(stands: &str, line: &[[f64; 2]]) -> Track {
    Track {
        line: line.to_vec(),
        stands: stands.to_owned(),
        service: false,
        gauge: 1.435,
    }
}

fn drawn(tracks: Vec<Track>) -> Shapes {
    shapes(&Ways {
        tracks,
        ..Ways::default()
    })
}

fn total(shapes: &[Shape]) -> f64 {
    shapes.iter().map(area).sum()
}

#[test]
fn tracks_side_by_side_share_a_bed() {
    let rails = drawn(vec![
        track("ground", &[[-20.0, 0.0], [20.0, 0.0]]),
        track("ground", &[[-20.0, 4.0], [20.0, 4.0]]),
    ])
    .rails;
    assert_eq!(rails.bed[0].len(), 1);
    assert_eq!(rails.track[0].len(), 2);
    assert!(rails.bank[0].is_empty());
}

#[test]
fn an_embankment_has_slopes_that_stop_at_the_bridge() {
    let rails = drawn(vec![
        track("embankment", &[[-40.0, 0.0], [0.0, 0.0]]),
        track("bridge", &[[0.0, 0.0], [40.0, 0.0]]),
    ])
    .rails;
    assert!(total(&rails.bank[0]) > 100.0);
    // The side away from the light is the south one, along a track that runs east.
    assert!(rails.bank[1].iter().flatten().flatten().all(|p| p[1] < 0.0));
    assert!(rails.bank[0].iter().flatten().flatten().all(|p| p[0] < 4.0));
    assert_eq!((rails.bridge.len(), rails.track[1].len()), (1, 1));
}

#[test]
fn a_slope_ends_square_where_its_track_does() {
    let rails = drawn(vec![track("cutting", &[[-40.0, 0.0], [0.0, 0.0]])]).rails;
    let ends = |p: &[f64; 2]| (-40.1..0.1).contains(&p[0]);
    assert!(total(&rails.bank[0]) > 100.0);
    assert!(rails.bank[0].iter().flatten().flatten().all(ends));
}

#[test]
fn tracks_in_one_cutting_have_no_slope_between_them() {
    // 6 m from middle to middle leaves more than the usual gap between two beds.
    let rails = drawn(vec![
        track("cutting", &[[-40.0, 0.0], [40.0, 0.0]]),
        track("cutting", &[[-40.0, 6.0], [40.0, 6.0]]),
    ])
    .rails;
    assert_eq!(rails.bed[0].len(), 1);
    let between = |p: &[f64; 2]| p[1] > 0.5 && p[1] < 5.5 && p[0].abs() < 30.0;
    assert!(!rails.bank[0].iter().flatten().flatten().any(between));
}

#[test]
fn a_path_under_a_railway_bridge_is_out_of_sight() {
    let outline = vec![vec![[-20.0, -5.0], [20.0, -5.0], [20.0, 5.0], [-20.0, 5.0]]];
    let path = |line: &[[f64; 2]]| Styled {
        of: line.to_vec(),
        style: Some("cycleway".to_owned()),
    };
    let drawn = shapes(&Ways {
        tracks: vec![track("bridge", &[[-30.0, 0.0], [30.0, 0.0]])],
        areas: vec![Area {
            shape: outline,
            tile: [0, 0],
        }],
        walkways: vec![path(&[[-18.0, -4.0], [18.0, 4.0]])],
        ..Ways::default()
    });
    assert!(drawn.walkway.is_empty() && drawn.span.is_empty());
    assert!(total(&drawn.rails.bridge) > 300.0);
}

#[test]
fn a_path_carried_beside_the_tracks_stays() {
    let outline = vec![vec![[-20.0, -5.0], [20.0, -5.0], [20.0, 5.0], [-20.0, 5.0]]];
    let drawn = shapes(&Ways {
        tracks: vec![track("bridge", &[[-30.0, 0.0], [30.0, 0.0]])],
        areas: vec![Area {
            shape: outline,
            tile: [0, 0],
        }],
        walkways: vec![Styled {
            of: vec![[-18.0, -3.0], [18.0, -3.0]],
            style: Some("cycleway".to_owned()),
        }],
        ..Ways::default()
    });
    assert_eq!(drawn.walkway.len(), 1);
}

#[test]
fn no_names_are_written_through_a_railway_bridge() {
    let outline = vec![vec![[-20.0, -5.0], [20.0, -5.0], [20.0, 5.0], [-20.0, 5.0]]];
    let drawn = shapes(&Ways {
        tracks: vec![track("bridge", &[[-30.0, 0.0], [30.0, 0.0]])],
        areas: vec![Area {
            shape: outline,
            tile: [0, 0],
        }],
        walkways: vec![Styled {
            of: vec![[-18.0, -3.0], [18.0, -3.0]],
            style: Some("cycleway".to_owned()),
        }],
        streets: vec![Street {
            line: vec![[0.0, -30.0], [0.0, 30.0]],
            width: 8.0,
        }],
        ..Ways::default()
    });
    assert!(!drawn.name_clear.is_empty());
}

#[test]
fn a_track_without_its_tags_is_drawn_over_a_lane() {
    let drawn = shapes(&Ways {
        lanes: vec![Street {
            line: vec![[0.0, -30.0], [0.0, 30.0]],
            width: 4.0,
        }],
        rail_lines: vec![vec![[-30.0, 0.0], [30.0, 0.0]]],
        ..Ways::default()
    });
    assert_eq!(drawn.rails.plain.len(), 1);
}

#[test]
fn a_track_in_a_tunnel_has_no_bed() {
    let rails = drawn(vec![track("tunnel", &[[-20.0, 0.0], [20.0, 0.0]])]).rails;
    assert!(rails.bed[0].is_empty() && rails.track[0].is_empty());
    assert_eq!(rails.tunnel.len(), 1);
}

#[test]
fn both_walls_of_a_cutting_end_together_where_it_runs_into_tracks_on_the_ground() {
    // A cutting that leaves the tracks on the ground at a slant, and one on its own.
    let rails = drawn(vec![
        track("ground", &[[-100.0, 0.0], [100.0, 0.0]]),
        track("cutting", &[[0.0, 0.0], [-100.0, 20.0]]),
    ])
    .rails;
    let reaches = |north: bool| {
        rails.bank[0]
            .iter()
            .flatten()
            .flatten()
            // Each wall by the side of the slanting line it is on.
            .filter(|p| (p[1] > -0.2 * p[0]) == north)
            .map(|p| p[0])
            .fold(f64::MIN, f64::max)
    };
    let (north, south) = (reaches(true), reaches(false));
    assert!((north - south).abs() < 3.0, "{north} {south}");
    assert!((-45.0..-20.0).contains(&north), "{north}");
    let alone = drawn(vec![track("cutting", &[[0.0, 0.0], [-100.0, 20.0]])]).rails;
    let end = alone.bank[0].iter().flatten().flatten().map(|p| p[0]);
    assert!(end.fold(f64::MIN, f64::max) > -2.0);
}
