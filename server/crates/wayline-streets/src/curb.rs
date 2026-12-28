//! The curb: the roadbed's edge, walked with the road on the left and land on the right. Whether
//! a stretch has a sidewalk is decided along it, one step after another.

use crate::{
    SIDEWALK,
    plane::{Line, Near, Point, Shape, along, dot, length, line_length, nearest, sub, unit},
};

/// The curb is looked at every so many metres.
const STEP: f64 = 1.0;
/// A sidewalk mapped this close to the curb is at the curb: there is no lawn between.
const USUAL: f64 = 6.5;
/// It stays there where the curb swings out for a while, up to this far.
const WIDEST: f64 = 12.5;
/// The drawn road may cover a mapped sidewalk by this much.
const COVERED: f64 = 3.0;
/// A gap this short in a sidewalk is a gap in the map.
const SHORT_GAP: f64 = 9.0;
/// A block's corner has a sidewalk when the curb on both sides does and this little is between.
const CORNER_GAP: f64 = 26.0;
/// The longest step aside in a curb.
const JOG: f64 = 12.0;
/// How long a slab is.
const SLAB: f64 = 3.0;

/// A stretch of curb with a sidewalk.
#[derive(Debug)]
pub(crate) struct Run {
    pub(crate) points: Line,
    /// Whether it goes all the way round.
    ring: bool,
}

#[derive(Debug)]
pub(crate) struct Curbs {
    pub(crate) runs: Vec<Run>,
    /// Every curb.
    pub(crate) near: Near,
    /// The curbs with a sidewalk.
    walked: Near,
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

fn turn(a: Point, b: Point) -> f64 {
    (a[0] * b[1] - a[1] * b[0]).atan2(dot(a, b))
}

impl Curbs {
    pub(crate) fn new(road: &[Shape], mapped: &Near) -> Self {
        let rings: Vec<Line> = road.iter().flatten().map(|ring| steps(ring)).collect();
        let mut near = Near::default();
        for (at, ring) in rings.iter().enumerate() {
            near.add_line(ring, at);
            near.add(ring[ring.len() - 1], ring[0], at);
        }
        let mut runs = Vec::new();
        for ring in &rings {
            runs.extend(walk(ring, mapped, &near));
        }
        let mut walked = Near::default();
        for (at, run) in runs.iter().enumerate() {
            walked.add_line(&run.points, at);
        }
        Self { runs, near, walked }
    }

    /// The parts of a mapped sidewalk that no curb has taken, each led to the curb it leaves.
    pub(crate) fn away(&self, line: &Line) -> Vec<Line> {
        let mut parts: Vec<Line> = Vec::new();
        let mut part: Line = Vec::new();
        let mut last: Option<Point> = None;
        let mut close = |part: &mut Line, end: Option<Point>| {
            if line_length(part) > 3.0 {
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
                let taken = self.near.nearest(p, WIDEST).is_some_and(|(_, d, _)| {
                    self.walked
                        .nearest(p, WIDEST)
                        .is_some_and(|(_, w, _)| w < d + 1.0)
                });
                if taken {
                    let at = self.walked.nearest(p, WIDEST).map(|(at, _, _)| at);
                    close(&mut part, at);
                    last = at;
                } else {
                    if part.is_empty() {
                        part.extend(last.take());
                    }
                    part.push(p);
                }
                k += 1.0;
            }
        }
        close(&mut part, None);
        parts
    }

    /// A footpath carried on to the curb where it ends on a sidewalk that is drawn there.
    pub(crate) fn joined(&self, line: &Line, mapped: &Near) -> Line {
        let meets = |end: Point, before: Point| {
            mapped.nearest(end, 0.8)?;
            let (closest, distance, _) = self.walked.nearest(end, WIDEST)?;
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

    /// The lines between slabs, square to the curb. Slabs are even between fixed places: the ends
    /// of a run, the bends, and the sides of lowered kerbs.
    pub(crate) fn joints(&self, sides: &[Point]) -> Vec<Line> {
        let mut out = Vec::new();
        for run in &self.runs {
            let points = &run.points;
            let mut at = vec![0.0];
            for s in points.windows(2) {
                at.push(at[at.len() - 1] + length(sub(s[1], s[0])));
            }
            let total = at[at.len() - 1];
            let mut fixed = vec![0.0, total];
            for side in sides {
                let found = points
                    .windows(2)
                    .enumerate()
                    .map(|(i, s)| (i, nearest(*side, s[0], s[1])))
                    .min_by(|a, b| a.1.1.total_cmp(&b.1.1));
                if let Some((i, (on, distance))) = found
                    && distance < 0.4
                {
                    fixed.push(at[i] + length(sub(on, points[i])));
                }
            }
            // Where a rounded corner starts and ends.
            let bends = |i: usize| {
                let (Some(a), Some(b)) = (
                    unit(sub(points[i], points[i - 1])),
                    unit(sub(points[i + 1], points[i])),
                ) else {
                    return false;
                };
                turn(a, b).abs() > 0.05
            };
            for (i, place) in at.iter().enumerate().take(points.len().max(2) - 2).skip(2) {
                if bends(i) != bends(i - 1) && (bends(i) || !bends(i + 1)) {
                    fixed.push(*place);
                }
            }
            fixed.sort_by(f64::total_cmp);
            fixed.dedup_by(|a, b| *a - *b < 1.0);
            let mut places: Vec<f64> = Vec::new();
            for pair in fixed.windows(2) {
                let count = ((pair[1] - pair[0]) / SLAB).round().max(1.0);
                let mut k = 0.0;
                while k < count {
                    places.push(pair[0] + (pair[1] - pair[0]) * k / count);
                    k += 1.0;
                }
            }
            let point = |s: f64| {
                let s = s.clamp(0.0, total);
                let i = at.partition_point(|d| *d <= s).clamp(1, points.len() - 1);
                let size = at[i] - at[i - 1];
                let t = if size > 0.0 {
                    (s - at[i - 1]) / size
                } else {
                    0.0
                };
                along(points[i - 1], sub(points[i], points[i - 1]), t)
            };
            for s in places {
                if s < 0.5 && !run.ring {
                    continue;
                }
                let Some(heading) = unit(sub(point(s + 0.6), point(s - 0.6))) else {
                    continue;
                };
                let (p, out_of_road) = (point(s), [heading[1], -heading[0]]);
                out.push(vec![p, along(p, out_of_road, SIDEWALK)]);
            }
        }
        out
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Beside {
    Nothing,
    Far,
    Near,
}

/// What lies on the land side of one step of curb.
/// `bending` says that the curb turns here, where the mapped line needn't run along with it.
fn beside(p: Point, heading: Point, bending: bool, mapped: &Near, curbs: &Near) -> Beside {
    let land = [heading[1], -heading[0]];
    let mut best = Beside::Nothing;
    for (a, b, _) in mapped.around(p, WIDEST) {
        let (at, distance) = nearest(p, *a, *b);
        let to = sub(at, p);
        let out = dot(to, land);
        if distance > WIDEST || out < -COVERED || dot(to, heading).abs() > 1.2 {
            continue;
        }
        let Some(way) = unit(sub(*b, *a)) else {
            continue;
        };
        let parallel = dot(way, heading).abs() >= 0.75;
        if !parallel && !bending {
            continue;
        }
        // A sidewalk belongs to the curb nearest to it, not to one across a narrow strip.
        if out > 1.0
            && curbs
                .nearest(at, WIDEST)
                .is_some_and(|(_, d, _)| d < distance - 1.5)
        {
            continue;
        }
        if parallel && distance <= USUAL {
            return Beside::Near;
        }
        best = Beside::Far;
    }
    best
}

/// The stretches of one ring that have a sidewalk.
fn walk(ring: &Line, mapped: &Near, curbs: &Near) -> Vec<Run> {
    let n = ring.len();
    if n < 3 {
        return Vec::new();
    }
    let step = |i: usize| sub(ring[(i + 1) % n], ring[i % n]);
    let heading: Vec<Point> = (0..n)
        .map(|i| unit(step(i)).unwrap_or([1.0, 0.0]))
        .collect();
    let state: Vec<Beside> = (0..n)
        .map(|i| {
            beside(
                along(ring[i], step(i), 0.5),
                heading[i],
                turn(heading[(i + n - 3) % n], heading[(i + 3) % n]).abs() > 0.3,
                mapped,
                curbs,
            )
        })
        .collect();
    let mut has: Vec<bool> = vec![false; n];
    let blocks = |of: &dyn Fn(usize) -> bool| -> Vec<(usize, usize)> {
        // Each block of steps as its first step and how many, around the ring.
        let Some(start) = (0..n).find(|i| of(*i) && !of((i + n - 1) % n)) else {
            return if of(0) { vec![(0, n)] } else { Vec::new() };
        };
        let mut out = Vec::new();
        let mut i = 0;
        while i < n {
            let mut size = 0;
            while i + size < n && of((start + i + size) % n) {
                size += 1;
            }
            if size > 0 {
                out.push(((start + i) % n, size));
            }
            i += size.max(1);
        }
        out
    };
    for (first, size) in blocks(&|i| state[i] != Beside::Nothing) {
        if (0..size).any(|k| state[(first + k) % n] == Beside::Near) {
            (0..size).for_each(|k| has[(first + k) % n] = true);
        }
    }
    if !has.iter().any(|h| *h) {
        return Vec::new();
    }
    let measure =
        |first: usize, size: usize| -> f64 { (0..size).map(|k| length(step(first + k))).sum() };
    let fill = |has: &mut Vec<bool>| {
        let gaps = blocks(&|i| !has[i]);
        for (first, size) in gaps {
            if size == n {
                continue;
            }
            let long = measure(first, size);
            // Turning toward the land is a block's corner; turning toward the road is a road's end.
            let (mut toward_land, mut toward_road) = (0.0, 0.0);
            for k in 0..=size {
                let angle = turn(heading[(first + n + k - 1) % n], heading[(first + k) % n]);
                if angle < 0.0 {
                    toward_land -= angle;
                } else {
                    toward_road += angle;
                }
            }
            let corner = toward_land - toward_road > 0.6 && toward_road < 1.2;
            // Where the street changes width the curb steps aside and goes on the same way.
            let jog = (toward_land - toward_road).abs() < 0.5 && long <= JOG;
            if (long <= SHORT_GAP && toward_road - toward_land < 1.2)
                || jog
                || (corner && long <= CORNER_GAP)
            {
                (0..size).for_each(|k| has[(first + k) % n] = true);
            }
        }
    };
    fill(&mut has);
    // A stretch that is only near a sidewalk has one when it carries on from a stretch that does.
    for (first, size) in blocks(&|i| state[i] == Beside::Far && !has[i]) {
        if has[(first + n - 1) % n] || has[(first + size) % n] {
            (0..size).for_each(|k| has[(first + k) % n] = true);
        }
    }
    fill(&mut has);
    blocks(&|i| has[i])
        .into_iter()
        .filter(|(first, size)| measure(*first, *size) >= 3.0)
        .map(|(first, size)| Run {
            points: (0..=size).map(|k| ring[(first + k) % n]).collect(),
            ring: size == n,
        })
        .collect()
}
