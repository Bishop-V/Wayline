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

/// How wide the map draws a sidewalk on a bridge.
const SIDEWALK_BAND: f64 = 2.8;
/// How wide a footpath on a bridge is taken to be.
const WALKWAY: f64 = 2.5;
/// How far a bridge's outline can be from what it carries, and the share of it that has to be
/// that near.
const BESIDE: f64 = 6.0;
const COVERED: f64 = 0.7;
/// A bridge with streets along it has this share of its outline under them. One that only passes
/// under a street has less.
const STREETED: f64 = 0.25;
/// How many square metres of a bridge are under another when it isn't just drawn a little over it.
const UNDER: f64 = 8.0;
/// A bridge lies over the street it comes down to for this long.
const LAP: f64 = 1.2;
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
    /// Whether it carries only paths and passes under one with streets.
    pub low: bool,
    /// Its outline, filled.
    pub shape: Vec<Shape>,
    /// Its edges.
    pub edge: Vec<Edge>,
}

impl Span {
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

/// What a bridge covers of the ground that `street`, which starts where it comes down, leads to.
fn lap(street: &Street) -> Option<Shape> {
    let way = unit(sub(street.line[1], street.line[0]))?;
    let side = street.width / 2.0;
    Some(boxed(street.line[0], way, [-LAP, 0.5], [-side, side]))
}

/// Where paths on bridges come down: at the ends that no other line on a bridge goes on from.
fn walkways_down(ways: &Ways, decks: &[Deck]) -> Vec<Shape> {
    let lines = || {
        let paths = ways.walkways.iter().map(|path| &path.of);
        decks.iter().map(|deck| &deck.street.line).chain(paths)
    };
    let mut out = Vec::new();
    for line in ways.walkways.iter().map(|path| &path.of) {
        if line.len() < 2 {
            continue;
        }
        let back: Line = line.iter().rev().copied().collect();
        for one in [line, &back] {
            // One line can come twice, whole or in part, from two tiles.
            let goes_on = lines().any(|other| {
                apart(one[0], other) < WALKWAY && other.iter().any(|p| apart(*p, line) > WALKWAY)
            });
            if !goes_on {
                out.extend(foot(one, WALKWAY * 2.0));
            }
        }
    }
    out
}

/// The edges round a whole bridge, fading out where it is `open`, though not at the gap for a path
/// that `joins` it.
fn around(ring: &Line, open: &Cutter, joins: &Cutter) -> Vec<Edge> {
    let parts = open.clip_ring(ring, false).into_iter();
    let edge = |line: Line| {
        let whole = length(sub(line[0], line[line.len() - 1])) < 0.01;
        let fade = FADE.min(line_length(&line) * SHARE);
        Edge {
            fades: ends(&line).map(|p| if whole || joins.holds(p) { 0.0 } else { fade }),
            line,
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

fn total(shapes: &[Shape]) -> f64 {
    shapes.iter().map(area).sum()
}

/// A paved area in one tile.
struct Piece {
    shape: Vec<Shape>,
    tile: [u32; 2],
}

/// The outlines of bridges among the paved areas, those of the low bridges apart. They carry
/// streets or paths on bridges all along. A square under a bridge doesn't: the bridge goes on past
/// it, and it past the bridge.
///
/// The map doesn't say which of two bridges is on top. A bridge with only paths goes under one
/// with streets, as a street bridge has the longer way up.
fn outlines(ways: &Ways, decks: &[Deck]) -> [Vec<Shape>; 2] {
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
    let (streeted, bare): (Vec<Piece>, Vec<Piece>) = areas
        .filter(|piece| part(piece, &near) > COVERED)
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
    [union(&shapes(low).collect()), union(&high)]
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
    for part in bikes.flat_map(|path| on_it.clip(&path.of, true)) {
        if line_length(&part) > FOOT {
            all.extend(stroke(&part, WALKWAY + 1.0));
        }
    }
    all
}

/// A path on a bridge, or a part of one.
#[derive(Debug, Clone, Default)]
pub struct Walkway {
    /// Along the middle.
    pub line: Line,
    /// Its kind on the map.
    pub kind: Option<String>,
    /// Whether it is on a low bridge, under the others.
    pub low: bool,
}
impl Walkway {
    /// Whether it is for bikes.
    pub(crate) fn is_cycleway(&self) -> bool {
        self.kind.as_deref() == Some("cycleway")
    }
}

/// Where paths on bridges go from the high bridges down to the low ones, and the paths, in parts
/// where some of one is low.
fn paths(ways: &Ways, low: &[Shape], high: &[Shape]) -> (Vec<Shape>, Vec<Walkway>) {
    let (below, above) = (Cutter::new(low), Cutter::new(high));
    let (mut joins, mut out) = (Vec::new(), Vec::new());
    for path in ways.walkways.iter().filter(|path| path.of.len() >= 2) {
        let mut show = |line: Line, low: bool| {
            out.push(Walkway {
                line,
                kind: path.style.clone(),
                low,
            });
        };
        if below.clip(&path.of, true).is_empty() {
            show(path.of.clone(), false);
            continue;
        }
        for part in above.clip(&path.of, false) {
            let on_low = share(&part, &below) > 0.5;
            show(part, on_low);
        }
        for part in above.clip(&path.of, true) {
            let back: Line = part.iter().rev().copied().collect();
            // Whether the path comes from a low bridge at each end of the part.
            let ends = [&part, &back].map(|part| {
                let way = unit(sub(part[1], part[0]))?;
                let before = along(part[0], way, -1.5);
                let goes_on = apart(before, &path.of) < 0.5;
                (goes_on && below.holds(before)).then_some((part[0], way))
            });
            let under = ends.iter().all(Option::is_some);
            if !under {
                for (at, way) in ends.into_iter().flatten() {
                    joins.push(boxed(at, way, [-3.0, 3.0], [-WALKWAY, WALKWAY]));
                }
            }
            show(part, under);
        }
    }
    (joins, out)
}

/// The bridges: whole ones, the paths on them, and the streets on bridges, the lowest first.
pub(crate) struct Bridges {
    pub span: Vec<Span>,
    pub walkway: Vec<Walkway>,
    pub bridge: Vec<Bridge>,
}

/// Works out the bridges. `road` is the roadbed under them.
pub(crate) fn bridges(ways: &Ways, road: &[Shape]) -> Bridges {
    let decks = whole(&ways.decks);
    if decks.is_empty() && ways.walkways.is_empty() {
        return Bridges {
            span: Vec::new(),
            walkway: Vec::new(),
            bridge: Vec::new(),
        };
    }
    let down = down(ways, &decks);
    let landings = landings(ways, &decks, &down, road);
    let [low, high] = outlines(ways, &decks);
    // The parts of a bridge can be mapped one by one, with a slit between them.
    let high: Vec<Shape> = closed(&high)
        .into_iter()
        .flat_map(|outline| carrying(outline, ways, &decks))
        .collect();
    let covered = closed(&high);
    let carried = Cutter::new(&grow(&covered, 0.2));
    let (joins, walkway) = paths(ways, &low, &covered);
    let mut open = landings.clone();
    open.extend_from_slice(&joins);
    let joins = Cutter::new(&grow(&union(&joins), 0.1));
    open.extend(down.iter().filter_map(|street| foot(&street.line, FOOT)));
    open.extend(walkways_down(ways, &decks));
    let open = Cutter::new(&union(&open));
    // The outlines of two that touch can leave a speck of ground between them.
    let mut lower = low.clone();
    for shape in union(&low.into_iter().chain(covered.clone()).collect()) {
        let holes = shape.into_iter().skip(1);
        let specks = holes.filter(|ring| ring_area(ring).abs() < SPECK);
        lower.extend(specks.map(|ring| vec![ring.into_iter().rev().collect()]));
    }
    let low = closed(&lower).into_iter().map(|shape| (true, vec![shape]));
    let span = low
        .chain(covered.into_iter().map(|shape| (false, vec![shape])))
        .map(|(low, shape)| Span {
            low,
            edge: shape
                .iter()
                .flatten()
                .flat_map(|ring| around(ring, &open, &joins))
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
        let mut shape = union(&stroke(&deck.street.line, deck.street.width));
        let mut edge: Vec<Edge> = sides(deck, &shape, open)
            .iter()
            .flat_map(|side| edges(side, &landings))
            .collect();
        // A whole bridge has the edges, not the streets on it, but for one that passes over another.
        if under[at].is_empty() && share(&deck.street.line, &carried) > CARRIED {
            edge.clear();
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
    out.sort_by_key(|bridge| bridge.level);
    Bridges {
        span,
        walkway,
        bridge: out,
    }
}
