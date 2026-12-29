//! How one piece of a bridge meets the next: where a lane ends beside another, where the width
//! changes, and where two halves part.

use crate::{
    Deck, Line, Point, Ways,
    deck::{Bridge, Edge},
    plane::{Measured, along, cross, dot, length, line_length, nearest, sub, unit},
};

/// Ends this near to each other are one place.
const MEETS: f64 = 0.8;
/// Lines that run nearer to each other's way than this run alike: the cosine of 35 degrees.
const ALIKE: f64 = 0.82;
/// A lane that ends beside another slants into it over this many metres.
const SLANT: f64 = 6.0;

fn ends(line: &Line) -> [Point; 2] {
    [line[0], line[line.len() - 1]]
}

/// The ways a line leaves a place where it ends.
fn leaving(at: Point, line: &Line) -> Option<Point> {
    let n = line.len();
    [(line[0], line[1]), (line[n - 1], line[n - 2])]
        .into_iter()
        .find(|(end, _)| length(sub(*end, at)) < MEETS)
        .and_then(|(end, next)| unit(sub(next, end)))
}

/// Whether two lines run beside each other where they meet, as the halves of a divided bridge do,
/// and not one on from the end of the other.
pub(crate) fn beside_at(at: Point, one: &Line, other: &Line) -> bool {
    let way = |line: &Line| {
        let step = line.windows(2).min_by(|a, b| {
            let off = |s: &[Point]| nearest(at, s[0], s[1]).1;
            off(a).total_cmp(&off(b))
        });
        step.and_then(|s| unit(sub(s[1], s[0])))
    };
    let alike = way(one)
        .zip(way(other))
        .is_some_and(|(a, b)| dot(a, b).abs() > ALIKE);
    let carries_on = leaving(at, one)
        .zip(leaving(at, other))
        .is_some_and(|(a, b)| dot(a, b) < -ALIKE);
    alike && !carries_on
}

/// Whether one line's end at `end` comes down on the middle of a step of another, running alike.
fn lands(one: &Line, other: &Line, end: Point) -> bool {
    let Some(out) = leaving(end, one) else {
        return false;
    };
    other.windows(2).any(|s| {
        let (at, off) = nearest(end, s[0], s[1]);
        off < 0.1
            && length(sub(at, s[0])) > MEETS
            && length(sub(at, s[1])) > MEETS
            && unit(sub(s[1], s[0])).is_some_and(|run| dot(run, out).abs() > ALIKE)
    })
}

/// Whether either end of one line lands on another.
pub(crate) fn lands_on(one: &Line, other: &Line) -> bool {
    ends(one).into_iter().any(|end| lands(one, other, end))
}

/// How wide each end of a deck is open: no wider than what carries on from it, so that the
/// shoulders of a change of width have an edge.
pub(crate) fn mouths(deck: &Deck, decks: &[Deck]) -> [f64; 2] {
    ends(&deck.street.line).map(|end| {
        let Some(out) = leaving(end, &deck.street.line) else {
            return deck.street.width;
        };
        let on = decks
            .iter()
            .filter(|other| {
                leaving(end, &other.street.line).is_some_and(|way| dot(way, out) < -ALIKE)
            })
            .map(|other| other.street.width)
            .reduce(f64::max);
        // An end that lands along another deck is shut: opening it would bite into that deck's edge.
        if decks
            .iter()
            .any(|other| lands(&deck.street.line, &other.street.line, end))
        {
            return 0.0;
        }
        on.map_or(deck.street.width, |on| on.min(deck.street.width))
    })
}

/// Where a dead end that lies within another deck, running alike, should end: on its line.
fn beside(at: Point, way: Point, deck: usize, decks: &[Deck]) -> Option<Point> {
    let others = || decks.iter().enumerate().filter(|(other, _)| *other != deck);
    // One that already lies on a deck is there: the same lane from the next map tile, most often.
    let on_one = others().any(|(_, other)| {
        let mut steps = other.street.line.windows(2);
        steps.any(|s| nearest(at, s[0], s[1]).1 <= 0.5)
    });
    if on_one {
        return None;
    }
    others()
        .flat_map(|(_, other)| {
            let half = other.street.width / 2.0;
            other.street.line.windows(2).filter_map(move |s| {
                let (on, off) = nearest(at, s[0], s[1]);
                let alike = unit(sub(s[1], s[0])).is_some_and(|run| dot(run, way).abs() > ALIKE);
                (alike && off > 0.5 && off <= half).then_some((on, off))
            })
        })
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(on, _)| on)
}

/// A line whose first end slants into the deck beside it, when it is a dead end there.
fn slanted(line: &Line, deck: usize, decks: &[Deck], ways: &Ways) -> Option<Line> {
    let end = *line.first()?;
    let way = unit(sub(*line.get(1)?, end))?;
    let goes_on = decks
        .iter()
        .enumerate()
        .filter(|(other, _)| *other != deck)
        .map(|(_, other)| &other.street.line)
        .chain(
            ways.streets
                .iter()
                .chain(&ways.lanes)
                .map(|street| &street.line),
        )
        .any(|other| other.len() >= 2 && ends(other).iter().any(|p| length(sub(*p, end)) < MEETS));
    if goes_on {
        return None;
    }
    let to = beside(end, way, deck, decks)?;
    let measured = Measured::new(line);
    if measured.total() <= SLANT {
        return None;
    }
    let mut out = vec![to];
    out.extend(measured.between(SLANT, measured.total()));
    Some(out)
}

/// Whether two lanes overlap side by side for most of the shorter one, as parking aisles mapped a
/// couple of metres apart do. They are one surface: no gap to close between them, and neither
/// passes over the other.
pub(crate) fn one_surface(a: &Deck, b: &Deck) -> bool {
    if (a.rank, a.layer) != (b.rank, b.layer) {
        return false;
    }
    let (one, two) = (Measured::new(&a.street.line), Measured::new(&b.street.line));
    let (short, long) = if one.total() <= two.total() {
        (one, b)
    } else {
        (two, a)
    };
    let reach = (a.street.width + b.street.width) * 0.375;
    let steps = (short.total() / 2.0).ceil().max(1.0);
    let (mut over, mut all) = (0.0, 0.0);
    let mut at = 0.0;
    while at <= steps {
        let p = short.point(short.total() * at / steps);
        let off = long
            .street
            .line
            .windows(2)
            .map(|s| nearest(p, s[0], s[1]).1);
        over += f64::from(u8::from(off.fold(f64::MAX, f64::min) < reach));
        all += 1.0;
        at += 1.0;
    }
    over > all * 0.6
}

/// Edge lines that stop this near to each other are one line there.
const STITCH: f64 = 0.5;
/// Two that stop this near short of the corner where they would meet are carried on to it.
const CORNER: f64 = 1.5;

/// Edges shorter than this are left out.
const SCRAP: f64 = 1.0;

/// Puts two edges' ends together when they stop beside each other or just short of a corner,
/// unfaded, so that neither they nor their shadows have a nick between them.
pub(crate) fn stitch(bridges: &mut [Bridge]) {
    let places: Vec<(usize, usize)> = bridges
        .iter()
        .enumerate()
        .flat_map(|(b, bridge)| (0..bridge.edge.len()).map(move |e| (b, e)))
        .collect();
    for (at, &(b, e)) in places.iter().enumerate() {
        for &(c, f) in &places[at + 1..] {
            if bridges[b].level != bridges[c].level {
                continue;
            }
            let (one, two) = (&bridges[b].edge[e], &bridges[c].edge[f]);
            if let Some(joined) = joined(one, two) {
                bridges[b].edge[e] = joined;
                bridges[c].edge[f].line.clear();
            }
        }
    }
    for bridge in bridges {
        // A scrap of edge would draw as a dot on the road.
        bridge
            .edge
            .retain(|edge| edge.line.len() >= 2 && line_length(&edge.line) >= SCRAP);
    }
}

/// Whether the second line starts beside the first one's end and heads the same way.
fn runs_on(one: &[Point], two: &[Point]) -> bool {
    let (n, end, start) = (one.len(), one[one.len() - 1], two[0]);
    let way = unit(sub(end, one[n - 2])).zip(unit(sub(two[1], start)));
    length(sub(end, start)) < STITCH && way.is_some_and(|(a, b)| dot(a, b) > ALIKE)
}

/// Where the first line, carried on from its end, meets the second carried back from its start,
/// when both are only just short of it.
fn corner(one: &[Point], two: &[Point]) -> Option<Point> {
    let (end, start) = (one[one.len() - 1], two[0]);
    let out = unit(sub(end, one[one.len() - 2]))?;
    let on = unit(sub(two[1], start))?;
    let turn = cross(out, on);
    if turn.abs() < 0.5 {
        return None;
    }
    let gap = sub(start, end);
    let short = [cross(gap, on) / turn, cross(out, gap) / turn];
    let near = short.iter().all(|by| (0.0..=CORNER).contains(by));
    near.then(|| along(end, out, short[0]))
}

/// The two edges as one, when an end of each is a place where the other carries on.
fn joined(one: &Edge, two: &Edge) -> Option<Edge> {
    if one.line.len() < 2 || two.line.len() < 2 {
        return None;
    }
    let turned = |edge: &Edge| Edge {
        line: edge.line.iter().rev().copied().collect(),
        fades: [edge.fades[1], edge.fades[0]],
    };
    [one.clone(), turned(one)].into_iter().find_map(|one| {
        [two.clone(), turned(two)].into_iter().find_map(|two| {
            if one.fades[1].max(two.fades[0]) > 0.0 {
                return None;
            }
            let line = if runs_on(&one.line, &two.line) {
                let (end, start) = (one.line[one.line.len() - 1], two.line[0]);
                let middle = [(end[0] + start[0]) / 2.0, (end[1] + start[1]) / 2.0];
                let mut line = one.line[..one.line.len() - 1].to_vec();
                line.push(middle);
                line.extend_from_slice(&two.line[1..]);
                line
            } else {
                let at = corner(&one.line, &two.line)?;
                [&one.line[..], &[at], &two.line[..]].concat()
            };
            Some(Edge {
                line,
                fades: [one.fades[0], two.fades[1]],
            })
        })
    })
}

/// The decks, with each lane that ends beside another slanting into it.
pub(crate) fn merged(ways: &Ways, decks: Vec<Deck>) -> Vec<Deck> {
    let mut out = decks.clone();
    for (at, deck) in out.iter_mut().enumerate() {
        let line = &mut deck.street.line;
        for _ in 0..2 {
            if let Some(slanting) = slanted(line, at, &decks, ways) {
                *line = slanting;
            }
            line.reverse();
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{Edge, joined};

    fn edge(line: &[[f64; 2]]) -> Edge {
        Edge {
            line: line.to_vec(),
            fades: [0.0, 0.0],
        }
    }

    #[test]
    fn edges_that_stop_short_of_a_corner_are_carried_on_to_it() {
        let up = edge(&[[0.0, -10.0], [0.0, -0.6]]);
        let away = edge(&[[0.4, 0.4], [10.0, 10.0]]);
        let both = joined(&up, &away).expect("one edge");
        assert!(
            both.line
                .iter()
                .any(|p| p[0].abs() < 0.01 && p[1].abs() < 0.01)
        );
        // Too far short of it.
        assert!(joined(&up, &edge(&[[3.0, 3.0], [10.0, 10.0]])).is_none());
    }
}
