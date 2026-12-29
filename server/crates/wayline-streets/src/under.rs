//! What runs under something else, and what stops at a road.
//!
//! A street or lane on the ground that runs into a building is drawn faintly over it, so it doesn't
//! look chopped off at the wall. No one-way arrow goes over a building or a bridge its road runs
//! under. A path on a bridge that ends on a road stops at the road's edge, as one does at a curb.

use crate::{
    Line, Point, Shape, Street, Styled, Ways,
    deck::{Bridge, apart},
    plane::{
        Cutter, along, difference, dot, grow, intersection, length, line_length, stroke, sub,
        union, unit,
    },
};

/// A way runs at least this far into a building before it shows over it.
const INTO: f64 = 3.0;
/// Lines meet when they are this close.
const MEETS: f64 = 0.8;
/// Gaps narrower than twice this between the lanes under a roof are filled, as between the pumps of
/// a station, where thin stripes would look torn.
const SLIT: f64 = 1.5;
/// No arrow is this near to the next place that holds them off.
const EVERY: f64 = 3.0;
/// A deck covers a gap to a road that is narrower than twice this.
const NARROW: f64 = 0.4;
/// A slit narrower than twice this is left alone.
const THIN: f64 = 0.1;
/// A path stops this far outside a road: half the width it is drawn at, so its round end does too.
const CLEAR: f64 = 1.3;
/// No more of a path's end is cut off than this.
const MOST: f64 = 8.0;
/// How finely a path's end is gone along.
const STEP: f64 = 0.2;

/// The parts of the ground's ways inside buildings, and where arrows are held off.
#[derive(Debug, Default)]
pub(crate) struct Under {
    pub(crate) covered: Vec<Shape>,
    pub(crate) arrows: Vec<Point>,
}

/// Places along a line, its start among them.
fn places(line: &Line) -> impl Iterator<Item = Point> + '_ {
    line.windows(2).flat_map(|s| {
        let way = sub(s[1], s[0]);
        let long = length(way);
        let steps = (long / EVERY).ceil().max(1.0);
        let on = unit(way).unwrap_or([0.0, 0.0]);
        (0..)
            .map(f64::from)
            .take_while(move |step| *step < steps)
            .map(move |step| along(s[0], on, step * long / steps))
    })
}

/// Whether a way goes on from `end`, or `end` is no end of `line` at all.
fn goes_on(end: Point, line: &Line, ways: &Ways) -> bool {
    let tip = |p: Point| length(sub(p, end)) < 0.01;
    if !tip(line[0]) && !tip(line[line.len() - 1]) {
        return true;
    }
    ways.streets
        .iter()
        .chain(&ways.lanes)
        .chain(&ways.tunnels)
        .chain(&ways.tunnel_lanes)
        .filter(|on| on.line.len() >= 2 && on.line != *line)
        .any(|on| apart(end, &on.line) < MEETS)
}

/// The parts of a way inside the buildings that show over them. A driveway that ends in a house's
/// garage stays under its roof.
fn roofed<'a>(
    street: &'a Street,
    inside: &'a Cutter,
    ways: &'a Ways,
) -> impl Iterator<Item = Line> + 'a {
    let shows = move |part: &Line| {
        let ends = [part[0], part[part.len() - 1]];
        line_length(part) >= INTO && ends.iter().all(|end| goes_on(*end, &street.line, ways))
    };
    inside.clip(&street.line, true).into_iter().filter(shows)
}

/// The part of a way inside buildings, and whether each of its ends is where a wall cut it.
struct Roof {
    part: Line,
    width: f64,
    cut: [bool; 2],
}

impl Roof {
    fn new(part: Line, street: &Street) -> Self {
        let whole = [street.line[0], street.line[street.line.len() - 1]];
        let cut = [part[0], part[part.len() - 1]]
            .map(|end| whole.iter().all(|tip| length(sub(end, *tip)) > 0.01));
        Self {
            part,
            width: street.width,
            cut,
        }
    }

    /// The part, run on past the walls that cut it, so it meets them square to no wall but its own.
    fn past_the_walls(&self) -> Line {
        let mut line = self.part.clone();
        let beyond = |end: Point, from: Point| {
            unit(sub(end, from)).map(|way| along(end, way, 2.0 * self.width))
        };
        let last = line.len() - 1;
        let after = beyond(line[last], line[last - 1]).filter(|_| self.cut[1]);
        let before = beyond(line[0], line[1]).filter(|_| self.cut[0]);
        line.extend(after);
        if let Some(before) = before {
            line.insert(0, before);
        }
        line
    }
}

/// Whether `p` is on a wall, where a way can be seen to come out.
fn on_wall(walls: &[Shape], p: Point) -> bool {
    walls.iter().flatten().any(|ring| {
        let mut closed = ring.clone();
        closed.extend(ring.first().copied());
        apart(p, &closed) < MEETS
    })
}

/// Drops the parts that lead nowhere that shows: each end is at a wall, or meets another part that
/// is kept.
fn leading_out(mut roofs: Vec<Roof>, walls: &[Shape]) -> Vec<Roof> {
    loop {
        let kept: Vec<bool> = (0..roofs.len())
            .map(|at| {
                let part = &roofs[at].part;
                [part[0], part[part.len() - 1]].iter().all(|end| {
                    let meets = |(other, roof): (usize, &Roof)| {
                        other != at && apart(*end, &roof.part) < MEETS
                    };
                    on_wall(walls, *end) || roofs.iter().enumerate().any(meets)
                })
            })
            .collect();
        if kept.iter().all(|kept| *kept) {
            return roofs;
        }
        let mut kept = kept.into_iter();
        roofs.retain(|_| kept.next().unwrap_or(false));
    }
}

pub(crate) fn under(ways: &Ways, bridges: &[Bridge]) -> Under {
    let rings = ways.buildings.iter().map(|ring| vec![ring.clone()]);
    let walls = union(&rings.collect());
    let inside = Cutter::new(&walls);
    let decks: Vec<Shape> = bridges.iter().flat_map(|b| b.shape.clone()).collect();
    let below = Cutter::new(&union(&decks));
    let ground = ways.streets.iter().chain(&ways.lanes);
    let ground: Vec<&Street> = ground.filter(|street| street.line.len() >= 2).collect();
    let roofs: Vec<Roof> = ground
        .iter()
        .flat_map(|street| roofed(street, &inside, ways).map(move |part| Roof::new(part, street)))
        .collect();
    let decked = ground
        .iter()
        .flat_map(|street| below.clip(&street.line, true));
    let arrows = roofs
        .iter()
        .map(|roof| roof.part.clone())
        .chain(decked)
        .flat_map(|part| places(&part).collect::<Vec<_>>())
        .collect();
    let drawn: Vec<Shape> = leading_out(roofs, &walls)
        .iter()
        .flat_map(|roof| stroke(&roof.past_the_walls(), roof.width))
        .collect();
    // Lanes side by side or meeting at an angle leave slits: grown and shrunk again, there are none.
    let closed = grow(&grow(&union(&drawn), SLIT), -SLIT);
    Under {
        covered: intersection(&closed, &walls),
        arrows,
    }
}

/// Takes the decks over the slits of bare ground that they leave beside a road, which would show
/// as white slivers. A narrow sidewalk there is not bare, and stays in sight.
pub(crate) fn close_slits(bridges: &mut [Bridge], road: &Vec<Shape>, paved: &Vec<Shape>) {
    for bridge in bridges {
        let beside = grow(&bridge.shape, 2.0 * NARROW);
        let mut both = intersection(road, &grow(&beside, 2.0 * NARROW));
        both.extend(bridge.shape.clone());
        let both = union(&both);
        let closed = grow(&grow(&both, NARROW), -NARROW);
        let bare = difference(&difference(&closed, &both), paved);
        // Slivers too thin to see as white would only show as ticks on the road.
        let slits = grow(&grow(&intersection(&bare, &beside), -THIN), THIN);
        if !slits.is_empty() {
            // A hair over the sides of the deck and the road, so that nothing shows between.
            bridge.shape.extend(difference(&grow(&slits, 0.05), paved));
            bridge.shape = union(&bridge.shape);
        }
    }
}

/// Whether another line goes from `end` by a way that is none of `ways`.
fn leaves(other: &Line, end: Point, ways: &[Point]) -> bool {
    let new = |next: &Point| {
        unit(sub(*next, end)).is_some_and(|to| ways.iter().all(|way| dot(*way, to) < 0.9))
    };
    (0..other.len())
        .filter(|at| length(sub(other[*at], end)) < 0.3)
        .flat_map(|at| [at.checked_sub(1), Some(at + 1)])
        .flatten()
        .filter_map(|next| other.get(next))
        .any(new)
}

/// Whether a path goes on from its first point, another way than it came.
fn carries_on(line: &Line, others: &[Line]) -> bool {
    let end = line[0];
    // `ours` is the way the path came in by, seen from its end.
    unit(sub(line[1], end))
        .is_some_and(|ours| others.iter().any(|other| leaves(other, end, &[ours])))
}

/// Whether a place is on one of the roads, or `spare` metres from it.
fn on_road(roads: &[&Street], p: Point, spare: f64) -> bool {
    roads
        .iter()
        .any(|road| apart(p, &road.line) < road.width / 2.0 + spare)
}

/// Places along a line every `STEP`, each with the segment it is on and how far along it is.
fn walk(line: &Line) -> impl Iterator<Item = (usize, f64, Point)> + '_ {
    let segments = line.windows(2).enumerate().scan(0.0, |gone, (at, s)| {
        let before = *gone;
        *gone += length(sub(s[1], s[0]));
        Some((at, before, s[0], sub(s[1], s[0])))
    });
    segments.flat_map(|(at, before, from, to)| {
        let long = length(to);
        let way = unit(to).unwrap_or([0.0, 0.0]);
        (0..)
            .map(|step| f64::from(step) * STEP)
            .take_while(move |step| *step < long)
            .map(move |step| (at, before + step, along(from, way, step)))
    })
}

/// `line` with its first point moved back off the road it ends on.
fn cut_back(line: &Line, roads: &[&Street]) -> Option<Line> {
    if roads.is_empty() {
        return None;
    }
    let mut steps = walk(line).take_while(|(_, gone, _)| *gone <= MOST);
    let Some((at, _, p)) = steps.find(|(_, _, p)| !on_road(roads, *p, CLEAR)) else {
        // A short one is all on the road.
        return (line_length(line) <= MOST).then(Vec::new);
    };
    // Not from just short of a bend, where what is left would stick out sideways.
    let short = line.len() > at + 2 && length(sub(line[at + 1], p)) < 1.0;
    let mut out = if short { Vec::new() } else { vec![p] };
    out.extend(&line[at + 1..]);
    Some(out)
}

/// Whether a path leaves `line` at one of its points, another way than the line goes either side.
/// A second copy of the line, from the next tile, doesn't.
fn branches(line: &Line, at: usize, others: &[Line]) -> bool {
    let here = line[at];
    let toward = |next: Option<&Point>| next.and_then(|next| unit(sub(*next, here)));
    let ours = [toward(line.get(at - 1)), toward(line.get(at + 1))];
    let ours: Vec<Point> = ours.into_iter().flatten().collect();
    others.iter().any(|other| leaves(other, here, &ours))
}

/// Takes a path's first point back off a road that it ends on or all but. Others that it passes over are
/// below it.
fn stop(line: &mut Line, all: &[Line], roads: &[&Street]) {
    if line.len() < 2 || carries_on(line, all) {
        return;
    }
    let end = line[0];
    let ends_on = roads
        .iter()
        .copied()
        .filter(|road| on_road(&[*road], end, CLEAR));
    let ends_on: Vec<&Street> = ends_on.collect();
    // No further back than where another path branches off, which would be left hanging.
    let held = (1..line.len()).find(|at| branches(line, *at, all));
    let held = held.unwrap_or(line.len() - 1);
    if let Some(cut) = cut_back(&line[..=held].to_vec(), &ends_on) {
        let from = if cut.len() >= 2 {
            cut
        } else {
            vec![line[held]]
        };
        let rest = line[held + 1..].iter();
        *line = from.into_iter().chain(rest.copied()).collect();
    }
}

/// The paths on bridges, their ends taken back off the roads that they end on.
pub(crate) fn stopped(ways: &Ways) -> Vec<Styled<Line>> {
    let roads = ways.decks.iter().map(|deck| &deck.street);
    let roads: Vec<&Street> = roads
        .chain(&ways.streets)
        .chain(&ways.lanes)
        .filter(|road| road.line.len() >= 2)
        .collect();
    // A path on the ground carries one on too.
    let ground = ways.paths.iter().map(|path| &path.line);
    let all = ways.walkways.iter().map(|path| &path.of);
    let all: Vec<Line> = all
        .chain(ground)
        .filter(|l| l.len() >= 2)
        .cloned()
        .collect();
    let mut out = ways.walkways.clone();
    for path in &mut out {
        path.of.reverse();
        stop(&mut path.of, &all, &roads);
        path.of.reverse();
        stop(&mut path.of, &all, &roads);
    }
    out.retain(|path| path.of.len() >= 2);
    out
}
