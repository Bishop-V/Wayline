//! The curb: the roadbed's edge, walked with the road on the left and land on the right. Whether
//! a stretch has a sidewalk is decided along it, one step after another.

use crate::{
    Footing, SIDEWALK, Ways,
    plane::{
        Cutter, Line, Near, Point, Shape, along, cross, crossing_at, dot, length, line_length,
        nearest, sub, thinned, unit,
    },
};

/// A path that ends this near to a sidewalk's band leads to it.
const BESIDE: f64 = 1.5;
/// The curb is looked at every so many metres.
const STEP: f64 = 1.0;
/// A sidewalk mapped this close to the curb is at the curb: there is no lawn between.
const USUAL: f64 = 6.5;
/// It stays there where the curb swings out for a while, up to this far.
const WIDEST: f64 = 12.5;
/// The drawn road may cover a mapped sidewalk by this much.
const COVERED: f64 = 3.0;
/// A bike path this far inside the roadbed edge still reaches onto the land side of the curb.
const CYCLE_INSIDE: f64 = 0.35;
/// A gap this short in a sidewalk is a gap in the map.
const SHORT_GAP: f64 = 9.0;
/// A block's corner has a sidewalk when the curb on both sides does and this little is between.
const CORNER_GAP: f64 = 26.0;
/// And when this little is between and a crosswalk lands on it.
const CROSSED_CORNER: f64 = 40.0;
/// The longest step aside in a curb.
const JOG: f64 = 12.0;
/// Two lines this close are one sidewalk.
const SAME: f64 = 0.7;
/// A sidewalk goes on round the curb to a crosswalk that it was mapped to, up to this far.
const TO_CROSSWALK: f64 = 14.0;
/// And past the crosswalk's middle, so that the whole of its kerb is on it.
const PAST: usize = 2;
/// A change of surface shorter than this is a slip of the map's lines.
const SHORT_SURFACE: usize = 5;

/// Whether a stretch of curb that turns this much is a block's corner.
fn is_corner(land: f64, road: f64) -> bool {
    land - road > 0.6 && road < 1.2
}

/// Whether a bike path runs between `from` and `to`.
fn cycle_between(from: Point, to: Point, cycles: &Near) -> bool {
    let step = sub(to, from);
    let dist = length(step);
    let Some(dir) = unit(step) else {
        return false;
    };
    let mid = along(from, step, 0.5);
    cycles.around(mid, dist / 2.0 + 1.0).any(|(a, b, _)| {
        unit(sub(*b, *a)).is_some_and(|way| cross(dir, way).abs() >= 0.4)
            && crossing_at(&[from, to], &[*a, *b]).is_some()
    })
}

/// Whether a bike path separates point `p` from a curb segment `[c0, c1]` at `curb`.
fn separated_by_cycle(curb: Point, c0: Point, c1: Point, p: Point, cycles: &Near) -> bool {
    let Some(heading) = unit(sub(c1, c0)) else {
        return false;
    };
    let land = [heading[1], -heading[0]];
    if dot(sub(p, curb), land) <= -CYCLE_INSIDE {
        return false;
    }
    cycle_between(along(curb, land, -CYCLE_INSIDE), p, cycles)
}

/// The mapped sidewalks, filed by place.
pub(crate) struct Walks {
    pub(crate) near: Near,
    /// Those made of something else than usual, whose tag is their place in `surfaces`.
    surfaced: Near,
    surfaces: Vec<String>,
}

impl Walks {
    /// `bed` is the roadbed: a crossing goes on past it over a lane's mouth, which is how many
    /// mappers carry a sidewalk on.
    pub(crate) fn new(ways: &Ways, bed: &Cutter) -> Self {
        let (mut near, mut surfaced) = (Near::default(), Near::default());
        let mut surfaces: Vec<String> = Vec::new();
        for walk in &ways.sidewalks {
            near.add_line(&walk.line, 0);
            let Some(surface) = &walk.surface else {
                continue;
            };
            let known = surfaces.iter().position(|s| s == surface);
            surfaced.add_line(&walk.line, known.unwrap_or(surfaces.len()));
            if known.is_none() {
                surfaces.push(surface.clone());
            }
        }
        for crossing in &ways.crossings {
            for part in bed.clip(&crossing.line, false) {
                near.add_line(&part, 0);
            }
        }
        Self {
            near,
            surfaced,
            surfaces,
        }
    }

    /// What the sidewalk nearest to `p` is made of, when that isn't the usual. The basemap has the
    /// same sidewalk without its surface, so one that lies as near as makes no difference counts.
    fn surface(&self, p: Point) -> Option<usize> {
        if self.surfaces.is_empty() {
            return None;
        }
        let (_, nearest, _) = self.near.nearest(p, WIDEST)?;
        near_at(&self.surfaced, p, nearest + SAME)
    }
}

/// A stretch of curb with a sidewalk.
#[derive(Debug)]
pub(crate) struct Run {
    pub(crate) points: Line,
    /// Whether it goes all the way round.
    pub(crate) ring: bool,
}

#[derive(Debug)]
pub(crate) struct Curbs {
    pub(crate) runs: Vec<Run>,
    /// Every curb.
    pub(crate) near: Near,
    /// The curbs with a sidewalk.
    walked: Near,
    /// The parts of the mapped sidewalks that no curb has taken.
    pub(crate) elsewhere: Vec<Line>,
    /// The landings that a sidewalk was carried on to.
    pub(crate) carried: Vec<Point>,
}

/// A ring's points no more than a step apart.
fn steps(ring: &[Point]) -> Line {
    let mut out = Vec::new();
    for (i, &a) in ring.iter().enumerate() {
        let b = ring[(i + 1) % ring.len()];
        let span = sub(b, a);
        let count = (length(span) / STEP).ceil().max(1.0);
        let mut k = 0.0;
        while k < count {
            out.push(along(a, span, k / count));
            k += 1.0;
        }
    }
    out
}

pub(crate) fn turn(a: Point, b: Point) -> f64 {
    (a[0] * b[1] - a[1] * b[0]).atan2(dot(a, b))
}

/// The tag of what is nearest to a point, within `reach`.
fn near_at(near: &Near, p: Point, reach: f64) -> Option<usize> {
    near.nearest(p, reach).map(|(_, _, (_, _, tag))| *tag)
}

impl Curbs {
    /// `openings` are the bridges and tunnels where they leave the ground. `landings` are the
    /// places on the curb where a mapped sidewalk ends at a crosswalk.
    pub(crate) fn new(
        ways: &Ways,
        road: &[Shape],
        walks: &Walks,
        openings: &[(Line, f64)],
        landings: &[Point],
    ) -> Self {
        let mut near = Near::default();
        for (at, ring) in road.iter().flatten().enumerate() {
            near.add_line(ring, at);
            near.add(ring[ring.len() - 1], ring[0], at);
        }
        let mut cycles = Near::default();
        for path in ways
            .paths
            .iter()
            .filter(|path| path.footing == Footing::Cycle)
        {
            cycles.add_line(&path.line, 0);
        }
        let rings: Vec<Line> = road.iter().flatten().map(|ring| steps(ring)).collect();
        let rings: Vec<Ring<'_>> = rings
            .iter()
            .map(|ring| Ring::new(ring, openings, &walks.near, &near, &cycles))
            .collect();
        let mut marks: Vec<Marks> = rings
            .iter()
            .map(|ring| ring.walk(&walks.near, &near, &cycles))
            .collect();
        let mut curbs = Self::of(ways, &rings, &marks, near, &cycles);
        let cut = curbs.cut_corners(&rings, &mut marks);
        let carried = curbs.carry(&rings, &mut marks, landings);
        if cut || !carried.is_empty() {
            curbs = Self::of(ways, &rings, &marks, curbs.near, &cycles);
        }
        curbs.carried = carried;
        curbs
    }
    /// Takes the corners that a mapped sidewalk cuts across. Whether there were any.
    fn cut_corners(&self, rings: &[Ring<'_>], marks: &mut [Marks]) -> bool {
        let mut more = false;
        for part in &self.elsewhere {
            // Both its ends have to be at the same curb.
            let at = |p: Point| near_at(&self.near, p, COVERED);
            let (first, last) = (at(part[0]), at(part[part.len() - 1]));
            if let (Some(ring), true) = (first, first == last) {
                more |= rings[ring].cut_corner(part, &mut marks[ring]);
            }
        }
        more
    }
    /// Carries sidewalks on to the landings. Those that got one.
    fn carry(&self, rings: &[Ring<'_>], marks: &mut [Marks], landings: &[Point]) -> Vec<Point> {
        let ring = |landing| near_at(&self.near, landing, STEP);
        let carried = landings.iter().copied().filter(|&landing| {
            ring(landing).is_some_and(|ring| rings[ring].carry_to(landing, &mut marks[ring]))
        });
        let mut carried: Vec<Point> = carried.collect();
        // Then the corners that a crosswalk still lands on without a sidewalk. Each crosswalk on
        // such a corner counts, though the first one has it paved.
        let bare: Vec<Point> = landings
            .iter()
            .copied()
            .filter(|&landing| {
                ring(landing).is_some_and(|ring| rings[ring].is_bare(landing, &marks[ring]))
            })
            .collect();
        for &landing in &bare {
            if let Some(ring) = ring(landing) {
                rings[ring].pave_corner(landing, &mut marks[ring]);
            }
        }
        let paved = bare.into_iter().filter(|&landing| {
            ring(landing).is_some_and(|ring| !rings[ring].is_bare(landing, &marks[ring]))
        });
        carried.extend(paved);
        carried
    }
    fn of(ways: &Ways, rings: &[Ring<'_>], marks: &[Marks], near: Near, cycles: &Near) -> Self {
        let each = rings.iter().zip(marks);
        let runs: Vec<Run> = each.flat_map(|(ring, has)| ring.runs(has)).collect();
        let mut walked = Near::default();
        for (at, run) in runs.iter().enumerate() {
            walked.add_line(&thinned(&run.points, 0.001), at);
        }
        let mut curbs = Self {
            runs,
            near,
            walked,
            elsewhere: Vec::new(),
            carried: Vec::new(),
        };
        let lines = ways.sidewalks.iter().map(|walk| &walk.line);
        curbs.elsewhere = lines.flat_map(|line| curbs.away(line, cycles)).collect();
        curbs
    }

    /// The stretches of curb whose sidewalk is made of something else than usual, by what it is.
    pub(crate) fn surfaced(&self, walks: &Walks) -> Vec<(String, Vec<Line>)> {
        let mut out: Vec<Vec<Line>> = vec![Vec::new(); walks.surfaces.len()];
        let along_curbs = self.runs.iter().map(|run| &run.points);
        for points in along_curbs.chain(&self.elsewhere) {
            let made: Vec<_> = points.iter().map(|p| walks.surface(*p)).collect();
            let mut from = 0;
            for part in made.chunk_by(|a, b| a == b) {
                if let Some(surface) = part[0]
                    && part.len() > SHORT_SURFACE
                {
                    out[surface].push(points[from..from + part.len()].to_vec());
                }
                from += part.len();
            }
        }
        let named = walks.surfaces.iter().cloned().zip(out);
        named.filter(|(_, lines)| !lines.is_empty()).collect()
    }

    /// The parts of a mapped sidewalk that no curb has taken, each led to the curb it leaves.
    fn away(&self, line: &Line, cycles: &Near) -> Vec<Line> {
        let mut parts: Vec<Line> = Vec::new();
        let mut part: Line = Vec::new();
        let mut last: Option<Point> = None;
        let mut any_taken = false;
        let close = |parts: &mut Vec<Line>, part: &mut Line, end: Option<Point>, least: f64| {
            if line_length(part) > least {
                part.extend(end);
                parts.push(std::mem::take(part));
            } else {
                part.clear();
            }
        };
        for (i, s) in line.windows(2).enumerate() {
            let span = sub(s[1], s[0]);
            let count = (length(span) / STEP).ceil().max(1.0);
            let mut k = if i == 0 { 0.0 } else { 1.0 };
            while k <= count {
                let p = along(s[0], span, k / count);
                let nearest_curb = self.near.nearest(p, WIDEST);
                let nearest_walked = self.walked.nearest(p, WIDEST);
                let taken = nearest_curb.is_some_and(|(curb, d, (c0, c1, _))| {
                    nearest_walked.is_some_and(|(at, w, (w0, w1, _))| {
                        w < d + 1.0
                            && !separated_by_cycle(curb, *c0, *c1, p, cycles)
                            && !separated_by_cycle(at, *w0, *w1, p, cycles)
                    })
                });
                if taken {
                    any_taken = true;
                    let at = nearest_walked.map(|(at, _, _)| at);
                    let end = at.filter(|&at| {
                        part.last()
                            .is_none_or(|&prev| !cycle_between(at, prev, cycles))
                    });
                    close(&mut parts, &mut part, end, 3.0);
                    last = at;
                } else {
                    if part.is_empty()
                        && let Some(at) = last.take()
                        && !cycle_between(at, p, cycles)
                    {
                        part.push(at);
                    }
                    part.push(p);
                }
                k += 1.0;
            }
        }
        close(
            &mut parts,
            &mut part,
            None,
            if any_taken { 3.0 } else { 0.5 },
        );
        parts
    }

    /// Whether a place is on a sidewalk that lies along its curb.
    pub(crate) fn along_curb(&self, p: Point) -> bool {
        self.walked.nearest(p, SIDEWALK).is_some()
    }

    /// A path carried on to the curb where it ends on a sidewalk that is drawn there, or right beside
    /// one.
    pub(crate) fn joined(&self, line: &Line, mapped: &Near) -> Line {
        let meets = |end: Point, before: Point| {
            let (closest, distance, _) = self.walked.nearest(end, WIDEST)?;
            if distance > SIDEWALK + BESIDE {
                mapped.nearest(end, 0.8)?;
            }
            // Straight on, unless the curb is much nearer some other way.
            let ahead = unit(sub(end, before))?;
            let mut on = 0.0;
            while on < distance * 1.6 + 1.0 {
                let p = along(end, ahead, on);
                if self.walked.nearest(p, 0.5).is_some() {
                    return Some(p);
                }
                on += 0.5;
            }
            Some(closest)
        };
        let n = line.len();
        let mut out: Line = meets(line[0], line[1]).into_iter().collect();
        out.extend(line);
        out.extend(meets(line[n - 1], line[n - 2]));
        out
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Beside {
    Nothing,
    Far,
    Near,
}

/// One curb all the way round, a step at a time.
struct Ring<'a> {
    points: &'a Line,
    heading: Vec<Point>,
    /// The steps along the start of a bridge or tunnel, where there is no land for a sidewalk.
    shut: Marks,
}

/// What lies along a ring: for each step, whether something is so.
type Marks = Vec<bool>;

/// Each block of steps that `marks` holds for, as its first step and how many, around the ring.
fn blocks(marks: &[bool]) -> Vec<(usize, usize)> {
    let n = marks.len();
    let Some(start) = (0..n).find(|i| marks[*i] && !marks[(i + n - 1) % n]) else {
        return if marks[0] { vec![(0, n)] } else { Vec::new() };
    };
    let mut out = Vec::new();
    let mut i = 0;
    while i < n {
        let size = (0..n - i)
            .take_while(|k| marks[(start + i + k) % n])
            .count();
        if size > 0 {
            out.push(((start + i) % n, size));
        }
        i += size.max(1);
    }
    out
}

impl<'a> Ring<'a> {
    fn new(
        points: &'a Line,
        openings: &[(Line, f64)],
        walks: &Near,
        curbs: &Near,
        cycles: &Near,
    ) -> Self {
        let n = points.len();
        let heading = (0..n)
            .map(|i| unit(sub(points[(i + 1) % n], points[i])).unwrap_or([1.0, 0.0]))
            .collect();
        let mut ring = Self {
            points,
            heading,
            shut: vec![false; n],
        };
        ring.shut = (0..n)
            .map(|i| {
                let p = ring.middle(i);
                let at_opening = openings.iter().any(|(line, half)| {
                    line.windows(2)
                        .any(|s| nearest(p, s[0], s[1]).1 < half + 0.6)
                });
                if at_opening {
                    return true;
                }
                let heading = ring.heading[i];
                let land = [heading[1], -heading[0]];
                let cycle_out = cycles
                    .around(p, USUAL)
                    .filter_map(|(a, b, _)| {
                        let (at, distance) = nearest(p, *a, *b);
                        let to = sub(at, p);
                        let out = dot(to, land);
                        let parallel =
                            unit(sub(*b, *a)).is_some_and(|way| dot(way, heading).abs() >= 0.7);
                        if !parallel
                            || !(-CYCLE_INSIDE..=USUAL).contains(&out)
                            || dot(to, heading).abs() > 1.2
                        {
                            return None;
                        }
                        let reach = distance - 1.5;
                        if out > 1.0 && reach > 0.0 && curbs.nearest(at, reach).is_some() {
                            return None;
                        }
                        Some(out)
                    })
                    .min_by(f64::total_cmp);
                let Some(cycle_out) = cycle_out else {
                    return false;
                };
                let walk_inside = cycle_out > 1.0
                    && walks.around(p, cycle_out).any(|(a, b, _)| {
                        let (at, _) = nearest(p, *a, *b);
                        let to = sub(at, p);
                        let out = dot(to, land);
                        let parallel =
                            unit(sub(*b, *a)).is_some_and(|way| dot(way, heading).abs() >= 0.75);
                        parallel
                            && (-COVERED..=cycle_out - 0.8).contains(&out)
                            && dot(to, heading).abs() <= 1.2
                    });
                !walk_inside
            })
            .collect();
        ring
    }
    fn len(&self) -> usize {
        self.points.len()
    }
    fn step(&self, i: usize) -> Point {
        let n = self.len();
        sub(self.points[(i + 1) % n], self.points[i % n])
    }
    fn middle(&self, i: usize) -> Point {
        along(self.points[i], self.step(i), 0.5)
    }
    fn measure(&self, (first, size): (usize, usize)) -> f64 {
        (0..size).map(|k| length(self.step(first + k))).sum()
    }
    fn mark(&self, marks: &mut Marks, (first, size): (usize, usize)) {
        (0..size).for_each(|k| marks[(first + k) % self.len()] = true);
    }
    /// Whether the curb bends at a step, where the mapped line needn't run along with it.
    fn bends(&self, i: usize) -> bool {
        let n = self.len();
        turn(self.heading[(i + n - 3) % n], self.heading[(i + 3) % n]).abs() > 0.3
    }

    /// What lies on the land side of one step.
    fn beside(&self, i: usize, mapped: &Near, curbs: &Near, cycles: &Near) -> Beside {
        let (p, heading) = (self.middle(i), self.heading[i]);
        let (land, bends) = ([heading[1], -heading[0]], self.bends(i));
        let mut best = Beside::Nothing;
        for (a, b, _) in mapped.around(p, WIDEST) {
            let (at, distance) = nearest(p, *a, *b);
            let to = sub(at, p);
            let out = dot(to, land);
            if distance > WIDEST || out < -COVERED || dot(to, heading).abs() > 1.2 {
                continue;
            }
            let parallel = unit(sub(*b, *a)).is_some_and(|way| dot(way, heading).abs() >= 0.75);
            if !(parallel || bends) {
                continue;
            }
            // A sidewalk belongs to the curb nearest to it, not to one across a narrow strip.
            let reach = distance - 1.5;
            if out > 1.0 && reach > 0.0 && curbs.nearest(at, reach).is_some() {
                continue;
            }
            if out > -CYCLE_INSIDE && cycle_between(along(p, land, -CYCLE_INSIDE), at, cycles) {
                continue;
            }
            if parallel && distance <= USUAL {
                return Beside::Near;
            }
            best = Beside::Far;
        }
        best
    }

    /// How far a stretch turns toward the land and toward the road. Turning toward the land is a
    /// block's corner; turning toward the road is a road's end.
    fn turns(&self, (first, size): (usize, usize)) -> (f64, f64) {
        let n = self.len();
        let (mut land, mut road) = (0.0, 0.0);
        for k in 0..=size {
            let angle = turn(
                self.heading[(first + n + k - 1) % n],
                self.heading[(first + k) % n],
            );
            land -= angle.min(0.0);
            road += angle.max(0.0);
        }
        (land, road)
    }

    /// Whether the curb has no sidewalk where a crosswalk lands.
    fn is_bare(&self, landing: Point, has: &Marks) -> bool {
        self.step_at(landing, STEP).is_some_and(|at| !has[at])
    }

    /// Where a crosswalk lands on a block's corner and the curb on both sides of it has a
    /// sidewalk, the whole corner has one. Says whether that was so.
    fn pave_corner(&self, landing: Point, has: &mut Marks) -> bool {
        let n = self.len();
        let Some(at) = self.step_at(landing, STEP) else {
            return false;
        };
        let gaps: Marks = has.iter().map(|h| !h).collect();
        let around = |&(first, size): &(usize, usize)| (at + n - first) % n < size;
        let Some(gap) = blocks(&gaps).into_iter().find(around) else {
            return false;
        };
        let (land, road) = self.turns(gap);
        let open = (0..gap.1).all(|k| !self.shut[(gap.0 + k) % n]);
        let paved = open && gap.1 < n && self.measure(gap) <= CROSSED_CORNER;
        if paved && is_corner(land, road) {
            self.mark(has, gap);
            return true;
        }
        false
    }

    /// Whether a gap in the sidewalk is only a gap in the map.
    fn is_filled(&self, gap: (usize, usize)) -> bool {
        let (n, (first, size)) = (self.len(), gap);
        if size == n {
            return false;
        }
        let (land, road) = self.turns((first, size));
        let long = self.measure(gap);
        let short = long <= SHORT_GAP && road - land < 1.2;
        let corner = long <= CORNER_GAP && is_corner(land, road);
        // Where the street changes width the curb steps aside and goes on the same way.
        let jog = long <= JOG && (land - road).abs() < 0.5;
        short || corner || jog
    }
    fn fill(&self, has: &mut Marks) {
        let gaps: Marks = has.iter().map(|h| !h).collect();
        for gap in blocks(&gaps) {
            let open = (0..gap.1).all(|k| !self.shut[(gap.0 + k) % self.len()]);
            if open && self.is_filled(gap) {
                self.mark(has, gap);
            }
        }
    }

    /// The step nearest to a point, when one is within `reach`.
    fn step_at(&self, p: Point, reach: f64) -> Option<usize> {
        let far = |i: &usize| length(sub(self.middle(*i), p));
        let found = (0..self.len()).min_by(|a, b| far(a).total_cmp(&far(b)))?;
        (far(&found) <= reach).then_some(found)
    }

    /// Where a mapped sidewalk leaves this curb and is back at it a little further on, it only
    /// takes the short way past a bend, so the curb there has it. Says whether that was so.
    fn cut_corner(&self, part: &Line, has: &mut Marks) -> bool {
        let n = self.len();
        let long = line_length(part);
        let back: Line = part.iter().rev().copied().collect();
        for part in [part, &back] {
            let leaves = self.step_at(part[0], STEP);
            let returns = self.step_at(part[part.len() - 1], COVERED);
            let (Some(from), Some(to)) = (leaves, returns) else {
                continue;
            };
            let ways = [
                (from, (to + n - from) % n + 1),
                (to, (from + n - to) % n + 1),
            ];
            for way in ways {
                let open = (0..way.1).all(|k| !self.shut[(way.0 + k) % n]);
                if open && self.measure(way) <= CORNER_GAP.min(long * 1.5 + 4.0) {
                    self.mark(has, way);
                    return true;
                }
            }
        }
        false
    }

    /// Where a sidewalk stops short of a crosswalk at `landing`, carries it on round the curb to
    /// there, from whichever side it is nearer on. Says whether that was so.
    fn carry_to(&self, landing: Point, has: &mut Marks) -> bool {
        let n = self.len();
        let Some(at) = self.step_at(landing, STEP) else {
            return false;
        };
        if has[at] || self.shut[at] {
            return false;
        }
        // Back against the ring, or on along it: the steps to the first one with a sidewalk.
        let gap = |forward: bool| {
            let step = |k: usize| (at + if forward { k } else { n - k }) % n;
            let found = (1..n).find(|k| has[step(*k)])?;
            let open = (1..found).all(|k| !self.shut[step(k)]);
            let first = step(if forward { 0 } else { found - 1 });
            let long = self.measure((first, found));
            (open && long <= TO_CROSSWALK).then_some((long, forward, found))
        };
        let nearer = [gap(true), gap(false)].into_iter().flatten();
        let Some((_, forward, found)) = nearer.min_by(|a, b| a.0.total_cmp(&b.0)) else {
            return false;
        };
        for k in 0..found + PAST {
            // Negative steps are beyond the crosswalk, on its other side.
            let from_landing = k as isize - PAST as isize;
            let way = if forward { from_landing } else { -from_landing };
            let i = (at as isize + way).rem_euclid(n as isize) as usize;
            has[i] |= !self.shut[i];
        }
        true
    }

    /// Which steps have a sidewalk.
    fn walk(&self, mapped: &Near, curbs: &Near, cycles: &Near) -> Marks {
        let n = self.len();
        let state: Vec<Beside> = (0..n)
            .map(|i| match self.shut[i] {
                true => Beside::Nothing,
                false => self.beside(i, mapped, curbs, cycles),
            })
            .collect();
        let mut has: Marks = vec![false; n];
        let some: Marks = state.iter().map(|s| *s != Beside::Nothing).collect();
        for block in blocks(&some) {
            if (0..block.1).any(|k| state[(block.0 + k) % n] == Beside::Near) {
                self.mark(&mut has, block);
            }
        }
        if !has.contains(&true) {
            return has;
        }
        self.fill(&mut has);
        // A stretch that is only near a sidewalk has one when it carries on from one that does.
        let far: Marks = (0..n).map(|i| state[i] == Beside::Far && !has[i]).collect();
        for block in blocks(&far) {
            if has[(block.0 + n - 1) % n] || has[(block.0 + block.1) % n] {
                self.mark(&mut has, block);
            }
        }
        self.fill(&mut has);
        has
    }

    /// The stretches that have a sidewalk.
    fn runs(&self, has: &[bool]) -> Vec<Run> {
        let n = self.len();
        blocks(has)
            .into_iter()
            .filter(|block| self.measure(*block) >= 3.0)
            .map(|(first, size)| Run {
                points: (0..=size).map(|k| self.points[(first + k) % n]).collect(),
                ring: size == n,
            })
            .collect()
    }
}
