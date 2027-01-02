//! Lowered kerbs: where a lane crosses a sidewalk to reach the street, and where people cross.

use crate::{
    Crossing, Kerb, Line, Point, SIDEWALK, Shape, Street, Ways,
    crossing::GUTTER,
    curb::Curbs,
    plane::{
        Cutter, along, boxed, cross, difference, dot, intersection, length, line_length, nearest,
        ring_area, stroke, sub, union, unit,
    },
};

/// How far the slope at each side of a lane's kerb runs along the curb.
const SLOPE: f64 = 0.8;
/// A lane that ends this near to where another crosses the sidewalk comes out there too.
const JOINS: f64 = 1.0;
/// One opening is wider than its own lane by at least this much before it is drawn as a shared one.
const WIDER: f64 = 0.5;
/// Half as wide as a kerb for people is, as wide as the crosswalk it leads to is drawn
/// (`crossingDepth` in `src/street-markings.ts`), and how far it reaches in from the curb.
const RAMP: [f64; 2] = [0.95, 1.1];
/// The slope at each side of it.
const RAMP_SLOPE: f64 = 0.3;
/// Where the strip to feel underfoot starts and ends, in from the curb.
const TACTILE: [f64; 2] = [0.12, 0.37];

/// A kerb is in the middle of the crosswalk that ends this near to where it was mapped,
const ASIDE: f64 = 3.6;
/// unless another ends nearly as close: then it is for both.
const SHARED: f64 = 1.2;

/// All the lowered kerbs.
#[derive(Default)]
pub(crate) struct Lowered {
    pub(crate) kerb: Vec<Shape>,
    pub(crate) slope: Vec<Shape>,
    pub(crate) tactile: Vec<Shape>,
    /// What the sidewalk makes way for. It goes past the sidewalk's edges, since a cut that ends
    /// right on one can leave a hair of it, which closes the ring round a block and fills it.
    pub(crate) cut: Vec<Shape>,
    /// The lines down the sides, along the outside of the slopes.
    pub(crate) seams: Vec<Line>,
    /// Where the slopes meet the curb.
    pub(crate) sides: Vec<Point>,
    /// Where a lane's kerb goes, paved or not.
    across: Vec<Shape>,
}

/// The three corners of a slope, whichever way round they came.
fn slope(back: Point, curb: Point, foot: Point) -> Shape {
    let mut ring = vec![back, curb, foot];
    if ring_area(&ring) < 0.0 {
        ring.reverse();
    }
    vec![ring]
}

fn to_curb(curbs: &Curbs, p: Point) -> f64 {
    let found = curbs.near.nearest(p, SIDEWALK * 2.0);
    found.map_or(f64::MAX, |(_, distance, _)| distance)
}

/// A line over a sidewalk with its end at the curb first, when it does go from the curb straight
/// through to the far side, not along the sidewalk or into it. Behind a lawn there is no curb, and
/// either end may come first.
fn through(part: &Line, curbs: &Curbs) -> Option<(Point, Point)> {
    let (first, last) = (*part.first()?, *part.last()?);
    let (from_first, from_last) = (to_curb(curbs, first), to_curb(curbs, last));
    let long = line_length(part);
    let at_curb = from_first.min(from_last) <= 0.3 && from_first.max(from_last) >= SIDEWALK * 0.8;
    let behind_lawn = from_first.min(from_last) > SIDEWALK && long >= SIDEWALK * 0.8;
    // A lane that crosses at a slant has further to go over the same sidewalk, so it may be
    // longer when its far end is nearly that far from the curb.
    let slanted = long <= (from_first.max(from_last) * 1.45).min(SIDEWALK * 3.0);
    let short = long <= SIDEWALK * 2.2;
    ((at_curb && (short || slanted)) || (behind_lawn && short)).then_some(
        if from_first < from_last {
            (first, last)
        } else {
            (last, first)
        },
    )
}

/// The lane's own ground from the curb to `back`, its end cut along the curb. Two sidewalks that
/// meet over a slanted lane can leave a notch of road there, which its kerb covers too.
fn footprint(width: f64, (curb, back): (Point, Point), curbs: &Curbs) -> Option<Shape> {
    let inward = unit(sub(back, curb))?;
    // A short crossing is all sidewalk, and on a rounded corner its end would poke into the road.
    if length(sub(back, curb)) < SIDEWALK * 1.7 {
        return None;
    }
    let (_, _, (p, q, _)) = curbs.near.nearest(curb, 1.0)?;
    let tangent = unit(sub(*q, *p))?;
    let slant = dot(tangent, [-inward[1], inward[0]]);
    // Along the curb, to half the lane's width out from its middle.
    let side = (slant.abs() > 0.5).then(|| width / 2.0 / slant)?;
    let mut ring = vec![
        along(curb, tangent, -side),
        along(curb, tangent, side),
        along(back, tangent, side),
        along(back, tangent, -side),
    ];
    if ring_area(&ring) < 0.0 {
        ring.reverse();
    }
    Some(vec![ring])
}

/// Every quarter metre of the first few metres of each lane that ends beside `curb` to `back`,
/// counted from that end, with the way the lane runs there and how wide it is.
fn ending_beside((curb, back): (Point, Point), lanes: &[Street]) -> Vec<(Point, Point, f64)> {
    let mut out = Vec::new();
    for lane in lanes {
        for end in [false, true] {
            let mut from_end: Line = lane.line.clone();
            if end {
                from_end.reverse();
            }
            let tip = from_end.first();
            if tip.is_some_and(|&tip| nearest(tip, curb, back).1 <= JOINS) {
                walk_in(&from_end, lane.width, &mut out);
            }
        }
    }
    out
}

/// Adds every quarter metre of the first three sidewalk widths of `line` to `out`.
fn walk_in(line: &Line, width: f64, out: &mut Vec<(Point, Point, f64)>) {
    let mut left = SIDEWALK * 3.0;
    for s in line.windows(2) {
        let span = sub(s[1], s[0]);
        let Some(toward) = unit(span) else {
            continue;
        };
        let mut gone = 0.0;
        while gone <= length(span).min(left) {
            out.push((along(s[0], toward, gone), toward, width));
            gone += 0.25;
        }
        left -= length(span);
        if left <= 0.0 {
            break;
        }
    }
}

/// The stretch of curb taken by the lanes that end beside a lane crossing the sidewalk from
/// `curb` to `back`, with that lane's own: along the curb from `curb`. Nothing where they need no
/// more than it does.
fn shared(
    width: f64,
    (curb, back): (Point, Point),
    way: Point,
    lanes: &[Street],
) -> Option<[f64; 2]> {
    let land = [way[1], -way[0]];
    let deep = dot(sub(back, curb), land);
    // How far along the curb a lane of `width` that runs `toward` reaches from its middle.
    let half = |width: f64, toward: Point| width / 2.0 / cross(way, toward).abs().max(0.6);
    let own = half(width, unit(sub(back, curb))?);
    let mut stretch = [-own, own];
    for (at, toward, width) in ending_beside((curb, back), lanes) {
        let from = sub(at, curb);
        // Only what of it lies over the sidewalk, or just behind.
        if (0.0..=deep + 0.3).contains(&dot(from, land)) {
            let reach = half(width, toward);
            stretch[0] = stretch[0].min(dot(from, way) - reach);
            stretch[1] = stretch[1].max(dot(from, way) + reach);
        }
    }
    (stretch[0] < -own - WIDER || stretch[1] > own + WIDER).then_some(stretch)
}

/// Lowers one kerb for several lanes that come out together, along `stretch` of the curb.
fn lower_shared(out: &mut Lowered, (curb, back): (Point, Point), way: Point, stretch: [f64; 2]) {
    let land = [way[1], -way[0]];
    let deep = dot(sub(back, curb), land);
    out.kerb.push(boxed(curb, way, stretch, [-0.1, deep]));
    for (side, away) in stretch.into_iter().zip([-SLOPE, SLOPE]) {
        let at = along(curb, way, side);
        let far = along(at, land, deep);
        let foot = along(at, way, away);
        out.slope.push(slope(far, at, foot));
        out.seams.push(vec![foot, far]);
        out.sides.push(foot);
    }
}

/// Lowers the kerb where a lane crosses the sidewalk from `curb` to `back`.
fn lower_for_lane(out: &mut Lowered, width: f64, ends: (Point, Point), at: (&Cutter, &Curbs)) {
    let ((curb, back), (paved, curbs)) = (ends, at);
    let Some(inward) = unit(sub(back, curb)) else {
        return;
    };
    let across = [-inward[1], inward[0]];
    let half = width / 2.0;
    // Straight on both ways, so the kerb's sides carry on the lane's own at any angle.
    let middle = vec![along(curb, inward, -half), along(back, inward, half)];
    out.kerb.extend(stroke(&middle, width));
    out.across.extend(footprint(width, (curb, back), curbs));
    for side in [-1.0, 1.0] {
        let line: Line = middle
            .iter()
            .map(|p| along(*p, across, half * side))
            .collect();
        for seam in paved.clip(&line, true) {
            if line_length(&seam) < SIDEWALK * 0.6 {
                continue;
            }
            let ends = (seam[0], seam[seam.len() - 1]);
            let (curb, back) = if to_curb(curbs, ends.0) < to_curb(curbs, ends.1) {
                ends
            } else {
                (ends.1, ends.0)
            };
            if let Some((_, _, (p, q, _))) = curbs.near.nearest(curb, 1.0)
                && let Some(tangent) = unit(sub(*q, *p))
            {
                let away = SLOPE * (dot(tangent, across) * side).signum();
                let foot = along(curb, tangent, away);
                out.slope.push(slope(back, curb, foot));
                out.sides.push(foot);
                out.seams.push(vec![foot, back]);
            } else {
                out.seams.push(seam);
            }
        }
    }
}

/// Where the crosswalks meet the curb.
fn landings(crosswalks: &[Crossing], curbs: &Curbs) -> Vec<Point> {
    let ends = crosswalks.iter().flat_map(|crosswalk| {
        let line = &crosswalk.line;
        [(line[0], line[1]), (line[1], line[0])]
    });
    ends.filter_map(|(end, other)| {
        let way = unit(sub(end, other))?;
        let (curb, _, _) = curbs.near.nearest(along(end, way, GUTTER), 1.5)?;
        Some(curb)
    })
    .collect()
}

/// The end of the crosswalk that a kerb at `p` is for.
fn facing(p: Point, landings: &[Point]) -> Option<Point> {
    let mut near: Vec<(f64, Point)> = landings
        .iter()
        .map(|end| (length(sub(*end, p)), *end))
        .filter(|(far, _)| *far < ASIDE + SHARED)
        .collect();
    near.sort_by(|a, b| a.0.total_cmp(&b.0));
    let (far, end) = *near.first()?;
    let shared = near.get(1).is_some_and(|(other, _)| other - far < SHARED);
    (far < ASIDE && !shared).then_some(end)
}

/// Lowers the kerb for people, at the curb nearest to where it was mapped or where the crosswalk
/// there ends.
fn lower_for_people(out: &mut Lowered, kerb: Kerb, lanes: &Cutter, at: (&Curbs, &[Point])) {
    let (curbs, landings) = at;
    let reach = SIDEWALK + 1.8;
    let Some((curb, _, _)) = curbs.near.nearest(kerb.at, reach) else {
        return;
    };
    let curb = facing(curb, landings).unwrap_or(curb);
    let Some((_, _, (p, q, _))) = curbs.near.nearest(curb, 0.5) else {
        return;
    };
    let Some(way) = unit(sub(*q, *p)) else {
        return;
    };
    let [half, deep] = RAMP;
    let land = [way[1], -way[0]];
    let taken = out
        .sides
        .iter()
        .any(|side| nearest(*side, curb, curb).1 < 1.1);
    if taken || lanes.holds(along(curb, land, 0.5)) {
        return;
    }
    out.kerb.push(boxed(curb, way, [-half, half], [-0.1, deep]));
    if kerb.tactile {
        out.tactile.push(boxed(curb, way, [-half, half], TACTILE));
    }
    for side in [-half, half] {
        let foot = along(curb, way, side + RAMP_SLOPE * side.signum());
        let (at, back) = (
            along(curb, way, side),
            along(along(curb, way, side), land, deep),
        );
        out.slope.push(slope(back, at, foot));
        out.seams.push(vec![foot, back]);
        out.sides.push(foot);
    }
}

pub(crate) fn lowered(
    ways: &Ways,
    ramps: &[Kerb],
    paved: &Vec<Shape>,
    curbs: &Curbs,
    crosswalks: &[Crossing],
    passages: &Vec<Shape>,
) -> Lowered {
    let ground = Cutter::new(paved);
    let walls: Vec<Shape> = ways
        .buildings
        .iter()
        .map(|ring| vec![ring.clone()])
        .collect();
    // A lane does go on where a passage takes it through a building.
    let walls = Cutter::new(&difference(&walls, passages));
    let mut out = Lowered::default();
    for Street { line, width } in &ways.lanes {
        for part in ground.clip(line, true) {
            let Some((curb, back)) = through(&part, curbs) else {
                continue;
            };
            // A lane that is under a building right behind the sidewalk has no opening to the
            // street that anyone could see.
            let inside = unit(sub(back, curb)).map(|way| along(back, way, 1.0));
            if inside.is_some_and(|p| walls.holds(p)) {
                continue;
            }
            let together = curbs.near.nearest(curb, 1.0).and_then(|(_, _, (p, q, _))| {
                let way = unit(sub(*q, *p))?;
                let stretch = shared(*width, (curb, back), way, &ways.lanes)?;
                Some((way, stretch))
            });
            match together {
                Some((way, stretch)) => lower_shared(&mut out, (curb, back), way, stretch),
                None => lower_for_lane(&mut out, *width, (curb, back), (&ground, curbs)),
            }
        }
    }
    let lanes = Cutter::new(&union(&out.kerb));
    let landings = landings(crosswalks, curbs);
    for kerb in ways.kerbs.iter().chain(ramps) {
        lower_for_people(&mut out, *kerb, &lanes, (curbs, &landings));
    }
    out.cut = out.kerb.iter().chain(&out.slope).cloned().collect();
    let mut under = paved.clone();
    under.extend(std::mem::take(&mut out.across));
    out.kerb = intersection(&union(&out.kerb), &union(&under));
    out.slope = difference(&intersection(&union(&out.slope), paved), &out.kerb);
    out.tactile = intersection(&union(&out.tactile), &out.kerb);
    let seams = std::mem::take(&mut out.seams);
    let inside = seams.iter().flat_map(|seam| ground.clip(seam, true));
    out.seams = inside.collect();
    out
}
