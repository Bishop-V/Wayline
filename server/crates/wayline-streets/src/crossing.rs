//! Crosswalks. A mapped one keeps its mapped line and pieces, and the curb comes to it; one is
//! guessed from curb to curb only where nothing is mapped near.

use crate::{
    Crossing, Footing, Line, Point, SIDEWALK, Shape, Street, Ways,
    junction::{once, same_course},
    plane::{
        Cutter, Measured, Near, along, area, boxed, cross, crossing_at, difference, dot, grow,
        intersection, length, line_length, nearest, start, stroke, sub, union, unit,
    },
};

/// Crosswalks stop this far from the curb.
pub(crate) const GUTTER: f64 = 0.45;
/// The curb is looked for this far each way from a street's middle.
const REACH: f64 = 45.0;
/// Two guessed crosswalks whose middles are this close are one.
const SAME: f64 = 4.0;
/// Two mapped lines this close are one crosswalk mapped twice.
const TWICE: f64 = 2.0;
/// No crosswalk is guessed this near to a mapped one, which says where people cross there.
const CORNER: f64 = 9.0;
/// Two crosswalks in one line with no more road than this between them are one.
const BETWEEN: f64 = 9.0;
/// How far out of line they may be.
const ASKEW: f64 = 1.5;
/// An end goes on to a curb this near.
const NEAR_CURB: f64 = 5.0;
/// A crosswalk moves no further than this from its mapped line to clear a street beside it.
const SHIFTED: f64 = 3.0;
/// From an end that the map puts on a kerb, the paint goes this far to the curb drawn.
const KERB_REACH: f64 = 10.0;
/// A crosswalk's width, with a little to spare, as the curb is shaped to it.
const WIDE: f64 = 3.6;
/// How far past a mapped kerb the road is taken back,
const BACK: f64 = 4.5;
/// and how round the corners of that are.
const ROUNDED: f64 = 1.2;
/// A notch in the curb narrower than twice this is filled.
const FILL: f64 = 3.0;
/// A mapped crosswalk that strays no further than this from a straight line is drawn straight.
const BEND: f64 = 2.5;
/// A footway this short between two crossings is a traffic island.
const ISLAND: f64 = 8.0;
/// The narrowest that is left around every street's middle. A mapped kerb counts above the
/// street's set width, and a street's line is often not in the middle of its road.
const LANE: f64 = 1.2;
/// Paint shorter than this, left beside an island, is none at all.
const STUB: f64 = 1.5;
/// How far a curb comes in from the set width of a street that runs alongside a crosswalk.
const SHIFT: f64 = 1.2;

struct Found {
    ends: [Point; 2],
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
fn curb_to_curb(part: &Line, road: &Cutter, middles: &Near) -> Option<[Point; 2]> {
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
    if size > long * 1.6 + 4.0 {
        return None;
    }
    let way = unit(sub(b, a))?;
    Some([along(a, way, GUTTER), along(b, way, -GUTTER)])
}

/// Two over the same spot are one guessed crosswalk. Two that only meet at an island are not.
fn same_spot([a, b]: [Point; 2], [c, d]: [Point; 2]) -> bool {
    let middle = |a: Point, b: Point| along(a, sub(b, a), 0.5);
    let from_first = nearest(middle(a, b), c, d).1;
    let from_second = nearest(middle(c, d), a, b).1;
    let apart = |a: Point, b: Point, p: Point, q: Point| {
        cross(sub(b, a), sub(p, a)) * cross(sub(b, a), sub(q, a)) < 0.0
    };
    from_first.min(from_second) < SAME || apart(a, b, c, d) && apart(c, d, a, b)
}

/// What an end of a mapped crossing comes to.
#[derive(Clone, Copy, PartialEq)]
enum End {
    /// A sidewalk or footway, whose kerb is half its width short of the end.
    Sidewalk,
    /// A traffic island, or a kerb mapped as such.
    Kerb,
    /// Another crossing, or nothing that the map says.
    Open,
}

/// A mapped crossing, from kerb to kerb along its own line.
#[derive(Clone)]
struct Piece {
    line: Line,
    /// Whether each end of `line` is on a kerb that the map gives.
    kerbs: [bool; 2],
    rank: u8,
    style: Option<String>,
    /// Whether it is walked: see [`is_walked`].
    walked: bool,
}

/// The mapped crossings, and what they ask of the roadbed.
pub(crate) struct Mapped {
    pieces: Vec<Piece>,
    /// The road short of the kerb beyond an island, where a bike track runs between the two.
    add: Vec<Shape>,
    /// The road past the kerb beyond an island, and which way out of the road that is.
    past: Vec<(Vec<Shape>, Point, Point)>,
    /// Every crosswalk end on a sidewalk, and which way out of the road it goes.
    ends: Vec<(Point, Point)>,
    /// The road past the kerbs that crossings come to.
    pub(crate) cut: Vec<Shape>,
    /// The islands between the pieces of a crossing.
    pub(crate) islands: Vec<Shape>,
}

/// Whether two places are one on the map.
fn meets(a: Point, b: Point) -> bool {
    length(sub(a, b)) < JOINED
}

/// The first and last points of a line.
fn tips(line: &Line) -> [Point; 2] {
    [line[0], line[line.len() - 1]]
}

/// The line without its first `from` and last `to` metres, or nothing where that leaves none.
fn trimmed(line: &Line, from: f64, to: f64) -> Option<Line> {
    let long = line_length(line);
    if long - from - to < 0.5 {
        return None;
    }
    let mut back: Line = start(line, long - to);
    back.reverse();
    let mut out = start(&back, long - from - to);
    out.reverse();
    Some(out)
}

/// The traffic islands: short footways from one crossing to another, that no longer walk joins. One
/// that does join is how people get round a corner, not a refuge in the road.
fn island_ways(ways: &Ways) -> Vec<&Line> {
    let crossed = |end: Point| {
        let mut all = ways.crossings.iter().filter(|c| c.line.len() >= 2);
        all.any(|c| tips(&c.line).iter().any(|p| meets(*p, end)))
    };
    let footways = ways.paths.iter().filter(|p| p.footing == Footing::Foot);
    let walks = ways.sidewalks.iter().map(|walk| &walk.line);
    let (short, long): (Vec<&Line>, Vec<&Line>) = footways
        .map(|path| &path.line)
        .chain(walks)
        .filter(|line| line.len() >= 2)
        .partition(|line| line_length(line) < ISLAND);
    let joined = |line: &Line| {
        let mut points = long.iter().flat_map(|other| other.iter());
        points.any(|p| line.iter().any(|q| meets(*p, *q)))
    };
    short
        .into_iter()
        .filter(|line| tips(line).into_iter().all(crossed) && !joined(line))
        .collect()
}

/// One crossing cut in two where map tiles meet comes as two that run over each other. Makes
/// them one again, so it is neither painted twice nor cut short.
fn stitched(mut all: Vec<Crossing>) -> Vec<Crossing> {
    let on = |p: Point, line: &Line| nearest_on(line, p) < 0.1;
    let mut at = 0;
    while at < all.len() {
        let found = (0..all.len()).filter(|i| *i != at).find_map(|i| {
            let (mine, other) = (&all[at].line, &all[i].line);
            let [start, _] = tips(mine);
            let end = *other.last()?;
            // `other` begins before `mine` does and ends part way along it.
            let alike = all[i].style == all[at].style;
            if !alike || !on(start, other) || !on(end, mine) || on(other[0], mine) {
                return None;
            }
            let far = Measured::new(other).place(start)?;
            let mut line = Measured::new(other).between(0.0, far);
            line.pop();
            line.extend(mine.iter().copied());
            Some((i, line))
        });
        let Some((i, line)) = found else {
            at += 1;
            continue;
        };
        all[at].line = line;
        all.remove(i);
        at = 0;
    }
    all
}

/// Whether all there is on one side of this island is a bike track: the mapped island parts the
/// track from the road. Drawn, it would be a slab at the corner, so the crosswalk runs over it.
fn parts_off_a_track(ways: &Ways, island: &Line) -> bool {
    tips(island).iter().any(|end| {
        ways.crossings.iter().any(|c| {
            let line = &c.line;
            let touches = line.len() >= 2 && tips(line).iter().any(|p| meets(*p, *end));
            let goes_over = |other: &Line| {
                line.windows(2)
                    .any(|a| other.windows(2).any(|b| crossing_at(a, b).is_some()))
            };
            let mut tracks = ways.paths.iter().filter(|p| p.footing == Footing::Cycle);
            touches
                && tracks.any(|track| goes_over(&track.line))
                && !ways.streets.iter().any(|street| goes_over(&street.line))
        })
    })
}

/// The mapped crossings, with the two on either side of an island in `over` made one.
fn over_islands(ways: &Ways, over: &[&Line]) -> Vec<Crossing> {
    let mut all: Vec<Crossing> = ways.crossings.clone();
    all.retain(|c| c.line.len() >= 2);
    for island in over {
        let [from, to] = tips(island);
        let at = |end: Point, all: &[Crossing]| {
            let ends_there = |c: &Crossing| tips(&c.line).iter().any(|p| meets(*p, end));
            all.iter()
                .position(|c| c.style.as_deref() != Some("cycle") && ends_there(c))
        };
        let (Some(one), Some(other)) = (at(from, &all), at(to, &all)) else {
            continue;
        };
        if one == other {
            continue;
        }
        let far = |c: &Crossing, end: Point| {
            let [a, b] = tips(&c.line);
            if meets(a, end) { b } else { a }
        };
        let line = vec![far(&all[one], from), far(&all[other], to)];
        let longer = line_length(&all[one].line) > line_length(&all[other].line);
        let style = all[if longer { one } else { other }].style.clone();
        all[one] = Crossing { line, style };
        all.remove(other);
    }
    all
}

/// Whether another crossing carries straight on from the island that this one ends on at `end`,
/// heading `way`: the island is then a refuge part way over, not one cut off at a corner.
fn carries_on(ways: &Ways, islands: &[&Line], end: Point, way: Point) -> bool {
    let on_it = |p: Point| {
        islands.iter().any(|i| {
            [end, p]
                .iter()
                .all(|q| tips(i).iter().any(|t| meets(*t, *q)))
        })
    };
    ways.crossings
        .iter()
        .filter(|crossing| crossing.line.len() >= 2)
        .any(|crossing| {
            let line = &crossing.line;
            let n = line.len();
            [(line[0], line[1]), (line[n - 1], line[n - 2])]
                .iter()
                .any(|(tip, next)| {
                    on_it(*tip) && unit(sub(*next, *tip)).is_some_and(|on| dot(on, way) > 0.9)
                })
        })
}

/// The sidewalks and footways, filed by place.
fn walkways(ways: &Ways) -> Near {
    let mut near = Near::default();
    for walk in &ways.sidewalks {
        near.add_line(&walk.line, 0);
    }
    for path in ways.paths.iter().filter(|p| p.footing == Footing::Foot) {
        near.add_line(&path.line, 0);
    }
    near
}

/// The road from a kerb on the way `way`, `long` metres and as wide as the crosswalk there, with
/// round corners, as a curb that comes out to a crosswalk has.
fn rounded_box(kerb: Point, way: Point, long: f64) -> Vec<Shape> {
    let inner = boxed(
        along(kerb, way, ROUNDED),
        way,
        [0.0, long - ROUNDED * 2.0],
        [ROUNDED - WIDE / 2.0, WIDE / 2.0 - ROUNDED],
    );
    grow(&vec![inner], ROUNDED)
}

/// A traffic island: round-ended and longer along the street than across it, as a refuge is, and
/// as long across as the footway over it.
fn island(line: &Line) -> Vec<Shape> {
    let [from, to] = tips(line);
    let long = length(sub(to, from));
    let Some(way) = unit(sub(to, from)) else {
        return Vec::new();
    };
    let street = [-way[1], way[0]];
    let round = (long.min(WIDE) / 2.0 - 0.05).max(0.0);
    let half = (long * 1.5).max(WIDE) / 2.0 - round;
    let across = long / 2.0 - round;
    let middle = along(from, way, long / 2.0);
    let inner = boxed(middle, street, [-half, half], [-across, across]);
    grow(&vec![inner], round)
}

/// The road around the streets' middles that a curb never comes into: each street's width, less
/// `give` on each side.
fn middles_of<'a>(streets: impl Iterator<Item = &'a Street>, give: f64) -> Vec<Shape> {
    let long = streets.filter(|street| street.line.len() >= 2);
    let cores = long.flat_map(|s| stroke(&s.line, (s.width - give * 2.0).max(LANE)));
    union(&cores.collect())
}

/// Whether the road goes on from `end` further than a crosswalk's paint is taken on.
fn goes_on_past(road: &Cutter, end: Point, way: Point) -> bool {
    let far = NEAR_CURB + GUTTER;
    let ahead = road.clip(&[end, along(end, way, far)], true);
    ahead
        .first()
        .is_some_and(|part| length(sub(part[0], end)) < 0.1 && line_length(part) > far - 0.05)
}

/// How far `at` is from a line.
fn nearest_on(line: &Line, at: Point) -> f64 {
    line.windows(2)
        .map(|step| nearest(at, step[0], step[1]).1)
        .fold(f64::MAX, f64::min)
}

/// A crosswalk runs straight from curb to curb: one mapped with a slight bend loses it.
fn unbent(line: Line) -> Line {
    let [first, last] = tips(&line);
    let straight = line.iter().all(|p| nearest(*p, first, last).1 < BEND);
    if straight { vec![first, last] } else { line }
}

/// Whether a crossing is painted for walking: nothing is built for one with no paint, or for a
/// bike crossing, whether it says it is one or runs along a bike path.
fn is_walked(ways: &Ways, style: &Option<String>, line: &Line) -> bool {
    let [first, last] = tips(line);
    let middle = along(first, sub(last, first), 0.5);
    let way = unit(sub(last, first));
    let along_it = |step: &[Point]| {
        nearest(middle, step[0], step[1]).1 < BESIDE
            && way.is_some_and(|way| {
                unit(sub(step[1], step[0])).is_some_and(|on| dot(on, way).abs() > 0.9)
            })
    };
    let mut tracks = ways.paths.iter().filter(|p| p.footing == Footing::Cycle);
    !matches!(style.as_deref(), Some("none" | "cycle"))
        && !tracks.any(|track| track.line.windows(2).any(along_it))
}

/// How far a crosswalk along `line` moves to clear a street that it runs beside, when an end on a
/// sidewalk lies a little inside that street's width. Without this the curb would have to come out
/// to it, and a corner would no longer be one curve.
fn out_of_streets(line: &Line, ends: [End; 2], streets: &Near, all: &[Street]) -> Point {
    let [first, last] = tips(line);
    let Some(way) = unit(sub(last, first)) else {
        return [0.0, 0.0];
    };
    let mut step = [0.0, 0.0];
    for (end, p) in ends.into_iter().zip([first, last]) {
        if end != End::Sidewalk {
            continue;
        }
        for &(a, b, at) in streets.around(p, 12.0) {
            let beside = unit(sub(b, a)).is_some_and(|on| dot(on, way).abs() > 0.8);
            let (on_it, far) = nearest(p, a, b);
            let need = all[at].width / 2.0 + GUTTER - far;
            if beside && need > length(step) && need <= SHIFTED {
                let out = unit(sub(p, on_it)).unwrap_or_default();
                step = [out[0] * need, out[1] * need];
            }
        }
    }
    step
}

/// Steps apart the pieces whose paint would touch at a corner.
fn part_pieces(pieces: &mut [Piece]) {
    let lines: Vec<(&Line, bool)> = pieces
        .iter()
        .map(|piece| (&piece.line, piece.walked))
        .collect();
    let steps = steps(&lines);
    for (piece, step) in pieces.iter_mut().zip(steps) {
        step_aside(&mut piece.line, step);
    }
}

/// Reads the mapped crossings. `road` is the roadbed as the widths draw it.
pub(crate) fn mapped(ways: &Ways, road: &Cutter) -> Mapped {
    let mut middles = Near::default();
    for (at, street) in ways.streets.iter().enumerate() {
        middles.add_line(&street.line, at);
    }
    let (over, islands): (Vec<&Line>, Vec<&Line>) = island_ways(ways)
        .into_iter()
        .partition(|island| parts_off_a_track(ways, island));
    let crossed = stitched(over_islands(ways, &over));
    let walked = walkways(ways);
    let ends_at = |end: Point| {
        if islands
            .iter()
            .any(|i| tips(i).iter().any(|p| meets(*p, end)))
        {
            End::Kerb
        } else if walked.nearest(end, JOINED).is_some() {
            End::Sidewalk
        } else {
            End::Open
        }
    };
    let mut out = Mapped {
        pieces: Vec::new(),
        add: Vec::new(),
        past: Vec::new(),
        ends: Vec::new(),
        cut: Vec::new(),
        islands: islands.iter().flat_map(|i| island(i)).collect(),
    };
    let mut found: Vec<([End; 2], [Point; 2])> = Vec::new();
    for crossing in &crossed {
        // Only over a street, or beside one as a piece over a bike track is.
        let [first, last] = tips(&crossing.line);
        let middle = along(first, sub(last, first), 0.5);
        if middles.nearest(middle, 15.0).is_none() {
            continue;
        }
        let ends = [first, last].map(ends_at);
        let half = ends.map(|end| match end {
            End::Sidewalk => SIDEWALK / 2.0,
            End::Kerb | End::Open => 0.0,
        });
        let Some(line) = trimmed(&crossing.line, half[0], half[1]) else {
            continue;
        };
        let line = unbent(line);
        found.push((ends, tips(&line)));
        out.pieces.push(Piece {
            walked: is_walked(ways, &crossing.style, &line),
            line,
            kerbs: ends.map(|end| end != End::Open),
            rank: match crossing.style.as_deref() {
                Some("none") => 0,
                Some("unknown") | None => 2,
                Some(_) => 1,
            },
            style: crossing.style.clone(),
        });
    }
    for (piece, (ends, _)) in out.pieces.iter_mut().zip(&found) {
        if piece.walked {
            let step = out_of_streets(&piece.line, *ends, &middles, &ways.streets);
            step_aside(&mut piece.line, step);
        }
    }
    part_pieces(&mut out.pieces);
    let pieces = std::mem::take(&mut out.pieces);
    // Nothing is built for a crossing with no paint.
    for (piece, found) in pieces.iter().zip(&found).filter(|(p, _)| p.walked) {
        out.reach_curbs(&piece.line, *found, (ways, &islands, road));
    }
    out.pieces = pieces;
    // All the way in on the street crossed, but never into one that runs alongside.
    let kept = middles_of(ways.streets.iter(), SHIFT);
    // At a corner the curb stays as it is, one smooth curve, and the paint goes on to it.
    let ends = std::mem::take(&mut out.ends);
    let open = |(_, way, at): &(Vec<Shape>, Point, Point)| {
        !ends
            .iter()
            .any(|(other, its)| length(sub(*at, *other)) < CORNER && dot(*way, *its).abs() < 0.75)
    };
    out.past.retain(open);
    // Nor where it would take a bite out of an island.
    let isles = out.islands.clone();
    out.past
        .retain(|(past, ..)| intersection(past, &isles).is_empty());
    let past: Vec<Shape> = out
        .past
        .drain(..)
        .flat_map(|(past, way, at)| {
            let beside = ways.streets.iter().filter(|street| {
                let long = street.line.len() >= 2;
                let near = long && nearest_on(&street.line, at) < BACK + street.width;
                let ends = near.then(|| tips(&street.line));
                ends.and_then(|[a, b]| unit(sub(b, a)))
                    .is_some_and(|along| dot(along, way).abs() > 0.7)
            });
            difference(&past, &middles_of(beside, SHIFT))
        })
        .collect();
    out.cut = difference(&union(&past), &kept);
    out
}

impl Mapped {
    /// Brings the curb to the ends of a crosswalk along `line` that need it. `as_mapped` is where
    /// the map has those ends, before any step aside.
    fn reach_curbs(
        &mut self,
        line: &Line,
        (ends, as_mapped): ([End; 2], [Point; 2]),
        (ways, islands, road): (&Ways, &[&Line], &Cutter),
    ) {
        let n = line.len();
        for (end, kerb, inner) in [(0, line[0], line[1]), (1, line[n - 1], line[n - 2])] {
            let way = unit(sub(kerb, inner)).filter(|_| ends[end] == End::Sidewalk);
            let Some(way) = way else {
                continue;
            };
            // Where the map has it: a step aside must not take an end out of its corner.
            self.ends.push((as_mapped[end], way));
            let far = as_mapped[1 - end];
            // Where an island is mapped, so is the whole road: the curb comes to the kerb. Elsewhere
            // a crosswalk's end says where people step off, not how wide the street is all along,
            // and its paint goes on to the curb instead.
            if ends[1 - end] == End::Kerb && carries_on(ways, islands, far, [-way[0], -way[1]]) {
                self.past.push((rounded_box(kerb, way, BACK), way, kerb));
                let long = line_length(line).max(ROUNDED * 2.0 + 0.5);
                // From just inside the kerb, so no road bulges into the curb there.
                let from = along(kerb, way, -GUTTER);
                self.add.extend(rounded_box(from, [-way[0], -way[1]], long));
            }
            // An end that its paint could not reach a curb from: the curb comes to it.
            if goes_on_past(road, kerb, way) {
                self.past.push((rounded_box(kerb, way, BACK), way, kerb));
            }
        }
    }

    /// The islands to draw: those with road all round. Where there's land already, the island is
    /// drawn, and a second shape over it would be a loose slab.
    pub(crate) fn in_the_road(&self, road: &Vec<Shape>) -> Vec<Shape> {
        let clear = |island: &&Shape| {
            let over = difference(&vec![(*island).clone()], road);
            over.iter().map(area).sum::<f64>() < 1.0
        };
        self.islands.iter().filter(clear).cloned().collect()
    }

    /// Takes the roadbed to the kerbs.
    pub(crate) fn shape(&self, road: Vec<Shape>) -> Vec<Shape> {
        let mut whole = road;
        whole.extend(self.add.clone());
        let whole = union(&whole);
        if self.cut.is_empty() {
            return whole;
        }
        // The land around what is cut, with it, and the notches between them filled: two
        // crosswalks at a corner have one curb round both.
        let near = grow(&self.cut, FILL * 2.0);
        let mut land = difference(&near, &whole);
        land.extend(self.cut.clone());
        let filled = grow(&grow(&union(&land), FILL), -FILL);
        difference(&whole, &intersection(&filled, &near))
    }
}

/// The line without the points that lie on the way between their neighbours.
fn straightened(line: &[Point]) -> Line {
    let mut out: Line = Vec::new();
    for &p in line {
        if let [.., a, b] = out[..]
            && nearest(b, a, p).1 < 0.05
        {
            out.pop();
        }
        out.push(p);
    }
    out
}

/// Each part the way the line from `start` goes, and the parts in that order.
fn in_order(mut parts: Vec<Line>, start: Point) -> Vec<Line> {
    let from_start = |p: Point| length(sub(p, start));
    for part in &mut parts {
        if from_start(part[0]) > from_start(part[part.len() - 1]) {
            part.reverse();
        }
    }
    parts.sort_by(|a, b| from_start(a[0]).total_cmp(&from_start(b[0])));
    parts
}

/// What a crossing's mapped end says about where its paint ends.
struct Goes {
    /// Another piece goes on from it.
    on: bool,
    /// It is mapped at a kerb or a sidewalk.
    kerb: bool,
}

impl Goes {
    /// Where the paint that the road carries to the mapped end at `tip` ends, and how much of it
    /// is then left off as a gutter.
    fn to(&self, road: &Cutter, tip: Point, way: Point, gutter: f64) -> (Point, f64) {
        if self.on {
            return (tip, 0.0);
        }
        let reach = if self.kerb { KERB_REACH } else { NEAR_CURB };
        match clear_ahead(road, tip, way, reach) {
            Some(clear) => (along(tip, way, clear - GUTTER), 0.0),
            None => (tip, if self.kerb { gutter } else { 0.0 }),
        }
    }
}

/// The paint of a mapped crossing: what of its line is on the road, a gutter short of each kerb.
/// So it stops at the road's edge where the road is narrower than mapped, and at an island in it.
/// An end that the map says nothing about goes out to a curb that is just ahead.
fn painted(line: &Line, kerbs: [bool; 2], goes_on: [bool; 2], road: &Cutter) -> Vec<Line> {
    let whole = straightened(line);
    let long = line_length(&whole);
    let ends = tips(&whole);
    let mut parts = in_order(road.clip(&whole, true), ends[0]);
    if parts.iter().map(|part| line_length(part)).sum::<f64>() < (long * 0.5).min(WIDE * 2.0) {
        return Vec::new();
    }
    parts.retain(|part| line_length(part) >= STUB.min(long / 2.0));
    let gutter = GUTTER.min(long / 8.0);
    let last = parts.len().saturating_sub(1);
    let trim = |(at, part): (usize, Line)| {
        let [first_end, last_end] = [at == 0, at == last];
        let mut out = part;
        let n = out.len();
        // Where the road is cut inside the line, the paint stops a gutter short of the island.
        let mut back = [gutter, gutter];
        let tips = [(0, 0, 1, first_end), (1, n - 1, n - 2, last_end)];
        for (end, tip, inner, outer) in tips {
            // Within a hand of the mapped end, the road goes all the way to it.
            if !outer || length(sub(out[tip], ends[end])) > 0.05 {
                continue;
            }
            let way = unit(sub(out[tip], out[inner]))?;
            let goes = Goes {
                on: goes_on[end],
                kerb: kerbs[end],
            };
            (out[tip], back[end]) = goes.to(road, out[tip], way, gutter);
        }
        trimmed(&out, back[0], back[1])
    };
    parts.into_iter().enumerate().filter_map(trim).collect()
}

/// How far the road goes on from `from`, where a curb is a little past it; not what lies past an
/// island.
fn clear_ahead(road: &Cutter, from: Point, way: Point, reach: f64) -> Option<f64> {
    let reach = reach + GUTTER;
    let clear = road.clip(&[from, along(from, way, reach)], true);
    let part = clear
        .first()
        .filter(|part| length(sub(part[0], from)) < 0.1)?;
    let clear = line_length(part);
    (clear > GUTTER && clear < reach - 0.01).then_some(clear)
}

/// Two pieces mapped short of each other over a road that is mapped as two, one for each way, as
/// one line. Nothing but road lies between them, or they stay apart.
fn joined(a: &Line, b: &Line, road: &Cutter) -> Option<Line> {
    let [a0, a1] = tips(a);
    let way = unit(sub(a1, a0))?;
    let mut b = b.clone();
    if dot(way, sub(b[b.len() - 1], b[0])) < 0.0 {
        b.reverse();
    }
    let [b0, b1] = tips(&b);
    let straight = dot(way, unit(sub(b1, b0))?) > 0.95;
    let ahead = dot(way, sub(b0, a0)) > 0.0;
    let (mut first, second) = if ahead {
        (a.clone(), b)
    } else {
        (b, a.clone())
    };
    let (end, next) = (first[first.len() - 1], second[0]);
    let gap = sub(next, end);
    let in_line = cross(way, gap).abs() < ASKEW && (-1.0..BETWEEN).contains(&dot(way, gap));
    let between = length(gap);
    let on_road: f64 = road
        .clip(&[end, next], true)
        .iter()
        .map(|l| line_length(l))
        .sum();
    (straight && in_line && (between < 0.1 || on_road > between - 0.1)).then(|| {
        first.pop();
        first.extend(second.into_iter().skip(1));
        first
    })
}

/// Joins the pieces that end in the open road, short of each other.
fn join(mut pieces: Vec<Piece>, road: &Cutter) -> Vec<Piece> {
    let open = |piece: &Piece| !piece.kerbs[0] || !piece.kerbs[1];
    let painted = |piece: &Piece| piece.style.as_deref() != Some("none");
    let is_cycle = |piece: &Piece| piece.style.as_deref() == Some("cycle");
    let mut out: Vec<Piece> = Vec::new();
    while let Some(mut piece) = pieces.pop() {
        while open(&piece)
            && let Some((at, line)) = pieces.iter().enumerate().find_map(|(at, other)| {
                let alike = open(other)
                    && painted(other) == painted(&piece)
                    && is_cycle(other) == is_cycle(&piece);
                // Pieces that share a point are drawn as they are mapped.
                let apart = !tips(&piece.line)
                    .iter()
                    .any(|p| tips(&other.line).iter().any(|q| length(sub(*p, *q)) < 0.1));
                let line = joined(&piece.line, &other.line, road).filter(|_| alike && apart)?;
                Some((at, line))
            })
        {
            let other = pieces.swap_remove(at);
            if other.rank < piece.rank {
                piece.rank = other.rank;
                piece.style = other.style;
            }
            let ends = [line[0], line[line.len() - 1]];
            piece.kerbs = ends.map(|end| {
                [(&piece.line, piece.kerbs), (&other.line, other.kerbs)]
                    .iter()
                    .any(|(l, kerbs)| (0..2).any(|i| kerbs[i] && meets(tips(l)[i], end)))
            });
            piece.line = line;
        }
        out.push(piece);
    }
    out
}

/// Ends of two crosswalks closer than this make their paint run into each other at a corner.
const APART: f64 = 3.6;
/// Paint touches when each line is this near to meeting the other, a little over half its width,
/// or up to so far past it.
const TOUCH: f64 = 1.3;
const PAST: f64 = 2.0;
/// A crossing this close along a bike path is the path's own.
const BESIDE: f64 = 2.5;

/// How far a crosswalk steps aside from `other`, whose end comes to one of its own at a corner:
/// square to itself and away from where the other goes, so it still runs from curb to curb.
fn aside(line: &Line, other: &Line) -> Option<Point> {
    let [a, b] = tips(line);
    let [c, d] = tips(other);
    let (way, their) = (unit(sub(b, a))?, unit(sub(d, c))?);
    // Two in one line are pieces of one, and two side by side don't meet at a corner.
    if dot(way, their).abs() > 0.5 {
        return None;
    }
    let gaps = [a, b]
        .into_iter()
        .flat_map(|p| [c, d].map(|q| length(sub(p, q))));
    let gap = gaps.fold(f64::MAX, f64::min);
    let square = [-way[1], way[0]];
    let from = sub(along(c, sub(d, c), 0.5), along(a, sub(b, a), 0.5));
    let by = (APART - gap) * 0.6 * -dot(square, from).signum();
    (gap < APART).then(|| [square[0] * by, square[1] * by])
}

/// How far each painted line of `lines` steps aside so that none touch at a corner.
fn steps(lines: &[(&Line, bool)]) -> Vec<Point> {
    lines
        .iter()
        .map(|(line, painted)| {
            let others = lines
                .iter()
                .filter(|(other, painted)| *painted && other.len() >= 2);
            let asides = others.filter_map(|(other, _)| aside(line, other));
            // The furthest of them, when it has a corner at each end.
            let furthest = asides.max_by(|a, b| length(*a).total_cmp(&length(*b)));
            furthest
                .filter(|_| *painted && line.len() >= 2)
                .unwrap_or([0.0, 0.0])
        })
        .collect()
}

fn step_aside(line: &mut Line, step: Point) {
    for p in line {
        *p = [p[0] + step[0], p[1] + step[1]];
    }
}

/// Whether the paint of two crosswalks crosses near an end of both.
fn collide(a: &Line, b: &Line) -> bool {
    let ends = |line: &Line| {
        let n = line.len();
        [(0, 1), (n - 1, n - 2)]
            .map(|(end, before)| Some((line[end], unit(sub(line[end], line[before]))?)))
    };
    ends(a).into_iter().flatten().any(|(p, d)| {
        ends(b).into_iter().flatten().any(|(q, e)| {
            let turn = cross(d, e);
            // How far on from each end the other is.
            let on = cross(sub(q, p), e) / turn;
            let over = cross(sub(q, p), d) / turn;
            let near = |gap: f64| (-PAST..TOUCH).contains(&gap);
            turn.abs() > 0.8 && near(on) && near(over)
        })
    })
}

/// Steps apart the crosswalks whose paint would cross at a corner. Their mapped ends can be well
/// apart, and still meet once each is drawn out to the curb.
fn part_painted(pieces: &mut [Piece], road: &Cutter) {
    let drawn: Vec<Option<Line>> = pieces
        .iter()
        .map(|piece| {
            let walked = piece.walked && piece.line.len() >= 2;
            let parts = walked.then(|| painted(&piece.line, piece.kerbs, [false; 2], road))?;
            parts.into_iter().find(|part| part.len() >= 2)
        })
        .collect();
    let mut steps = vec![[0.0, 0.0]; pieces.len()];
    for (one, a) in drawn.iter().enumerate() {
        for (other, b) in drawn.iter().enumerate() {
            let (Some(a), Some(b)) = (a, b) else { continue };
            if one != other
                && collide(a, b)
                && let Some(step) = aside(a, b)
                && length(step) > length(steps[one])
            {
                steps[one] = step;
            }
        }
    }
    for (piece, step) in pieces.iter_mut().zip(steps) {
        step_aside(&mut piece.line, step);
    }
}

/// The mapped crosswalks, and one wherever a path or sidewalk goes over a street with none mapped
/// near.
pub(crate) fn crossings(ways: &Ways, mapped: &Mapped, road: &Cutter) -> Vec<Crossing> {
    let mut middles = Near::default();
    for (at, street) in ways.streets.iter().enumerate() {
        middles.add_line(&street.line, at);
    }
    let mut pieces = mapped.pieces.clone();
    pieces.sort_by_key(|piece| piece.rank);
    // Bike crossings are filed apart: one beside a crosswalk is not the same crossing twice.
    let is_cycle = |style: &Option<String>| style.as_deref() == Some("cycle");
    let mut taken = Near::default();
    let mut biked = Near::default();
    pieces.retain(|piece| {
        let [first, last] = tips(&piece.line);
        let middle = along(first, sub(last, first), 0.5);
        let filed = if is_cycle(&piece.style) {
            &mut biked
        } else {
            &mut taken
        };
        // One that only crosses it there is another, as the diagonals of a junction are.
        let twice = filed
            .around(middle, TWICE)
            .any(|(a, b, _)| same_course(&piece.line, &vec![*a, *b], TWICE));
        if !twice {
            filed.add_line(&piece.line, 0);
        }
        !twice
    });
    let mut pieces = join(pieces, road);
    part_painted(&mut pieces, road);
    let goes_on = |piece: &Piece, end: Point| {
        let others = pieces.iter().filter(|other| other.line != piece.line);
        others
            .flat_map(|other| tips(&other.line))
            .any(|p| meets(p, end))
    };
    let mut out = Vec::new();
    for piece in &pieces {
        let on = tips(&piece.line).map(|end| goes_on(piece, end));
        for line in painted(&piece.line, piece.kerbs, on, road) {
            if !is_cycle(&piece.style) {
                taken.add_line(&line, 0);
            }
            out.push(Crossing {
                line,
                style: piece.style.clone(),
            });
        }
    }
    let mut out = once(out);
    let sidewalks = ways.sidewalks.iter().map(|walk| &walk.line);
    let on_foot = ways.paths.iter().filter(|path| {
        // Bike paths go over streets with their own line.
        !matches!(path.footing, Footing::Cycle | Footing::Trail)
    });
    let walked = sidewalks.chain(on_foot.map(|path| &path.line));
    let mut kept: Vec<Found> = Vec::new();
    for line in walked {
        for part in road.clip(line, true) {
            let Some(ends) = curb_to_curb(&part, road, &middles) else {
                continue;
            };
            let middle = along(ends[0], sub(ends[1], ends[0]), 0.5);
            if taken.nearest(middle, CORNER).is_none()
                && !kept.iter().any(|k| same_spot(ends, k.ends))
            {
                kept.push(Found { ends });
            }
        }
    }
    out.extend(kept.into_iter().map(|crossing| Crossing {
        line: crossing.ends.to_vec(),
        style: None,
    }));
    let bike = biked_over(ways, road, &middles, &out);
    out.extend(bike);
    out
}

/// Where bike paths go over streets, apart from the mapped crossings in `drawn`.
fn biked_over(ways: &Ways, road: &Cutter, middles: &Near, drawn: &[Crossing]) -> Vec<Crossing> {
    let mut kept: Vec<Found> = Vec::new();
    let paths = ways.paths.iter().filter(|p| p.footing == Footing::Cycle);
    for part in paths.flat_map(|path| road.clip(&path.line, true)) {
        let Some(ends) = curb_to_curb(&part, road, middles) else {
            continue;
        };
        let mapped = drawn.iter().any(|crossing| {
            matches!(crossing.style.as_deref(), Some("none" | "cycle"))
                && same_spot(ends, tips(&crossing.line))
        });
        if !mapped && !kept.iter().any(|k| same_spot(ends, k.ends)) {
            kept.push(Found { ends });
        }
    }
    kept.into_iter()
        .map(|crossing| Crossing {
            line: crossing.ends.to_vec(),
            style: Some("cycle".to_owned()),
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
        let [a, b] = tips(&crosswalk.line);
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
