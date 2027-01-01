//! Crossings drawn as one thing where they meet: bike crossings that turn a corner, and the two
//! diagonals of a junction that people walk across both ways.

use crate::{
    Crossing, Line, Point,
    plane::{along, cross, dot, length, line_length, nearest, sub, unit},
};

/// A crosswalk this near another's middle, and heading its way, is the same one.
const SAME: f64 = 3.0;
/// What is left of a crossing after its mapped part is taken is dropped when shorter than this.
const STUB: f64 = 2.5;
/// Two bike crossings whose ends are this close are one that turns.
const TURN: f64 = 4.5;
/// How far each side of a corner a bike crossing that turns there has no other point,
const ROOM: f64 = 2.5;
/// and half of a bike crossing's band is this many pixels of the map at zoom 18, as it is painted.
const BAND: f64 = 4.25;
/// One that goes on further than this past the corner is drawn on to where it leads.
const PAST_CORNER: f64 = 1.5;
/// A diagonal is at least this long, in metres,
const DIAGONAL: f64 = 10.0;
/// and half as wide as this is painted.
const HALF: f64 = 1.8;
/// A side with no crosswalk is closed this far in from the corners.
const BARE: f64 = 0.5;
/// The shortest edge of a painted triangle.
const EDGE: f64 = 1.5;

/// Whether `a` lies along `b`: its middle on it and heading the same way.
pub(crate) fn same_course(a: &Line, b: &Line, near: f64) -> bool {
    let (Some(first), Some(last)) = (a.first(), a.last()) else {
        return false;
    };
    let middle = along(*first, sub(*last, *first), 0.5);
    let Some(way) = unit(sub(*last, *first)) else {
        return false;
    };
    b.windows(2).any(|step| {
        nearest(middle, step[0], step[1]).1 < near
            && unit(sub(step[1], step[0])).is_some_and(|other| dot(way, other).abs() > 0.8)
    })
}

/// Whether crossing `a` is part of the step `b`: it heads its way and its middle lies on it, not
/// only near one of its ends.
fn part_of(a: &Line, b: &Line) -> bool {
    let [from, to] = [b[0], b[b.len() - 1]];
    let way = sub(to, from);
    let middle = along(a[0], sub(a[a.len() - 1], a[0]), 0.5);
    let share = dot(sub(middle, from), way) / dot(way, way);
    (0.0..=1.0).contains(&share) && same_course(a, b, SAME)
}

/// Drops what the basemap draws of a crossing where the markings already have it, with what is
/// painted there. A basemap crossing can turn a corner that the markings have as two, and reach
/// further than what they have of it: then it is drawn whole, in their paint.
pub(crate) fn once(all: Vec<Crossing>) -> Vec<Crossing> {
    let (mut said, basemap): (Vec<Crossing>, Vec<Crossing>) =
        all.into_iter().partition(|c| c.style.is_some());
    let mut left = Vec::new();
    // The steps drawn whole in the paint of a part of them, which then isn't drawn itself.
    let mut whole: Vec<Crossing> = Vec::new();
    // A bike crossing beside a crosswalk is not that crosswalk.
    let walked = |c: &&Crossing| c.style.as_deref() != Some("cycle");
    for crossing in basemap {
        // The runs of the steps that no mapped paint lies along.
        let mut runs: Vec<Line> = Vec::new();
        let mut on = false;
        for step in crossing.line.windows(2) {
            let step = step.to_vec();
            let paint = |share: f64| {
                let at = along(step[0], sub(step[1], step[0]), share);
                let way = vec![
                    sub(at, sub(step[1], step[0])),
                    along(at, sub(step[1], step[0]), 1.0),
                ];
                said.iter()
                    .filter(walked)
                    .find(|c| same_course(&way, &c.line, SAME))
                    .map(|c| c.style.clone())
            };
            let found = [0.15, 0.5, 0.85].map(paint);
            let hits = found.iter().flatten().count();
            // A mapped part of this step has its middle on it. One that only reaches it from
            // further on is another crossing, and says nothing of this one's paint.
            let part = said
                .iter()
                .filter(walked)
                .find(|c| part_of(&c.line, &step))
                .map(|c| c.style.clone());
            if hits < 3 && part.is_none() {
                match runs.last_mut() {
                    Some(run) if on => run.push(step[1]),
                    _ => runs.push(step),
                }
                on = true;
                continue;
            }
            on = false;
            if let Some(style) = part.filter(|_| hits < 3) {
                whole.push(Crossing { line: step, style });
            }
        }
        let untouched = runs.len() == 1 && runs[0].len() == crossing.line.len();
        left.extend(
            runs.into_iter()
                .filter(|run| untouched || line_length(run) > STUB)
                .map(|line| Crossing { line, style: None }),
        );
    }
    said.retain(|c| !walked(&c) || !whole.iter().any(|w| part_of(&c.line, &w.line)));
    said.append(&mut whole);
    said.append(&mut left);
    said
}

/// Where the lines through `a` and `b`, heading `d` and `e`, meet.
fn met(a: Point, d: Point, b: Point, e: Point) -> Option<Point> {
    let turn = cross(d, e);
    (turn.abs() > 0.3).then(|| along(a, d, cross(sub(b, a), e) / turn))
}

/// Half as wide as a bike crossing's band is painted, in metres on the ground. The paint is drawn
/// in pixels, and a pixel covers more ground the further south a place is.
fn half_band(latitude: f64) -> f64 {
    let pixel = 40_075_016.686 * latitude.to_radians().cos() / (512.0 * f64::from(1_u32 << 18));
    BAND * pixel
}

/// A bike crossing that goes on past a corner: the corner, and which way it goes on.
type Past = (Point, Point, Line);

/// `a` and `b` as one line, where an end of each comes to a corner or they run on, and what of
/// each goes on past that corner, to the path it leads to.
fn turned(a: &Line, b: &Line, half: f64) -> Option<(Line, Vec<Past>)> {
    let ways = [false, true]
        .into_iter()
        .flat_map(|x| [false, true].map(|y| (x, y)));
    for (x, y) in ways {
        let (mut a, mut b) = (a.clone(), b.clone());
        if x {
            a.reverse();
        }
        if y {
            b.reverse();
        }
        // `a` ends where `b` begins.
        let (n, end, start) = (a.len(), *a.last()?, b[0]);
        if length(sub(end, start)) > TURN {
            continue;
        }
        let out = unit(sub(end, a[n - 2]))?;
        let on = unit(sub(b[1], start))?;
        if let Some(corner) = met(end, out, start, on) {
            if length(sub(corner, end)) <= TURN && length(sub(corner, start)) <= TURN {
                return Some(cornered(a, b, corner, [out, on], half));
            }
        } else if dot(out, on) >= 0.9 && cross(out, sub(start, end)).abs() <= 1.0 {
            // Only what goes on past `a`: a point again, or behind, would double back.
            a.extend(b.into_iter().filter(|p| dot(sub(*p, end), out) > 0.01));
            return Some((a, Vec::new()));
        }
    }
    None
}

/// `a`, which heads `out` into `corner`, and `b`, which heads `on` out of it, as one line with a
/// square turn there.
fn cornered(
    mut a: Line,
    mut b: Line,
    corner: Point,
    [out, on]: [Point; 2],
    half: f64,
) -> (Line, Vec<Past>) {
    let mut past = Vec::new();
    if let Some(&end) = a.last()
        && dot(sub(end, corner), out) > PAST_CORNER
    {
        past.push((corner, out, vec![along(corner, out, half), end]));
    }
    if dot(sub(b[0], corner), on) < -PAST_CORNER {
        let back = [-on[0], -on[1]];
        past.push((corner, back, vec![along(corner, back, half), b[0]]));
    }
    // No point near the corner, which would double back on itself at the turn.
    while a.len() > 1 && dot(sub(a[a.len() - 1], corner), out) > -ROOM {
        a.pop();
    }
    while b.len() > 1 && dot(sub(b[0], corner), on) < ROOM {
        b.remove(0);
    }
    a.push(corner);
    a.extend(b);
    (a, past)
}

/// The edges of a band that turns, `half` its width to each side of `line`, as lines of their own that
/// stop at each corner: a dashed line set off from its band, or turning with it, smears there.
/// None runs across the mouth of the band going on past a corner.
fn edges(line: &Line, past: &[Past], half: f64) -> Vec<Line> {
    let ways: Vec<Point> = line
        .windows(2)
        .filter_map(|step| unit(sub(step[1], step[0])))
        .collect();
    if ways.len() + 1 != line.len() {
        return Vec::new();
    }
    let left = |way: Point| [-way[1], way[0]];
    let mut out = Vec::new();
    for side in [half, -half] {
        let mut edge: Line = vec![along(line[0], left(ways[0]), side)];
        for at in 1..ways.len() {
            let (before, after) = (ways[at - 1], ways[at]);
            let (m, n) = (left(before), left(after));
            let reach = side / (1.0 + dot(m, n)).max(0.5);
            let mitre = along(line[at], [m[0] + n[0], m[1] + n[1]], reach);
            // The outside of the turn, where the band going on has its mouth.
            let outside = cross(before, after) * side < 0.0;
            let on = past
                .iter()
                .filter(|(corner, ..)| outside && length(sub(*corner, line[at])) < 0.1)
                .map(|(_, way, _)| *way);
            let [mut ends, mut starts] = [mitre, mitre];
            for way in on {
                if dot(way, before) > 0.9 {
                    starts = along(starts, after, half * 2.0);
                } else {
                    ends = along(ends, before, -half * 2.0);
                }
            }
            edge.push(ends);
            if dot(before, after) < 0.7 || length(sub(starts, ends)) > 0.01 {
                out.push(std::mem::replace(&mut edge, vec![starts]));
            }
        }
        edge.push(along(
            line[line.len() - 1],
            left(ways[ways.len() - 1]),
            side,
        ));
        out.push(edge);
    }
    out
}

/// Whether a line turns more than half a right angle at any of its points.
fn turns(line: &Line) -> bool {
    line.windows(3).any(
        |at| match (unit(sub(at[1], at[0])), unit(sub(at[2], at[1]))) {
            (Some(before), Some(after)) => dot(before, after) < 0.7,
            _ => false,
        },
    )
}

/// The bike crossings, those that meet made one. A band that turns is drawn as it is, with its
/// edges as lines of their own.
fn bike_corners(all: &mut Vec<Crossing>, half: f64) {
    let cycle = |c: &Crossing| c.style.as_deref() == Some("cycle") && c.line.len() >= 2;
    let mut past: Vec<Past> = Vec::new();
    let mut at = 0;
    while at < all.len() {
        let found = cycle(&all[at])
            .then(|| {
                (at + 1..all.len()).find_map(|other| {
                    let joined = cycle(&all[other])
                        .then(|| turned(&all[at].line, &all[other].line, half))
                        .flatten()?;
                    Some((other, joined))
                })
            })
            .flatten();
        match found {
            Some((other, (line, on))) => {
                all[at].line = line;
                all.remove(other);
                past.extend(on);
            }
            None => at += 1,
        }
    }
    let painted = |line: Line, style: &str| Crossing {
        line,
        style: Some(style.to_owned()),
    };
    let mut round = Vec::new();
    for band in all.iter_mut().filter(|c| cycle(c) && turns(&c.line)) {
        band.style = Some("turn".to_owned());
        round.extend(edges(&band.line, &past, half));
    }
    all.extend(round.into_iter().map(|line| painted(line, "edge")));
    all.extend(past.into_iter().map(|(.., line)| painted(line, "cycle")));
}

/// Where two long crosswalks cross each other near their middles, and that point.
fn diagonals(a: &Crossing, b: &Crossing) -> Option<Point> {
    let plain = |c: &Crossing| {
        // Only where no pattern is said: a diagonal said to be lines is two lines.
        matches!(c.style.as_deref(), None | Some("unknown" | "marked"))
            && c.line.len() >= 2
            && line_length(&c.line) > DIAGONAL
    };
    if !plain(a) || !plain(b) {
        return None;
    }
    let ends = |c: &Crossing| [c.line[0], c.line[c.line.len() - 1]];
    let ([p, q], [r, s]) = (ends(a), ends(b));
    let (d, e) = (unit(sub(q, p))?, unit(sub(s, r))?);
    let centre = met(p, d, r, e).filter(|_| dot(d, e).abs() < 0.6)?;
    let middle = |from: Point, to: Point| {
        let share = dot(sub(centre, from), sub(to, from)) / dot(sub(to, from), sub(to, from));
        (0.35..=0.65).contains(&share)
    };
    (middle(p, q) && middle(r, s)).then_some(centre)
}

/// The four triangles between two diagonals and the sides of the junction: the diagonals' edges,
/// closed along each side, inside the crosswalk where `others` has one there.
fn triangles(centre: Point, a: &Line, b: &Line, others: &[Crossing]) -> Vec<Crossing> {
    let mut corners = [a[0], a[a.len() - 1], b[0], b[b.len() - 1]];
    let bearing = |p: Point| (p[1] - centre[1]).atan2(p[0] - centre[0]);
    corners.sort_by(|p, q| bearing(*p).total_cmp(&bearing(*q)));
    let triangle = |at: usize| {
        let (p, q) = (corners[at], corners[(at + 1) % 4]);
        let (u, v) = (unit(sub(p, centre))?, unit(sub(q, centre))?);
        let side = unit(sub(q, p))?;
        // Across from `from` towards `to`.
        let across = |from: Point, to: Point| unit(sub(to, along([0.0, 0.0], from, dot(to, from))));
        let (first, second) = (
            along(centre, across(u, v)?, HALF),
            along(centre, across(v, u)?, HALF),
        );
        let inward = {
            let normal = [-side[1], side[0]];
            let facing = dot(normal, sub(centre, p)).signum();
            let chord = vec![p, q];
            let walked = others.iter().any(|c| {
                c.style.as_deref() != Some("none") && same_course(&c.line, &chord, HALF * 2.0)
            });
            let depth = if walked { HALF + BARE } else { BARE };
            along(p, [normal[0] * facing, normal[1] * facing], depth)
        };
        let apex = met(first, u, second, v)?;
        let (one, other) = (met(first, u, inward, side)?, met(second, v, inward, side)?);
        let open = dot(sub(one, apex), u) > EDGE && dot(sub(other, apex), v) > EDGE;
        open.then(|| Crossing {
            line: vec![apex, one, other, apex],
            style: Some("box".to_owned()),
        })
    };
    (0..4).filter_map(triangle).collect()
}

/// What is painted where crossings meet, at a place this many degrees north.
pub(crate) fn painted(mut all: Vec<Crossing>, latitude: f64) -> Vec<Crossing> {
    bike_corners(&mut all, half_band(latitude));
    let found = (0..all.len()).find_map(|one| {
        (one + 1..all.len())
            .find_map(|other| Some((one, other, diagonals(&all[one], &all[other])?)))
    });
    let Some((one, other, centre)) = found else {
        return all;
    };
    let (b, a) = (all.remove(other), all.remove(one));
    let boxes = triangles(centre, &a.line, &b.line, &all);
    let mut out = painted(all, latitude);
    // Fewer than four would read as a mistake, so the diagonals stay.
    if boxes.len() < 4 {
        out.extend([a, b]);
    } else {
        out.extend(boxes);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Vancouver.
    const NORTH: f64 = 49.3;

    fn crossing(line: &[Point], style: Option<&str>) -> Crossing {
        Crossing {
            line: line.to_vec(),
            style: style.map(str::to_owned),
        }
    }

    #[test]
    fn bike_crossings_that_meet_at_a_corner_are_one_line_with_a_square_turn() {
        let drawn = painted(
            vec![
                crossing(&[[0.0, 8.0], [10.0, 8.0]], Some("cycle")),
                crossing(&[[11.0, -8.0], [11.0, 6.0]], Some("cycle")),
            ],
            NORTH,
        );
        // The band, and each of its edges in two, up to the corner and on from it.
        assert_eq!(drawn.len(), 5);
        assert_eq!(drawn[0].style.as_deref(), Some("turn"));
        let half = half_band(NORTH);
        let outer = [11.0 + half, 8.0 + half];
        assert!(drawn[1..].iter().any(|edge| {
            edge.style.as_deref() == Some("edge")
                && edge.line.iter().any(|p| length(sub(*p, outer)) < 0.01)
        }));
        let corner = drawn[0]
            .line
            .iter()
            .any(|p| length(sub(*p, [11.0, 8.0])) < 0.01);
        assert!(corner, "{:?}", drawn[0].line);
    }

    #[test]
    fn a_bike_crossing_goes_on_past_its_corner_to_the_path_it_leads_to() {
        let drawn = painted(
            vec![
                crossing(&[[0.0, 8.0], [14.0, 8.0]], Some("cycle")),
                crossing(&[[11.0, -8.0], [11.0, 6.0]], Some("cycle")),
            ],
            NORTH,
        );
        // The band, its two edges in two each, and the way on.
        assert_eq!(drawn.len(), 6);
        let half = half_band(NORTH);
        assert_eq!(drawn[5].line, vec![[11.0 + half, 8.0], [14.0, 8.0]]);
        assert!(
            drawn[1..5]
                .iter()
                .any(|edge| length(sub(edge.line[0], [11.0 + half, 8.0 - half])) < 0.01),
        );
    }

    #[test]
    fn a_bike_crossings_edges_lie_where_its_paint_ends_at_any_latitude() {
        // Half the band, in metres, north and south.
        for (latitude, half) in [(30.0, 1.10), (50.0, 0.815)] {
            let drawn = painted(
                vec![
                    crossing(&[[0.0, 8.0], [10.0, 8.0]], Some("cycle")),
                    crossing(&[[11.0, -8.0], [11.0, 6.0]], Some("cycle")),
                ],
                latitude,
            );
            let outer = [11.0 + half, 8.0 + half];
            assert!(
                drawn
                    .iter()
                    .flat_map(|c| &c.line)
                    .any(|p| length(sub(*p, outer)) < 0.01),
                "{latitude}: {drawn:?}"
            );
        }
    }

    #[test]
    fn bike_crossings_mapped_end_to_end_or_overlapping_are_one_straight_band() {
        for start in [10.0, 8.0] {
            let drawn = painted(
                vec![
                    crossing(&[[0.0, 8.0], [10.0, 8.0]], Some("cycle")),
                    crossing(&[[start, 8.0], [20.0, 8.0]], Some("cycle")),
                ],
                NORTH,
            );
            assert_eq!(drawn.len(), 1, "{drawn:?}");
            assert_eq!(drawn[0].line, vec![[0.0, 8.0], [10.0, 8.0], [20.0, 8.0]]);
        }
    }

    #[test]
    fn a_mapped_crossing_further_on_says_nothing_of_a_step_it_only_reaches() {
        let drawn = once(vec![
            crossing(&[[0.0, 0.0], [0.0, 2.0]], Some("none")),
            crossing(&[[0.0, -4.0], [0.0, -1.0]], None),
        ]);
        assert_eq!(drawn.len(), 2, "{drawn:?}");
        assert!(drawn.iter().any(|c| c.style.is_none()));
    }

    #[test]
    fn two_diagonals_are_painted_as_four_triangles() {
        let drawn = painted(
            vec![
                crossing(&[[-9.0, -9.0], [9.0, 9.0]], Some("unknown")),
                crossing(&[[-9.0, 9.0], [9.0, -9.0]], None),
            ],
            NORTH,
        );
        assert_eq!(drawn.len(), 4);
        assert!(drawn.iter().all(|c| c.style.as_deref() == Some("box")));
        // Nothing is painted in the middle.
        assert!(
            drawn
                .iter()
                .flat_map(|c| &c.line)
                .all(|p| length(*p) > HALF)
        );
    }

    #[test]
    fn diagonals_said_to_be_lines_stay_lines() {
        let drawn = painted(
            vec![
                crossing(&[[-9.0, -9.0], [9.0, 9.0]], Some("lines")),
                crossing(&[[-9.0, 9.0], [9.0, -9.0]], None),
            ],
            NORTH,
        );
        assert_eq!(drawn.len(), 2);
    }

    #[test]
    fn striped_diagonals_stay_striped() {
        let drawn = painted(
            vec![
                crossing(&[[-9.0, -9.0], [9.0, 9.0]], Some("zebra")),
                crossing(&[[-9.0, 9.0], [9.0, -9.0]], Some("zebra")),
            ],
            NORTH,
        );
        assert_eq!(drawn.len(), 2);
    }

    #[test]
    fn a_crossing_the_markings_have_is_not_drawn_again() {
        let drawn = once(vec![
            crossing(&[[-5.0, 0.0], [5.0, 0.0]], Some("none")),
            crossing(&[[-5.0, 0.4], [5.0, 0.4]], None),
            crossing(&[[0.0, -5.0], [0.0, 5.0]], None),
        ]);
        assert_eq!(drawn.len(), 2);
    }

    #[test]
    fn a_crossing_that_turns_a_corner_is_taken_leg_by_leg() {
        let turning = [[0.0, 10.0], [0.0, -10.0], [-10.0, -10.0]];
        let one = once(vec![
            crossing(&[[0.2, 4.0], [0.2, -4.0]], Some("lines")),
            crossing(&turning, None),
        ]);
        assert_eq!(one.len(), 2);
        assert_eq!(one[1].line, turning[1..].to_vec());
        let both = once(vec![
            crossing(&[[0.2, 4.0], [0.2, -4.0]], Some("lines")),
            crossing(&[[-9.0, -10.2], [-1.0, -10.2]], Some("ladder")),
            crossing(&turning, None),
        ]);
        assert_eq!(both.len(), 2);
    }

    #[test]
    fn a_crossing_the_markings_have_part_of_is_drawn_whole_in_their_paint() {
        let drawn = once(vec![
            crossing(&[[0.0, 1.0], [0.0, 8.0]], Some("lines")),
            crossing(&[[0.0, -9.0], [0.0, 9.0]], None),
        ]);
        assert_eq!(drawn.len(), 1);
        assert_eq!(drawn[0].style.as_deref(), Some("lines"));
        assert_eq!(drawn[0].line, vec![[0.0, -9.0], [0.0, 9.0]]);
    }

    #[test]
    fn a_crossing_that_carries_on_from_a_mapped_one_keeps_its_own_paint() {
        let drawn = once(vec![
            crossing(&[[0.0, 0.0], [0.0, 9.0]], Some("lines")),
            crossing(&[[0.0, -12.0], [0.0, -1.0]], None),
        ]);
        assert_eq!(drawn.len(), 2);
        assert_eq!(drawn[1].style, None);
    }

    #[test]
    fn a_bike_crossing_does_not_stand_for_the_crosswalk_beside_it() {
        let drawn = once(vec![
            crossing(&[[-5.0, 0.0], [5.0, 0.0]], Some("cycle")),
            crossing(&[[-5.0, 2.0], [5.0, 2.0]], None),
        ]);
        assert_eq!(drawn.len(), 2);
    }
}
