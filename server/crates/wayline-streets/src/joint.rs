//! How one piece of a bridge meets the next: where a lane ends beside another, where the width
//! changes, and where two halves part.

use crate::{
    Deck, Line, Point, Ways,
    plane::{Measured, dot, length, nearest, sub, unit},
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
