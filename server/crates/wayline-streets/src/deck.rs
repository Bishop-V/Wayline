//! Bridges.
//!
//! A bridge has the colour of the streets with a dark edge down each side, so nobody can tell
//! where a street runs onto one, and it stands out from what it passes over. The map draws every
//! bridge as a line, over all the streets on the ground. That leaves two things to work out here:
//! where the edges are, open where streets join and fading out where the bridge comes down, and
//! which bridges have to be drawn once more because they pass over another. Lines that meet share
//! a point, and those of two bridges over each other don't.

use crate::{
    Area, Deck, Line, Point, Shape, Street, Ways,
    joint::{self, beside_at},
    mend, over,
    plane::{
        Cutter, Measured, Near, along, area, boxed, cross, crossing_at, difference, dot, grow,
        intersection, length, line_length, nearest, ring_area, smooth, start, stroke, sub, union,
        unit,
    },
    walkway::{WALKWAY, Walkway, paths, walkways_down},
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
/// A street that runs this far inside an outline makes it a bridge of streets.
const CARRIES: f64 = 10.0;
/// On a shorter bridge it takes no more than this share of the edge. Together with `FADE` that
/// keeps within what a tile sees of the ground around it, so the fade is the same in every tile.
const SHARE: f64 = 1.0 / 3.0;
/// It does so in this many steps, too many to see them.
pub(crate) const STEPS: u8 = 16;
/// An edge that has turned this far, as a cosine, has turned a corner.
const CORNER: f64 = 0.766;

/// How wide the map draws a sidewalk on a bridge.
const SIDEWALK_BAND: f64 = 2.8;
/// How far a bridge's outline can be from what it carries, and the share of it that has to be
/// that near.
const BESIDE: f64 = 6.0;
const COVERED: f64 = 0.7;
/// A bridge with streets along it has this share of its outline under them. One that only passes
/// under a street has less.
const STREETED: f64 = 0.25;
/// How many square metres of a bridge are under another when it isn't just drawn a little over it.
const UNDER: f64 = 8.0;
/// Two bridges' outlines that are this near to each other touch.
const TOUCH: f64 = 0.4;
/// A bridge lies over the street it comes down to for this long.
const LAP: f64 = 1.2;
/// The smallest hole a whole bridge has, in square metres.
const SPECK: f64 = 12.0;
/// How much wider than its path a footbridge's own outline is, so the edges show outside it.
const RIM: f64 = 0.8;
/// The share of a street or path that has to be on an outline for it to be the bridge's.
const CARRIED: f64 = 0.8;
/// How many square metres of a footbridge are over a road when it doesn't just come down on it.
const ON_ROAD: f64 = 6.0;
/// A whole bridge of streets ends square where a street comes down: its outline is cut off this
/// far past there, and this far to both sides of the street.
const PAST: f64 = 8.0;
const ASIDE: f64 = 5.0;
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
    /// Whether it carries only paths and passes under one with streets.
    pub low: bool,
    /// Whether no street runs along it, so its shadow is thin.
    pub narrow: bool,
    /// Whether the map gives it an outline. A footbridge without one is only its paths.
    pub outlined: bool,
    /// Whether it passes over a road, rails or water.
    pub over: bool,
    /// Its outline, filled.
    pub shape: Vec<Shape>,
    /// Its edges.
    pub edge: Vec<Edge>,
}

impl Span {
    /// Whether it is drawn itself. A footbridge without an outline is only its paths.
    pub(crate) fn is_drawn(&self) -> bool {
        self.outlined || !self.narrow
    }

    /// Where it is among the streets on bridges, for the tile.
    pub(crate) fn level(&self) -> &'static str {
        if self.low { "low" } else { "0" }
    }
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
pub(crate) fn apart(p: Point, line: &Line) -> f64 {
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
/// `slanted` says which of the two had an end slanted into another lane, and `first` whether this
/// deck comes before the other.
fn opened(deck: &Deck, other: &Deck, cross: bool, slanted: [bool; 2], first: bool) -> Vec<Shape> {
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
    // Pieces that carry on or meet at a corner keep their edges right up to it.
    let more = if slanted[1] && joint::lands_on(two, one) {
        // What slants into this deck opens no more of its edge than it covers.
        -0.1
    } else if slanted[0] && joint::lands_on(one, two) {
        0.1
    } else if joint::one_surface(deck, other) {
        // Where their edges all but coincide, one of the two keeps its own.
        if first { -0.1 } else { 0.1 }
    } else if places.is_empty() {
        HALVES * 2.0
    } else if places.iter().any(|p| beside_at(*p, one, two)) {
        HALVES
    } else {
        0.1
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
fn sides(deck: &Deck, shape: &[Shape], mut open: Vec<Shape>, mouths: [f64; 2]) -> Vec<Line> {
    let line = &deck.street.line;
    let n = line.len();
    let steps = [(line[0], line[1]), (line[n - 1], line[n - 2])];
    for ((end, before), mouth) in steps.into_iter().zip(mouths) {
        if let Some(way) = unit(sub(end, before)).filter(|_| mouth > 0.1) {
            let across = vec![along(end, way, -0.05), along(end, way, 0.05)];
            open.extend(stroke(&across, mouth - 0.1));
        }
    }
    let open = Cutter::new(&union(&open));
    shape
        .iter()
        .flatten()
        .flat_map(|ring| open.clip_ring(ring, false))
        // Points a few centimetres apart turn a line's soft shadow into specks.
        .map(|mut side| {
            let last = side.pop();
            side.dedup_by(|next, kept| length(sub(*next, *kept)) < 0.08);
            side.extend(last);
            side
        })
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
        let line = measured.between(from, to);
        Edge {
            fades: fades(&line, cut, fade),
            line,
        }
    };
    parts
        .map(edge)
        .filter(|edge| edge.line.len() >= 2)
        .collect()
}

/// How far an edge fades in from each end that is `cut` off at the ground. Each step is drawn by
/// itself, so a fade round a corner leaves its shadow in spikes: it stops short of the first one,
/// which is then inside the unfaded piece, its two sides joined.
fn fades(line: &Line, cut: [bool; 2], most: f64) -> [f64; 2] {
    let back: Line = line.iter().rev().copied().collect();
    let runs = [run(line), run(&back)];
    [0, 1].map(|end| {
        let fade = most.min(runs[end] - 1.0);
        // Under a metre, the steps would be specks of their own.
        if cut[end] && fade >= 1.0 { fade } else { 0.0 }
    })
}

/// How far a line runs from its start before it turns a corner.
fn run(line: &[Point]) -> f64 {
    let ways = line.windows(2).map(|s| sub(s[1], s[0]));
    let Some(first) = ways.clone().find_map(unit) else {
        return 0.0;
    };
    let straight = |way: &Point| unit(*way).is_none_or(|way| dot(way, first) > CORNER);
    ways.take_while(straight).map(length).sum()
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
    // The fade at the other end may have taken all of the line but a point.
    if fade <= 0.0 || line.len() < 2 {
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
pub(crate) fn foot(line: &Line, wide: f64) -> Option<Shape> {
    let way = unit(sub(line[1], line[0]))?;
    Some(boxed(line[0], way, [-wide, 3.0], [-wide, wide]))
}

/// The ground just past where `street`, which starts there, comes down. A mapped outline that
/// reaches it leaves a spike in the road it leads to, and a ragged step beside it.
fn past(street: &Street) -> Option<Shape> {
    let way = unit(sub(street.line[1], street.line[0]))?;
    let side = street.width / 2.0 + ASIDE;
    Some(boxed(street.line[0], way, [-PAST, 0.0], [-side, side]))
}

/// What a bridge covers of the ground that `street`, which starts where it comes down, leads to.
fn lap(street: &Street) -> Option<Shape> {
    let way = unit(sub(street.line[1], street.line[0]))?;
    let side = street.width / 2.0;
    Some(boxed(street.line[0], way, [-LAP, 0.5], [-side, side]))
}

/// The edges round a whole bridge, fading out where it is `open`, though not at the gap for a path
/// that `joins` it.
fn around(ring: &Line, open: &Cutter, joins: &Cutter, most: f64) -> Vec<Edge> {
    let parts = open.clip_ring(ring, false).into_iter();
    let edge = |line: Line| {
        let whole = length(sub(line[0], line[line.len() - 1])) < 0.01;
        let fade = most.min(line_length(&line) * SHARE);
        let cut = ends(&line).map(|p| !whole && !joins.holds(p));
        Edge {
            fades: fades(&line, cut, fade),
            line,
        }
    };
    parts.map(edge).collect()
}

/// Whether a street runs along this outline, not merely across it.
fn has_streets(shape: &Shape, decks: &[Deck]) -> bool {
    let inside = Cutter::new(std::slice::from_ref(shape));
    decks.iter().any(|deck| {
        let parts = inside.clip(&deck.street.line, true);
        parts.iter().map(|part| line_length(part)).sum::<f64>() > CARRIES
    })
}

/// Where the paths on a bridge of only paths run off its end, so no edge goes across them.
fn path_ends(shape: &Shape, ways: &Ways) -> Vec<Shape> {
    let inside = Cutter::new(std::slice::from_ref(shape));
    let near = Cutter::new(&grow(&vec![shape.clone()], 0.5));
    let paths = ways.walkways.iter().filter(|path| path.of.len() >= 2);
    let ends = paths.clone().enumerate().flat_map(|(at, path)| {
        let line = &path.of;
        let n = line.len();
        [(at, line[0], line[1]), (at, line[n - 1], line[n - 2])]
    });
    // An end on another path is where they meet, such as a way across a wide bridge.
    let joined = |at: usize, end: Point| {
        let others = paths.clone().enumerate().filter(|(other, _)| *other != at);
        let mut lines = others.map(|(_, path)| &path.of);
        lines.any(|line| apart(end, line) < MEETS)
    };
    let ends = ends.filter(|(at, end, _)| !joined(*at, *end));
    ends.filter_map(|(_, end, before)| {
        let out = unit(sub(end, before))?;
        let off = near.holds(end) && !inside.holds(along(end, out, 2.0));
        off.then(|| boxed(end, out, [-0.5, 3.0], [-2.5, 2.5]))
    })
    .collect()
}

/// The parts of an edge off a whole bridge, which has edges of its own. An end that is still the
/// edge's own keeps its fade.
fn outside(edge: &Edge, carried: &Cutter) -> Vec<Edge> {
    let own = ends(&edge.line);
    let fade = |end: usize, p: Point| {
        if length(sub(p, own[end])) < 0.1 {
            edge.fades[end]
        } else {
            0.0
        }
    };
    let parts = carried.clip(&edge.line, false).into_iter();
    parts
        .filter(|line| line_length(line) > 1.0)
        .map(|line| Edge {
            fades: [fade(0, line[0]), fade(1, line[line.len() - 1])],
            line,
        })
        .collect()
}

/// How much of `line` is inside.
pub(crate) fn share(line: &Line, inside: &Cutter) -> f64 {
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

fn total(shapes: &[Shape]) -> f64 {
    shapes.iter().map(area).sum()
}

/// A paved area in one tile.
struct Piece {
    shape: Vec<Shape>,
    tile: [u32; 2],
}

/// The paved areas sorted: the outlines of low bridges, those of other bridges, and the rest,
/// which are squares. Bridges carry
/// streets or paths on bridges all along. A square under a bridge doesn't: the bridge goes on past
/// it, and it past the bridge.
///
/// The map doesn't say which of two bridges is on top. A bridge with only paths goes under one
/// with streets, as a street bridge has the longer way up.
fn outlines(ways: &Ways, decks: &[Deck]) -> [Vec<Shape>; 3] {
    let streets = |deck: &Deck| stroke(&deck.street.line, deck.street.width);
    let streets = union(&decks.iter().flat_map(streets).collect());
    let paths = ways.walkways.iter().filter(|path| path.of.len() >= 2);
    let mut near: Vec<Shape> = paths.flat_map(|path| stroke(&path.of, WALKWAY)).collect();
    near.extend_from_slice(&streets);
    let near = grow(&union(&near), BESIDE);
    // Tiles have their outlines the other way round, which would be areas less than nothing.
    let areas = ways.areas.iter().map(|Area { shape, tile }| Piece {
        shape: union(&vec![shape.clone()]),
        tile: *tile,
    });
    let part = |piece: &Piece, of: &Vec<Shape>| {
        total(&intersection(&piece.shape, of)) / total(&piece.shape).max(0.01)
    };
    let (carried, open): (Vec<Piece>, Vec<Piece>) =
        areas.partition(|piece| part(piece, &near) > COVERED);
    let (streeted, bare): (Vec<Piece>, Vec<Piece>) = carried
        .into_iter()
        .partition(|piece| part(piece, &streets) > STREETED);
    let shapes = |pieces: Vec<Piece>| pieces.into_iter().flat_map(|piece| piece.shape);
    let mut high: Vec<Shape> = shapes(streeted).collect();
    let over = union(&high.iter().chain(&streets).cloned().collect());
    let (mut low, mut rest): (Vec<Piece>, Vec<Piece>) = bare.into_iter().partition(|piece| {
        let under = intersection(&piece.shape, &over);
        total(&grow(&under, -0.5)) > UNDER
    });
    // What goes on from a low bridge in the next tile is as low.
    let mut at = 0;
    while at < low.len() {
        let (tile, one) = (low[at].tile, grow(&low[at].shape, 0.5));
        let (more, others): (Vec<Piece>, Vec<Piece>) = rest.into_iter().partition(|piece| {
            piece.tile != tile && total(&intersection(&one, &grow(&piece.shape, 0.5))) > 1.0
        });
        low.extend(more);
        rest = others;
        at += 1;
    }
    high.extend(shapes(rest));
    // A bridge with only paths is its paths, unless its outline is the shape of it.
    let whole = |shapes: Vec<Shape>| -> Vec<Shape> {
        let carries = |shape: &Shape| has_streets(shape, decks) || !over::overrun(shape, ways);
        union(&shapes).into_iter().filter(carries).collect()
    };
    [
        whole(shapes(low).collect()),
        whole(high),
        union(&shapes(open).collect()),
    ]
}

/// Where paths are a bridge's: beside one of streets, or on a mapped outline.
fn taken(decks: &[Deck], mapped: &[Shape]) -> Cutter {
    let streets = |deck: &Deck| stroke(&deck.street.line, deck.street.width);
    let streets = union(&decks.iter().flat_map(streets).collect());
    let mut taken = grow(&streets, BESIDE);
    taken.extend_from_slice(mapped);
    Cutter::new(&union(&taken))
}

/// What a footbridge can be seen to pass over.
struct Below<'a> {
    road: Vec<Shape>,
    lines: &'a [Line],
}

impl Below<'_> {
    /// Whether any of it is under `shape`. A path that only comes down to a road isn't over it.
    fn under(&self, shape: &[Shape]) -> bool {
        let inside = Cutter::new(shape);
        self.lines
            .iter()
            .any(|line| !inside.clip(line, true).is_empty())
            || total(&intersection(&shape.to_vec(), &self.road)) > ON_ROAD
    }
}

/// Says which paths have railings of their own, and where those pass over something.
fn rail(walkway: &mut [Walkway], taken: &Cutter, below: &Below<'_>) {
    for path in walkway.iter_mut() {
        path.railed = share(&path.line, taken) < 0.5;
        path.over = path.railed && below.under(&stroke(&path.line, WALKWAY));
    }
    over::shade(walkway, &below.road, below.lines);
    over::square_ends(walkway);
}

/// Where a footbridge has no outline on the map, one as wide as its paths, so it has edges like any
/// bridge. A path beside a bridge of streets, or on one with an outline, is that bridge's. Those of
/// one that passes under a street are low, so it stays hidden there.
fn footbridges(ways: &Ways, decks: &[Deck], mapped: &[Shape]) -> [Vec<Shape>; 2] {
    let streets = |deck: &Deck| stroke(&deck.street.line, deck.street.width);
    let streets = union(&decks.iter().flat_map(streets).collect());
    let taken = taken(decks, mapped);
    let free = ways
        .walkways
        .iter()
        .filter(|path| path.of.len() >= 2 && share(&path.of, &taken) < 0.5);
    let drawn = free
        .flat_map(|path| stroke(&path.of, WALKWAY + RIM))
        .collect();
    let (low, high): (Vec<Shape>, Vec<Shape>) = closed(&drawn)
        .into_iter()
        .partition(|shape| total(&intersection(&vec![shape.clone()], &streets)) > UNDER);
    [low, high]
}

/// The bridge with this outline and all that it carries. The map draws streets and sidewalks a
/// little wider than some bridges, and the edges have to go round them.
fn carrying(outline: Shape, ways: &Ways, decks: &[Deck]) -> Vec<Shape> {
    let mut all = vec![outline];
    let inside = Cutter::new(&grow(&all, 1.0));
    let streets = decks
        .iter()
        .map(|Deck { street, .. }| (&street.line, street.width));
    let sidewalks = ways.walkways.iter().filter(|path| {
        let kind = path.style.as_deref();
        matches!(kind, Some("sidewalk" | "footway" | "pedestrian" | "steps"))
    });
    for (line, width) in streets.chain(sidewalks.map(|path| (&path.of, SIDEWALK_BAND))) {
        if line_length(line) > 1.0 && share(line, &inside) > CARRIED {
            all.extend(stroke(line, width + 1.0));
        }
    }
    // Not all of a bike path has to be on this bridge.
    let on_it = Cutter::new(&all[..1]);
    let bikes = ways
        .walkways
        .iter()
        .filter(|path| path.style.as_deref() == Some("cycleway"));
    let parts = bikes.flat_map(|path| on_it.clip(&path.of, true));
    let long = parts.filter(|part| line_length(part) > FOOT);
    all.extend(long.flat_map(|part| stroke(&part, WALKWAY + 1.0)));
    all
}

/// Adds road to the first street on a bridge at this level, or as one of its own without edges.
fn pave(out: &mut Vec<Bridge>, level: u8, shape: Vec<Shape>) {
    if let Some(bridge) = out.iter_mut().find(|bridge| bridge.level == level) {
        bridge.shape.extend(shape);
        bridge.shape = union(&bridge.shape);
    } else {
        out.push(Bridge {
            level,
            edge: Vec::new(),
            shape: union(&shape),
        });
    }
}

/// The bridges: whole ones, the paths on them, and the streets on bridges, the lowest first.
pub(crate) struct Bridges {
    pub span: Vec<Span>,
    pub walkway: Vec<Walkway>,
    pub bridge: Vec<Bridge>,
    /// The paved areas that are no bridge's outline.
    pub open: Vec<Shape>,
}

/// Works out the bridges. `road` is the roadbed under them.
pub(crate) fn bridges(ways: &Ways, road: &[Shape]) -> Bridges {
    let mapped_as = whole(&ways.decks);
    let decks = joint::merged(ways, mapped_as.clone());
    if decks.is_empty() && ways.walkways.is_empty() {
        return Bridges {
            span: Vec::new(),
            walkway: Vec::new(),
            bridge: Vec::new(),
            open: union(&ways.areas.iter().map(|area| area.shape.clone()).collect()),
        };
    }
    let down = down(ways, &decks);
    let landings = landings(ways, &decks, &down, road);
    let [mut low, mut high, open_areas] = outlines(ways, &decks);
    mend::outlines(&mut low, ways, &decks);
    mend::outlines(&mut high, ways, &decks);
    let mapped: Vec<Shape> = low.iter().chain(&high).cloned().collect();
    let [low_paths, high_paths] = footbridges(ways, &decks, &mapped);
    low.extend(low_paths);
    let low = union(&low);
    // The parts of a bridge can be mapped one by one, with a slit between them.
    let mut high: Vec<Shape> = closed(&high)
        .into_iter()
        .flat_map(|outline| carrying(outline, ways, &decks))
        .collect();
    high.extend(high_paths);
    // Which passes over which goes by the lanes as mapped, not by ends that slant into others.
    let under: Vec<Vec<usize>> = mapped_as
        .iter()
        .map(|one| {
            let others = mapped_as.iter().enumerate();
            let below = others
                .filter(|(_, other)| !joint::one_surface(one, other) && passes_over(one, other));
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
    let mut covered = closed(&high);
    let gores = mend::between(&decks, &level, &mut covered);
    let carried = Cutter::new(&grow(&covered, 0.2));
    let (joins, mut walkway) = paths(ways, &low, &covered);
    let below = Below {
        road: road.to_vec(),
        lines: &ways.below,
    };
    rail(&mut walkway, &taken(&decks, &mapped), &below);
    let outlines = union(&mapped);
    let walls = Cutter::new(&union(
        &ways
            .buildings
            .iter()
            .map(|ring| vec![ring.clone()])
            .collect(),
    ));
    let mut ramps = landings.clone();
    ramps.extend(down.iter().filter_map(|street| foot(&street.line, FOOT)));
    let mut open = ramps.clone();
    open.extend(walkways_down(ways, &decks));
    // The outlines of two that touch can leave a speck of ground between them.
    let mut lower = low.clone();
    for shape in union(&low.into_iter().chain(covered.clone()).collect()) {
        let holes = shape.into_iter().skip(1);
        let specks = holes.filter(|ring| ring_area(ring).abs() < SPECK);
        lower.extend(specks.map(|ring| vec![ring.into_iter().rev().collect()]));
    }
    let lower = closed(&lower);
    let past = union(&down.iter().filter_map(past).collect());
    // Where a path goes from one to the other, neither has an edge along the other.
    let joins = union(&joins);
    let spans = |low: bool, shapes: &[Shape], other: &[Shape]| -> Vec<Span> {
        let met = intersection(&joins, &grow(&union(&other.to_vec()), TOUCH));
        let open: Vec<Shape> = open.iter().chain(&met).cloned().collect();
        let ramps: Vec<Shape> = ramps.iter().chain(&met).cloned().collect();
        let (all_open, met) = (Cutter::new(&union(&open)), Cutter::new(&grow(&met, 0.1)));
        let span = |shape: &Shape| {
            // A footbridge comes down where its paths leave it, and nowhere short of that.
            let narrow = !has_streets(shape, &decks);
            // Its edges run right to its ends, evenly, where those of a street's bridge fade out.
            let (open, most) = if narrow {
                let mut ends = ramps.clone();
                ends.extend(path_ends(shape, ways));
                (Some(Cutter::new(&union(&ends))), 0.0)
            } else {
                (None, FADE)
            };
            let open = open.as_ref();
            let edge = |ring: &Line| around(ring, open.unwrap_or(&all_open), &met, most);
            let own = vec![shape.clone()];
            let parts = if narrow { own } else { difference(&own, &past) };
            let part = |shape: Shape| {
                let own = vec![shape.clone()];
                let inside = Cutter::new(&own);
                let meeting = |edge| mend::off_walls(edge, &inside, &walls);
                Span {
                    low,
                    narrow,
                    outlined: total(&intersection(&own, &outlines)) > total(&own) / 2.0,
                    over: below.under(&own),
                    edge: shape.iter().flat_map(edge).flat_map(meeting).collect(),
                    shape: vec![shape.clone()],
                }
            };
            parts.into_iter().map(part).collect::<Vec<_>>()
        };
        shapes.iter().flat_map(span).collect()
    };
    let mut span = spans(true, &lower, &covered);
    span.extend(spans(false, &covered, &lower));
    let landings = Cutter::new(&landings);
    let mut out: Vec<Bridge> = Vec::new();
    for (at, deck) in decks.iter().enumerate() {
        let mut open: Vec<Shape> = Vec::new();
        for (other, beside) in decks.iter().enumerate().filter(|(other, _)| *other != at) {
            let cross = under[at].contains(&other) || under[other].contains(&at);
            let slanted = [at, other].map(|i| decks[i].street.line != mapped_as[i].street.line);
            open.extend(opened(deck, beside, cross, slanted, at < other));
        }
        let mut shape = union(&stroke(&deck.street.line, deck.street.width));
        let mut edge: Vec<Edge> = sides(deck, &shape, open, joint::mouths(deck, &decks))
            .iter()
            .flat_map(|side| edges(side, &landings))
            .collect();
        // A whole bridge has the edges, not the streets on it, but for one that passes over another.
        // Only part of a long bridge's outline may be around this tile, so one that is mostly off
        // it loses the edges on it one by one, and every tile draws the same.
        if under[at].is_empty() {
            if share(&deck.street.line, &carried) > CARRIED {
                edge.clear();
            } else {
                edge = edge
                    .into_iter()
                    .flat_map(|e| outside(&e, &carried))
                    .collect();
            }
        }
        // No seam shows where its street goes on along the ground.
        let foot = down
            .iter()
            .filter(|street| ends(&deck.street.line).contains(&street.line[0]));
        let laps: Vec<Shape> = foot.filter_map(lap).collect();
        if !laps.is_empty() {
            shape.extend(laps);
            shape = union(&shape);
        }
        out.push(Bridge {
            level: level[at],
            edge,
            shape,
        });
    }
    // What the streets don't cover by themselves: between them, beside them, and where one
    // carries on or forks from another.
    let mut bare = mend::paving(&decks, &level, &covered);
    for (level, shape) in gores {
        bare.entry(level).or_default().extend(shape);
    }
    let paved: Vec<Shape> = bare.values().flatten().cloned().collect();
    let thin = mend::slivers(&decks, &paved, &covered);
    bare.entry(0).or_default().extend(thin);
    for (level, shape) in bare.into_iter().filter(|(_, shape)| !shape.is_empty()) {
        pave(&mut out, level, shape);
    }
    out.sort_by_key(|bridge| bridge.level);
    joint::stitch(&mut out);
    Bridges {
        span,
        walkway,
        bridge: out,
        open: open_areas,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fade_stops_where_the_edge_turns_a_corner() {
        let side = vec![[0.0, 0.0], [6.0, 0.0], [6.0, 60.0]];
        let ground = vec![vec![vec![
            [-5.0, -2.0],
            [1.0, -2.0],
            [1.0, 2.0],
            [-5.0, 2.0],
        ]]];
        let edges = edges(&side, &Cutter::new(&ground));
        assert_eq!(edges.len(), 1);
        let [from, to] = edges[0].fades;
        assert!((from - 4.0).abs() < 0.1 && to == 0.0, "{from} {to}");
    }
}
