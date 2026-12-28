//! Bridges.
//!
//! A bridge has the colour of the streets with a dark edge down each side, so nobody can tell
//! where a street runs onto one, and it stands out from what it passes over. The map draws every
//! bridge as a line, over all the streets on the ground. That leaves two things to work out here:
//! where the edges are, open where streets join and fading out where the bridge comes down, and
//! which bridges have to be drawn once more because they pass over another. Lines that meet share
//! a point, and those of two bridges over each other don't.

use crate::{
    Deck, Line, Point, Shape, Street, Ways,
    plane::{
        Cutter, Measured, Near, along, area, boxed, cross, crossing_at, difference, dot, grow,
        intersection, length, line_length, nearest, ring_area, smooth, start, stroke, sub, union,
        unit,
    },
};

/// No interchange has more bridges over each other than this.
const LEVELS: u8 = 4;
/// Lines meet when they are this close.
const MEETS: f64 = 0.8;
/// A bridge that comes down beside a street and joins it has no edge to it this far from there.
const LANDING: f64 = 45.0;
/// A gap between two bridges side by side that is no wider is only a gap in the drawing.
const HALVES: f64 = 2.5;
/// An edge fades in from the ground over this many metres.
const FADE: f64 = 14.0;
/// On a shorter bridge it takes no more than this share of the edge. Together with `FADE` that
/// keeps within what a tile sees of the ground around it, so the fade is the same in every tile.
const SHARE: f64 = 1.0 / 3.0;
/// It does so in this many steps, too many to see them.
pub(crate) const STEPS: u8 = 16;

/// How wide a footpath on a bridge is taken to be.
const WALKWAY: f64 = 2.5;
/// How far a bridge's outline can be from what it carries, and the share of it that has to be
/// that near.
const BESIDE: f64 = 6.0;
const COVERED: f64 = 0.7;
/// The smallest hole a whole bridge has, in square metres.
const SPECK: f64 = 12.0;
/// The share of a street or path that has to be on an outline for it to be the bridge's.
const CARRIED: f64 = 0.8;
/// How far to both sides of a street a whole bridge that comes down with it has no edges.
const FOOT: f64 = 15.0;

/// One street on a bridge, or a stretch of it.
#[derive(Debug, Clone, Default)]
pub struct Bridge {
    /// How many bridges are below it, at the most.
    pub level: u8,
    /// Its deck.
    pub shape: Vec<Shape>,
    /// Its edges, with the deck on their left.
    pub edge: Vec<Edge>,
}

/// A whole bridge, with all that is on it.
#[derive(Debug, Clone, Default)]
pub struct Span {
    /// Its outline, filled.
    pub shape: Vec<Shape>,
    /// Its edges.
    pub edge: Vec<Edge>,
}

/// One edge of a bridge.
#[derive(Debug, Clone)]
pub struct Edge {
    /// Where it runs.
    pub line: Line,
    /// Over how many metres it fades in from its start, and out towards its end.
    pub fades: [f64; 2],
}

/// Which of two bridges is on top where they cross, heading `a` and `b` there. The answer has to
/// be the same in every tile, so it can't depend on their order or their length.
fn above(one: &Deck, other: &Deck, a: f64, b: f64) -> bool {
    match (one.layer, other.layer) {
        (Some(a), Some(b)) if a != b => a > b,
        _ if one.rank != other.rank => one.rank > other.rank,
        _ => a > b,
    }
}

/// Where a line's step heads, the same both ways along it.
fn heading(step: &[Point]) -> f64 {
    let [x, y] = sub(step[1], step[0]);
    y.atan2(x).rem_euclid(std::f64::consts::PI)
}

/// How far a point is from a line.
fn apart(p: Point, line: &Line) -> f64 {
    let steps = line.windows(2).map(|s| nearest(p, s[0], s[1]).1);
    steps.fold(f64::MAX, f64::min)
}
fn ends(line: &Line) -> [Point; 2] {
    [line[0], line[line.len() - 1]]
}
/// Whether two lines that cross at `p` meet there: one of them ends, or both have a point.
fn meet(p: Point, a: &Line, b: &Line) -> bool {
    let has = |line: &Line, reach: f64| line.iter().any(|q| length(sub(*q, p)) < reach);
    ends(a)
        .iter()
        .chain(&ends(b))
        .any(|q| length(sub(*q, p)) < 1.5)
        || has(a, MEETS) && has(b, MEETS)
}

/// Whether the first bridge passes over the second somewhere.
fn passes_over(one: &Deck, other: &Deck) -> bool {
    let (a, b) = (&one.street.line, &other.street.line);
    a.windows(2).any(|s| {
        b.windows(2).any(|t| {
            let Some(at) = crossing_at(s, t) else {
                return false;
            };
            // Lines that run along with each other are the same bridge from two tiles.
            let along = unit(sub(s[1], s[0]))
                .zip(unit(sub(t[1], t[0])))
                .is_none_or(|(a, b)| dot(a, b).abs() > 0.995);
            !along && !meet(at, a, b) && above(one, other, heading(s), heading(t))
        })
    })
}

/// Whether two lines cross somewhere without meeting there.
fn crosses(one: &Line, other: &Line) -> bool {
    one.windows(2).any(|s| {
        let mut steps = other.windows(2);
        steps.any(|t| crossing_at(s, t).is_some_and(|at| !meet(at, one, other)))
    })
}

/// `one` carried on by `other` where that starts at, or runs on past, the end of `one`.
fn carried_on(one: &Line, other: &Line) -> Option<Line> {
    let (end, before) = (one[one.len() - 1], one[one.len() - 2]);
    let way = unit(sub(end, before))?;
    let (at, step) = other
        .windows(2)
        .enumerate()
        .find(|(_, s)| nearest(end, s[0], s[1]).1 < 0.4 && length(sub(s[1], end)) > 0.4)?;
    let on = unit(sub(step[1], step[0]))?;
    if dot(way, on) < 0.9 || apart(other[other.len() - 1], one) < 0.4 {
        return None;
    }
    let mut out = one.clone();
    out.extend(&other[at + 1..]);
    Some(out)
}

/// Joins the pieces that tiles and the map cut bridges into, and drops what comes twice.
fn whole(decks: &[Deck]) -> Vec<Deck> {
    let mut left: Vec<Deck> = decks
        .iter()
        .filter(|deck| deck.street.line.len() >= 2)
        .cloned()
        .collect();
    let mut out: Vec<Deck> = Vec::new();
    while let Some(mut deck) = left.pop() {
        let alike = |other: &Deck| {
            (other.rank, other.layer) == (deck.rank, deck.layer)
                && (other.street.width - deck.street.width).abs() < 0.01
        };
        let joined = left
            .iter()
            .enumerate()
            .filter(|(_, o)| alike(o))
            .find_map(|(at, other)| {
                let (one, two) = (&deck.street.line, &other.street.line);
                let turned = |line: &Line| -> Line { line.iter().rev().copied().collect() };
                if two.iter().all(|p| apart(*p, one) < 0.4) {
                    return Some((at, one.clone()));
                }
                if one.iter().all(|p| apart(*p, two) < 0.4) {
                    return Some((at, two.clone()));
                }
                [one.clone(), turned(one)].iter().find_map(|one| {
                    let line = carried_on(one, two).or_else(|| carried_on(one, &turned(two)))?;
                    Some((at, line))
                })
            });
        if let Some((at, line)) = joined {
            left.swap_remove(at);
            deck.street.line = line;
            left.push(deck);
        } else {
            out.push(deck);
        }
    }
    out
}

/// The streets on bridges that end on the ground, each from that end on.
fn down(ways: &Ways, decks: &[Deck]) -> Vec<Street> {
    let mut middles = Near::default();
    for street in ways.streets.iter().chain(&ways.lanes) {
        middles.add_line(&street.line, 0);
    }
    // The end of a ramp on a bridge is up there, whatever is right below it.
    let up_there = |end: Point| {
        decks.iter().map(|deck| &deck.street.line).any(|line| {
            let far = |q: &Point| length(sub(*q, end)) > MEETS;
            apart(end, line) < MEETS && ends(line).iter().all(far)
        })
    };
    let both = decks.iter().flat_map(|deck| {
        let Street { line, width } = deck.street.clone();
        let back = line.iter().rev().copied().collect();
        [line, back].map(|line| Street { line, width })
    });
    both.filter(|Street { line, .. }| {
        middles.nearest(line[0], MEETS).is_some() && !up_there(line[0])
    })
    .collect()
}

/// Where the bridges come down: their first metres, and the ground beside them that they join.
/// They have no edges there.
fn landings(ways: &Ways, decks: &[Deck], down: &[Street], road: &[Shape]) -> Vec<Shape> {
    let first = |street: &Street| stroke(&start(&street.line, 1.0), street.width + 1.0);
    let mut out: Vec<Shape> = down.iter().flat_map(first).collect();
    let down: Vec<Point> = down.iter().map(|street| street.line[0]).collect();
    if down.is_empty() {
        return out;
    }
    let strokes = |streets: &mut dyn Iterator<Item = &Street>| -> Vec<Shape> {
        streets.flat_map(|s| stroke(&s.line, s.width)).collect()
    };
    let mut ground = strokes(&mut ways.lanes.iter().filter(|lane| lane.line.len() >= 2));
    ground.extend_from_slice(road);
    let on_deck = union(&strokes(&mut decks.iter().map(|deck| &deck.street)));
    // What a bridge passes over is under it, however soon it comes down after that.
    let under: Vec<Shape> = decks
        .iter()
        .flat_map(|deck| {
            let streets = ways.streets.iter().chain(&ways.lanes);
            let mut crossed = streets.filter(|street| crosses(&deck.street.line, &street.line));
            let crossed = union(&strokes(&mut crossed));
            let shape = union(&stroke(&deck.street.line, deck.street.width + 1.0));
            intersection(&shape, &crossed)
        })
        .collect();
    let beside = difference(&intersection(&on_deck, &union(&ground)), &union(&under));
    for shape in beside {
        let shape = vec![shape];
        let near = Cutter::new(&grow(&shape, 0.5));
        let around: Vec<Shape> = down
            .iter()
            .filter(|p| near.holds(**p))
            .map(|p| boxed(*p, [1.0, 0.0], [-LANDING, LANDING], [-LANDING, LANDING]))
            .collect();
        out.extend(intersection(&shape, &union(&around)));
    }
    grow(&union(&out), 0.3)
}

/// Where another bridge opens the edges of `deck`: all over it when they lie side by side, and
/// only around the place where they meet when one also passes over the other.
fn opened(deck: &Deck, other: &Deck, cross: bool) -> Vec<Shape> {
    let (one, two) = (&deck.street.line, &other.street.line);
    let meets = |a: &Line, b: &Line| {
        ends(a)
            .into_iter()
            .filter(|p| apart(*p, b) < MEETS)
            .collect()
    };
    let mut places: Vec<Point> = meets(one, two);
    places.extend::<Vec<Point>>(meets(two, one));
    // The two halves of a divided bridge have hardly a gap between them, and no edges in there.
    let more = if places.is_empty() {
        HALVES * 2.0
    } else {
        HALVES
    };
    let body = stroke(two, other.street.width + more);
    if !cross {
        return body;
    }
    let around: Vec<Shape> = places
        .into_iter()
        .map(|p| boxed(p, [1.0, 0.0], [-LANDING, LANDING], [-LANDING, LANDING]))
        .collect();
    intersection(&body, &union(&around))
}

/// A deck's two sides, without what is inside `open`.
fn sides(deck: &Deck, shape: &[Shape], mut open: Vec<Shape>) -> Vec<Line> {
    let line = &deck.street.line;
    let n = line.len();
    for (end, before) in [(line[0], line[1]), (line[n - 1], line[n - 2])] {
        if let Some(way) = unit(sub(end, before)) {
            let across = vec![along(end, way, -0.05), along(end, way, 0.05)];
            open.extend(stroke(&across, deck.street.width - 0.1));
        }
    }
    let open = Cutter::new(&union(&open));
    shape
        .iter()
        .flatten()
        .flat_map(|ring| open.clip_ring(ring, false))
        .collect()
}

/// A side without its parts on the ground, fading in from there.
fn edges(side: &Line, landings: &Cutter) -> Vec<Edge> {
    let measured = Measured::new(side);
    let parts = landings.clip(side, false).into_iter();
    let edge = |part: Line| {
        let place = |p: Point| measured.place(p).unwrap_or_default();
        let [from, to] = ends(&part).map(place);
        // An end of the side itself is where the edge of another bridge carries on.
        let cut = [from > 0.01, to < measured.total() - 0.01];
        let fade = FADE.min((to - from) * SHARE);
        Edge {
            line: measured.between(from, to),
            fades: cut.map(|cut| if cut { fade } else { 0.0 }),
        }
    };
    parts
        .map(edge)
        .filter(|edge| edge.line.len() >= 2)
        .collect()
}

impl Edge {
    /// The edge in pieces, each with how far it has faded, from 0 to `STEPS`, for a tile whose
    /// units are `size` metres.
    pub(crate) fn pieces(&self, size: f64) -> Vec<(Line, u8)> {
        let turned = |line: Line| -> Line { line.into_iter().rev().collect() };
        let [first, last] = self.fades;
        let (mut out, rest) = fade_in(self.line.clone(), first, size);
        let (end, rest) = fade_in(turned(rest), last, size);
        out.extend(end);
        out.push((turned(rest), 0));
        out.retain(|(line, _)| line.len() >= 2);
        out
    }
}

/// The first metres of a line in ever less faded pieces, and the rest of it.
///
/// A map draws the ends of each piece square to it, and whole units turn such short pieces a
/// little, each its own way. That shows as cracks between them in a wide shadow. So one stride of
/// whole units is taken again and again, for as long as it stays on the line.
fn fade_in(line: Line, fade: f64, size: f64) -> (Vec<(Line, u8)>, Line) {
    let mut out = Vec::new();
    if fade <= 0.0 {
        return (out, line);
    }
    let measured = Measured::new(&line);
    let step = fade / f64::from(STEPS);
    let whole = |p: Point| p.map(|v| (v / size).round() * size);
    let (mut at, mut far) = (whole(line[0]), 0.0);
    let mut stride: Option<Point> = None;
    for faded in (1..=STEPS).rev() {
        let again = stride.map(|stride| [at[0] + stride[0], at[1] + stride[1]]);
        let again = again.filter(|p| apart(*p, &line) <= size);
        let straight = again.is_some();
        let Some(next) = again.or_else(|| {
            let ahead = |steps: f64| measured.point(far + step * steps);
            let way = unit(sub(ahead(1.0), ahead(0.0)))?;
            // What a stride costs is how far off the line it would end up.
            let cost = |p: &Point| {
                let off = unit(sub(*p, at)).map_or(f64::MAX, |to| cross(to, way).abs() * fade);
                off + apart(*p, &line)
            };
            let near = (0..=10).map(|k| whole(ahead(f64::from(k).mul_add(0.05, 0.75))));
            let around = near.flat_map(|[x, y]| {
                let beside = [-size, 0.0, size];
                beside
                    .into_iter()
                    .flat_map(move |dx| beside.map(|dy| [x + dx, y + dy]))
            });
            around.min_by(|a, b| cost(a).total_cmp(&cost(b)))
        }) else {
            break;
        };
        let Some(to) = measured.place(next).filter(|to| *to > far) else {
            break;
        };
        stride = Some(sub(next, at));
        let mut piece = vec![at];
        if !straight {
            let inside = line.iter().zip(&measured.at);
            piece.extend(
                inside
                    .filter(|(_, d)| **d > far && **d < to)
                    .map(|(p, _)| *p),
            );
        }
        piece.push(next);
        out.push((piece, faded));
        (at, far) = (next, to);
    }
    let mut rest = vec![at];
    let after = line.iter().zip(&measured.at);
    rest.extend(after.filter(|(_, d)| **d > far).map(|(p, _)| *p));
    (out, rest)
}

/// The end of a whole bridge where `line`, which starts there, comes down: what is behind there
/// and a little ahead, and so far to both sides.
fn foot(line: &Line, wide: f64) -> Option<Shape> {
    let way = unit(sub(line[1], line[0]))?;
    Some(boxed(line[0], way, [-wide, 3.0], [-wide, wide]))
}

/// Where paths on bridges come down: at the ends that no other line on a bridge goes on from.
fn walkways_down(ways: &Ways, decks: &[Deck]) -> Vec<Shape> {
    let lines = || {
        decks
            .iter()
            .map(|deck| &deck.street.line)
            .chain(&ways.walkways)
    };
    let mut out = Vec::new();
    for line in ways.walkways.iter().filter(|line| line.len() >= 2) {
        let back: Line = line.iter().rev().copied().collect();
        for one in [line, &back] {
            // One line can come twice, whole or in part, from two tiles.
            let goes_on = lines().any(|other| {
                apart(one[0], other) < MEETS && other.iter().any(|p| apart(*p, line) > MEETS)
            });
            if !goes_on {
                out.extend(foot(one, WALKWAY * 2.0));
            }
        }
    }
    out
}

/// The edges round a whole bridge, fading out where it is `open`.
fn around(ring: &Line, open: &Cutter) -> Vec<Edge> {
    let parts = open.clip_ring(ring, false).into_iter();
    let edge = |line: Line| {
        let whole = length(sub(line[0], line[line.len() - 1])) < 0.01;
        let fade = FADE.min(line_length(&line) * SHARE);
        Edge {
            line,
            fades: if whole { [0.0; 2] } else { [fade; 2] },
        }
    };
    parts.map(edge).collect()
}

/// How much of `line` is inside.
fn share(line: &Line, inside: &Cutter) -> f64 {
    let on: f64 = inside
        .clip(line, true)
        .iter()
        .map(|part| line_length(part))
        .sum();
    on / line_length(line).max(0.01)
}

/// The shapes as one, without the slits and nicks that tiles and separate parts leave in it.
fn closed(shapes: &Vec<Shape>) -> Vec<Shape> {
    let mut out = grow(&grow(&union(shapes), HALVES / 2.0), -HALVES / 2.0);
    smooth(&mut out, 0.05);
    for shape in &mut out {
        let mut outer = true;
        shape.retain(|ring| std::mem::take(&mut outer) || ring_area(ring).abs() > SPECK);
    }
    out.retain(|shape| area(shape) > SPECK);
    out
}

/// The bridges whose outlines the map has: the paved areas that carry streets or paths on bridges
/// all along. A square under a bridge doesn't: the bridge goes on past it, and it past the bridge.
fn spans(ways: &Ways, decks: &[Deck]) -> Vec<Vec<Shape>> {
    let on_bridges: Vec<Shape> = decks
        .iter()
        .flat_map(|deck| stroke(&deck.street.line, deck.street.width))
        .chain(ways.walkways.iter().flat_map(|line| stroke(line, WALKWAY)))
        .collect();
    let near = grow(&union(&on_bridges), BESIDE);
    // Tiles cut areas, and the parts of a bridge can be mapped one by one.
    union(&ways.areas)
        .into_iter()
        .filter_map(|outline| {
            let outline = vec![outline];
            let covered: f64 = intersection(&outline, &near).iter().map(area).sum();
            if covered < COVERED * outline.iter().map(area).sum::<f64>() {
                return None;
            }
            let inside = Cutter::new(&grow(&outline, 1.0));
            let mut all = outline.clone();
            let carried = |line: &Line| line_length(line) > 1.0 && share(line, &inside) > CARRIED;
            for deck in decks.iter().filter(|deck| carried(&deck.street.line)) {
                // Streets are drawn a little wider than some bridges.
                all.extend(stroke(&deck.street.line, deck.street.width + 1.0));
            }
            let walkways = ways.walkways.iter().filter(|line| carried(line));
            all.extend(walkways.flat_map(|line| stroke(line, WALKWAY)));
            (all.len() > outline.len()).then(|| closed(&all))
        })
        .collect()
}

/// The bridges: whole ones, and the streets on bridges, the lowest first. `road` is the roadbed
/// under them.
pub(crate) fn bridges(ways: &Ways, road: &[Shape]) -> (Vec<Span>, Vec<Bridge>) {
    let decks = whole(&ways.decks);
    if decks.is_empty() && ways.walkways.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let down = down(ways, &decks);
    let landings = landings(ways, &decks, &down, road);
    let spans = spans(ways, &decks);
    let carried = Cutter::new(&grow(&union(&spans.concat()), 0.2));
    let mut open = landings.clone();
    open.extend(down.iter().filter_map(|street| foot(&street.line, FOOT)));
    open.extend(walkways_down(ways, &decks));
    let open = Cutter::new(&union(&open));
    let spans = spans
        .into_iter()
        .map(|shape| Span {
            edge: shape
                .iter()
                .flatten()
                .flat_map(|ring| around(ring, &open))
                .collect(),
            shape,
        })
        .collect();
    let landings = Cutter::new(&landings);
    let under: Vec<Vec<usize>> = decks
        .iter()
        .map(|one| {
            let others = decks.iter().enumerate();
            let below = others.filter(|(_, other)| passes_over(one, other));
            below.map(|(at, _)| at).collect()
        })
        .collect();
    let mut level = vec![0_u8; decks.len()];
    for _ in 0..LEVELS {
        for (at, below) in under.iter().enumerate() {
            let highest = below.iter().map(|other| level[*other] + 1).max();
            level[at] = highest.unwrap_or(0).min(LEVELS);
        }
    }
    let mut out: Vec<Bridge> = Vec::new();
    for (at, deck) in decks.iter().enumerate() {
        let mut open: Vec<Shape> = Vec::new();
        for (other, beside) in decks.iter().enumerate().filter(|(other, _)| *other != at) {
            let cross = under[at].contains(&other) || under[other].contains(&at);
            open.extend(opened(deck, beside, cross));
        }
        let shape = union(&stroke(&deck.street.line, deck.street.width));
        let mut edge: Vec<Edge> = sides(deck, &shape, open)
            .iter()
            .flat_map(|side| edges(side, &landings))
            .collect();
        // A whole bridge has the edges, not the streets on it, but for one that passes over another.
        if under[at].is_empty() && share(&deck.street.line, &carried) > CARRIED {
            edge.clear();
        }
        out.push(Bridge {
            level: level[at],
            edge,
            shape,
        });
    }
    out.sort_by_key(|bridge| bridge.level);
    (spans, out)
}
