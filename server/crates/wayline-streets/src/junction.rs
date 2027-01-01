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
/// A turn is rounded from this far before its corner, in this many steps.
const ROUND: f64 = 3.5;
const STEPS: u32 = 8;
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
            if hits == 0 {
                match runs.last_mut() {
                    Some(run) if on => run.push(step[1]),
                    _ => runs.push(step),
                }
                on = true;
                continue;
            }
            on = false;
            if let Some(style) = found.into_iter().flatten().next().filter(|_| hits < 3) {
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
    said.retain(|c| !walked(&c) || !whole.iter().any(|w| same_course(&c.line, &w.line, SAME)));
    said.append(&mut whole);
    said.append(&mut left);
    said
}

/// Where the lines through `a` and `b`, heading `d` and `e`, meet.
fn met(a: Point, d: Point, b: Point, e: Point) -> Option<Point> {
    let turn = cross(d, e);
    (turn.abs() > 0.3).then(|| along(a, d, cross(sub(b, a), e) / turn))
}

/// `a` and `b` as one line, where an end of each comes to a corner or they run on.
fn turned(a: &Line, b: &Line) -> Option<Line> {
    for (mut a, mut b) in [false, true]
        .into_iter()
        .flat_map(|x| [false, true].map(|y| (x, y)))
        .map(|(x, y)| {
            let mut a = a.clone();
            let mut b = b.clone();
            if x {
                a.reverse();
            }
            if y {
                b.reverse();
            }
            (a, b)
        })
    {
        // `a` ends where `b` begins.
        let (n, end, start) = (a.len(), *a.last()?, b[0]);
        if length(sub(end, start)) > TURN {
            continue;
        }
        let out = unit(sub(end, a[n - 2]))?;
        let on = unit(sub(b[1], start))?;
        if let Some(corner) = met(end, out, start, on) {
            if length(sub(corner, end)) > TURN || length(sub(corner, start)) > TURN {
                continue;
            }
            // Rounded, or the blocks painted along its edges smear at the corner.
            let round = (-dot(sub(a[0], corner), out))
                .min(dot(sub(*b.last()?, corner), on))
                .clamp(0.5, ROUND);
            while a.len() > 1 && dot(sub(a[a.len() - 1], corner), out) > -round {
                a.pop();
            }
            while b.len() > 1 && dot(sub(b[0], corner), on) < round {
                b.remove(0);
            }
            let (from, to) = (along(corner, out, -round), along(corner, on, round));
            a.extend((0..=STEPS).map(|step| {
                let t = f64::from(step) / f64::from(STEPS);
                let near = along(from, sub(corner, from), t);
                let far = along(corner, sub(to, corner), t);
                along(near, sub(far, near), t)
            }));
        } else if dot(out, on) < 0.9 || cross(out, sub(start, end)).abs() > 1.0 {
            continue;
        }
        a.extend(b);
        return Some(a);
    }
    None
}

/// The bike crossings, those that meet made one.
fn bike_corners(all: &mut Vec<Crossing>) {
    let cycle = |c: &Crossing| c.style.as_deref() == Some("cycle") && c.line.len() >= 2;
    let mut at = 0;
    while at < all.len() {
        let found = cycle(&all[at])
            .then(|| {
                (at + 1..all.len()).find_map(|other| {
                    let line = cycle(&all[other])
                        .then(|| turned(&all[at].line, &all[other].line))
                        .flatten()?;
                    Some((other, line))
                })
            })
            .flatten();
        match found {
            Some((other, line)) => {
                all[at].line = line;
                all.remove(other);
            }
            None => at += 1,
        }
    }
}

/// Where two long crosswalks cross each other near their middles, and that point.
fn diagonals(a: &Crossing, b: &Crossing) -> Option<Point> {
    let plain = |c: &Crossing| {
        matches!(
            c.style.as_deref(),
            None | Some("unknown" | "marked" | "lines")
        ) && c.line.len() >= 2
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

/// What is painted where crossings meet.
pub(crate) fn painted(mut all: Vec<Crossing>) -> Vec<Crossing> {
    bike_corners(&mut all);
    let found = (0..all.len()).find_map(|one| {
        (one + 1..all.len())
            .find_map(|other| Some((one, other, diagonals(&all[one], &all[other])?)))
    });
    let Some((one, other, centre)) = found else {
        return all;
    };
    let (b, a) = (all.remove(other), all.remove(one));
    let boxes = triangles(centre, &a.line, &b.line, &all);
    let mut out = painted(all);
    if boxes.is_empty() {
        out.extend([a, b]);
    } else {
        out.extend(boxes);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn crossing(line: &[Point], style: Option<&str>) -> Crossing {
        Crossing {
            line: line.to_vec(),
            style: style.map(str::to_owned),
        }
    }

    #[test]
    fn bike_crossings_that_meet_at_a_corner_are_one_line_round_it() {
        let drawn = painted(vec![
            crossing(&[[0.0, 8.0], [10.0, 8.0]], Some("cycle")),
            crossing(&[[11.0, -8.0], [11.0, 6.0]], Some("cycle")),
        ]);
        assert_eq!(drawn.len(), 1);
        let corner = drawn[0]
            .line
            .iter()
            .any(|p| length(sub(*p, [11.0, 8.0])) < 1.5);
        assert!(corner, "{:?}", drawn[0].line);
    }

    #[test]
    fn two_diagonals_are_painted_as_four_triangles() {
        let drawn = painted(vec![
            crossing(&[[-9.0, -9.0], [9.0, 9.0]], Some("unknown")),
            crossing(&[[-9.0, 9.0], [9.0, -9.0]], None),
        ]);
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
    fn striped_diagonals_stay_striped() {
        let drawn = painted(vec![
            crossing(&[[-9.0, -9.0], [9.0, 9.0]], Some("zebra")),
            crossing(&[[-9.0, 9.0], [9.0, -9.0]], Some("zebra")),
        ]);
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
    fn a_bike_crossing_does_not_stand_for_the_crosswalk_beside_it() {
        let drawn = once(vec![
            crossing(&[[-5.0, 0.0], [5.0, 0.0]], Some("cycle")),
            crossing(&[[-5.0, 2.0], [5.0, 2.0]], None),
        ]);
        assert_eq!(drawn.len(), 2);
    }
}
