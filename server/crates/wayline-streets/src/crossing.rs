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

/// Two crosswalks in one line with no more road than this between them are one.
const BETWEEN: f64 = 9.0;
/// How far out of line they may be.
const ASKEW: f64 = 1.5;
/// A crosswalk ends at the curb when it is this near.
const NEAR_CURB: f64 = 4.0;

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

/// Whether nothing but road lies between two places.
fn open_road(a: Point, b: Point, road: &Cutter) -> bool {
    let between = length(sub(b, a));
    let on_road: f64 = road
        .clip(&[a, b], true)
        .iter()
        .map(|part| line_length(part))
        .sum();
    between < 0.1 || on_road > between - 0.1
}

/// The two ends of what `a` and `b` are together, when one goes on in the other over a road that
/// is mapped as two, one for each way. An island between them keeps them apart.
fn joined(a: [Point; 2], b: [Point; 2], road: &Cutter) -> Option<[Point; 2]> {
    let way = unit(sub(a[1], a[0]))?;
    let b = if dot(way, sub(b[1], b[0])) < 0.0 {
        [b[1], b[0]]
    } else {
        b
    };
    let straight = dot(way, unit(sub(b[1], b[0]))?) > 0.95;
    let (first, second) = if dot(way, sub(b[0], a[0])) > 0.0 {
        (a, b)
    } else {
        (b, a)
    };
    let gap = sub(second[0], first[1]);
    let in_line = cross(way, gap).abs() < ASKEW && (-1.0..BETWEEN).contains(&dot(way, gap));
    (straight && in_line && open_road(first[1], second[0], road)).then_some([first[0], second[1]])
}

/// A joined crosswalk with its ends at the curbs just ahead of them.
fn to_the_curbs([a, b]: [Point; 2], road: &Cutter) -> [Point; 2] {
    let Some(way) = unit(sub(b, a)) else {
        return [a, b];
    };
    let reach = NEAR_CURB + GUTTER;
    let end = |from: Point, out: f64| {
        let ahead = [from, along(from, way, reach * out)];
        let clear = road
            .clip(&ahead, true)
            .first()
            .map_or(0.0, |part| line_length(part));
        if clear < reach - 0.01 {
            along(from, way, (clear - GUTTER) * out)
        } else {
            from
        }
    };
    [end(a, -1.0), end(b, 1.0)]
}

/// Joins the crosswalks that go on in each other.
fn join(mut kept: Vec<Found>, road: &Cutter) -> Vec<Found> {
    let painted = |crossing: &Found| crossing.style.as_deref() != Some("none");
    let is_cycle = |crossing: &Found| crossing.style.as_deref() == Some("cycle");
    let mut out: Vec<Found> = Vec::new();
    while let Some(mut crossing) = kept.pop() {
        let mut grown = false;
        while let Some((at, ends)) = kept.iter().enumerate().find_map(|(at, other)| {
            let alike =
                painted(other) == painted(&crossing) && is_cycle(other) == is_cycle(&crossing);
            let ends = joined(crossing.ends, other.ends, road).filter(|_| alike)?;
            Some((at, ends))
        }) {
            let other = kept.swap_remove(at);
            if other.rank < crossing.rank {
                crossing.rank = other.rank;
                crossing.style = other.style;
            }
            crossing.ends = ends;
            grown = true;
        }
        if grown {
            crossing.ends = to_the_curbs(crossing.ends, road);
        }
        out.push(crossing);
    }
    out
}

/// The mapped crosswalks, and one wherever a path or sidewalk goes over a street with none mapped.
pub(crate) fn crossings(ways: &Ways, road: &Cutter) -> Vec<Crossing> {
    let is_cycle = |crossing: &Found| crossing.style.as_deref() == Some("cycle");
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
    let on_foot = ways
        .paths
        .iter()
        .filter(|path| !matches!(path.footing, Footing::Cycle | Footing::Trail));
    let on_bike = ways
        .paths
        .iter()
        .filter(|path| path.footing == Footing::Cycle);
    let walked = sidewalks
        .chain(on_foot.map(|path| &path.line))
        .map(|line| (line, 3, None));
    let biked = on_bike.map(|path| (&path.line, 3, Some("cycle".to_owned())));
    let mut found: Vec<Found> = Vec::new();
    for (line, rank, style) in mapped.chain(walked).chain(biked) {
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
        let dup = kept.iter().any(|k| {
            same_spot(crossing.ends, k.ends)
                && (is_cycle(&crossing) == is_cycle(k)
                    || (k.style.as_deref() == Some("none") && crossing.rank == 3))
        });
        if !dup {
            kept.push(crossing);
        }
    }
    join(kept, road)
        .into_iter()
        .map(|crossing| Crossing {
            line: crossing.ends.to_vec(),
            style: crossing.style,
        })
        .collect()
}

/// A mapped sidewalk ends at a crossing when its end is this close to the crossing's,
const JOINED: f64 = 0.8;
/// and that end is the crosswalk's when it is this close to it.
const OF_IT: f64 = 6.0;

/// Where the crosswalks that a mapped sidewalk ends at meet the curb: the sidewalk's side first,
/// then the far one.
pub(crate) fn walked_to(ways: &Ways, crosswalks: &[Crossing]) -> Vec<(Point, Point)> {
    let ends = |line: &Line| [line[0], line[line.len() - 1]];
    let lines = |line: &&Line| line.len() >= 2;
    let crossed: Vec<Point> = ways
        .crossings
        .iter()
        .map(|crossing| &crossing.line)
        .filter(lines)
        .flat_map(ends)
        .collect();
    let joints: Vec<Point> = ways
        .sidewalks
        .iter()
        .map(|walk| &walk.line)
        .filter(lines)
        .flat_map(ends)
        .filter(|end| crossed.iter().any(|p| length(sub(*p, *end)) < JOINED))
        .collect();
    let mut out = Vec::new();
    for crosswalk in crosswalks {
        let [a, b] = [crosswalk.line[0], crosswalk.line[1]];
        let Some(way) = unit(sub(b, a)) else {
            continue;
        };
        // Back on the curb, which the paint stops short of.
        let curbs = [along(a, way, -GUTTER), along(b, way, GUTTER)];
        for (near, far) in [(curbs[0], curbs[1]), (curbs[1], curbs[0])] {
            if joints.iter().any(|p| length(sub(*p, near)) < OF_IT) {
                out.push((near, far));
            }
        }
    }
    out
}
