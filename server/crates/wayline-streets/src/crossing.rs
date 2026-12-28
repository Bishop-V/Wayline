//! Crosswalks, from curb to curb.

use crate::{
    Crossing, Footing, Line, Point, Ways,
    plane::{
        Cutter, Near, along, cross, crossing_at, dot, length, line_length, nearest, sub, unit,
    },
};

/// Crosswalks stop this far from the curb.
pub(crate) const GUTTER: f64 = 0.45;
/// The curb is looked for this far each way from a street's middle.
const REACH: f64 = 45.0;
/// Two crosswalks whose middles are this close are one, mapped twice.
const SAME: f64 = 4.0;

struct Found {
    /// The likelier of two for one spot has less.
    rank: u8,
    ends: [Point; 2],
    style: Option<String>,
}

/// Where a line passes over the middle of a street and which way the street heads there.
fn passes(part: &Line, direction: Point, middles: &Near) -> Option<(Point, Point)> {
    part.windows(2).find_map(|step| {
        let reach = length(sub(step[1], step[0])) + 1.0;
        middles.around(step[0], reach).find_map(|(p, q, _)| {
            let heading = unit(sub(*q, *p))?;
            let at = crossing_at(step, &[*p, *q])?;
            (cross(direction, heading).abs() > 0.5).then_some((at, heading))
        })
    })
}

/// The crosswalk for a part of a line that is on the road, or nothing where it only runs along.
/// `mapped` says that the map has it as a crossing.
fn curb_to_curb(part: &Line, mapped: bool, road: &Cutter, middles: &Near) -> Option<[Point; 2]> {
    let (first, last) = (part[0], part[part.len() - 1]);
    let direction = unit(sub(last, first))?;
    let (middle, heading) = passes(part, direction, middles)?;
    // Nearly square to the street is square to it.
    let square = [-heading[1], heading[0]];
    let facing = dot(square, direction);
    let direction = if facing.abs() > 0.9 {
        [square[0] * facing.signum(), square[1] * facing.signum()]
    } else {
        direction
    };
    let through = [
        along(middle, direction, -REACH),
        along(middle, direction, REACH),
    ];
    let spans = road.clip(&through, true);
    let span = spans
        .iter()
        .find(|s| nearest(middle, s[0], s[s.len() - 1]).1 < 0.1)?;
    let (a, b) = (span[0], span[span.len() - 1]);
    let (size, long) = (length(sub(b, a)), line_length(part));
    if size < 3.0 {
        return None;
    }
    // Much longer than it was mapped: that way lies another street, not the far curb.
    let (a, b) = if size <= long * 1.6 + 4.0 {
        (a, b)
    } else if mapped && long >= 5.0 {
        (first, last)
    } else {
        return None;
    };
    let way = unit(sub(b, a))?;
    Some([along(a, way, GUTTER), along(b, way, -GUTTER)])
}

/// Two over the same spot are one crosswalk mapped twice. Two that only meet at an island are not.
fn same_spot([a, b]: [Point; 2], [c, d]: [Point; 2]) -> bool {
    let middle = |a: Point, b: Point| along(a, sub(b, a), 0.5);
    let from_first = nearest(middle(a, b), c, d).1;
    let from_second = nearest(middle(c, d), a, b).1;
    let apart = |a: Point, b: Point, p: Point, q: Point| {
        cross(sub(b, a), sub(p, a)) * cross(sub(b, a), sub(q, a)) < 0.0
    };
    from_first.min(from_second) < SAME || apart(a, b, c, d) && apart(c, d, a, b)
}

/// The mapped crosswalks, and one wherever a path or sidewalk goes over a street with none mapped.
pub(crate) fn crossings(ways: &Ways, road: &Cutter) -> Vec<Crossing> {
    let mut middles = Near::default();
    for (at, street) in ways.streets.iter().enumerate() {
        middles.add_line(&street.line, at);
    }
    let mapped = ways.crossings.iter().map(|crossing| {
        let rank = match crossing.style.as_deref() {
            Some("none") => 0,
            Some("unknown") | None => 2,
            Some(_) => 1,
        };
        (&crossing.line, rank, crossing.style.clone())
    });
    let sidewalks = ways.sidewalks.iter().map(|walk| &walk.line);
    let on_foot = ways.paths.iter().filter(|path| {
        // Bike paths go over streets with their own line.
        !matches!(path.footing, Footing::Cycle | Footing::Trail)
    });
    let walked = sidewalks.chain(on_foot.map(|path| &path.line));
    let mut found: Vec<Found> = Vec::new();
    for (line, rank, style) in mapped.chain(walked.map(|line| (line, 3, None))) {
        for part in road.clip(line, true) {
            if let Some(ends) = curb_to_curb(&part, rank < 3, road, &middles) {
                found.push(Found {
                    rank,
                    ends,
                    style: style.clone(),
                });
            }
        }
    }
    found.sort_by_key(|crossing| crossing.rank);
    let mut kept: Vec<Found> = Vec::new();
    for crossing in found {
        if !kept.iter().any(|k| same_spot(crossing.ends, k.ends)) {
            kept.push(crossing);
        }
    }
    kept.into_iter()
        .filter(|crossing| crossing.style.as_deref() != Some("none"))
        .map(|crossing| Crossing {
            line: crossing.ends.to_vec(),
            style: crossing.style,
        })
        .collect()
}
