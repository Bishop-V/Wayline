//! Railway tracks: a gravel bed with two rails a track, the slopes of an embankment or cutting,
//! and dashes for a tunnel. Only where the street markings give the tracks' tags.

use crate::{
    Line, Shape, Track, Ways,
    deck::Span,
    plane::{
        Cutter, along, area, difference, grow, intersection, length, line_length, nearest, stroke,
        sub, union, unit,
    },
    walkway::Walkway,
};

/// How much wider than its gauge a track's bed is, on the line and in a yard, in metres.
const BED: [f64; 2] = [2.0, 1.2];
/// Beds side by side with a gap under twice this are one.
const BESIDE: f64 = 1.0;
/// How far a slope reaches from the bed, up an embankment and, deeper, down a cutting.
const SLOPE: [f64; 2] = [2.4, 3.6];
/// Tracks on the same embankment or in the same cutting with a gap under twice this share its
/// gravel, with no slope between them.
const BETWEEN: f64 = 2.5;
/// How far the side of a slope that is turned from the light is shifted out, or in.
const SHADE: f64 = 1.5;
/// A track this near an embankment's line stands on it.
const BANKED: f64 = 8.0;

/// What to draw of the tracks.
#[derive(Debug, Clone, Default)]
pub struct Rails {
    /// Beds on the ground, and those of sidings, which are paler.
    pub bed: [Vec<Shape>; 2],
    /// The slopes beside the beds, and the sides of them that are turned from the light.
    pub bank: [Vec<Shape>; 2],
    /// Beds on bridges, which paths pass under, and the sides of the outlines mapped for them.
    pub bridge: Vec<Shape>,
    pub bridge_edge: Vec<Line>,
    /// Each track's middle and gauge in metres, on the ground and on bridges.
    pub track: [Vec<(Line, f64)>; 2],
    /// Tracks in tunnels.
    pub tunnel: Vec<Line>,
    /// Where no track has its tags: the basemap's tracks where they cross a road.
    pub plain: Vec<Line>,
}

fn banked(track: &Track, banks: &[Line]) -> bool {
    let near = |p: [f64; 2]| {
        banks.iter().any(|bank| {
            bank.windows(2).any(|s| {
                let (at, _) = nearest(p, s[0], s[1]);
                (p[0] - at[0]).hypot(p[1] - at[1]) < BANKED
            })
        })
    };
    track.line.windows(2).any(|s| {
        near([
            f64::midpoint(s[0][0], s[1][0]),
            f64::midpoint(s[0][1], s[1][1]),
        ])
    })
}

/// How far `p` is from the nearest of `lines`.
fn away(p: [f64; 2], lines: &[&Line]) -> f64 {
    lines
        .iter()
        .flat_map(|line| line.windows(2))
        .map(|s| nearest(p, s[0], s[1]).1)
        .fold(f64::INFINITY, f64::min)
}

/// What is left of a line after its first `distance` metres.
fn after(line: &[[f64; 2]], distance: f64) -> Line {
    let mut gone = 0.0;
    for (at, s) in line.windows(2).enumerate() {
        let span = sub(s[1], s[0]);
        let size = length(span);
        if gone + size > distance {
            let first = along(s[0], span, (distance - gone).max(0.0) / size);
            return std::iter::once(first)
                .chain(line[at + 1..].iter().copied())
                .collect();
        }
        gone += size;
    }
    Line::new()
}

/// A line from where it is first `reach` or farther from all of `others`, and a little back from
/// there, which covers the round end of a filled gap.
fn from_apart(line: &[[f64; 2]], others: &[&Line], reach: f64) -> Line {
    let mut gone = 0.0;
    while gone < line_length(line) {
        let rest = after(line, gone);
        if rest.first().is_some_and(|&p| away(p, others) >= reach) {
            return after(line, gone - 2.0 * BESIDE);
        }
        gone += 1.0;
    }
    Line::new()
}

/// A cutting's line without the ends where it runs into tracks on the ground and is still beside
/// them. Its slope on their side stops there, so the other one does too, and they end together.
fn ended(line: &Line, level: &[&Line], reach: f64) -> Line {
    let mut line = line.clone();
    for _ in 0..2 {
        if line.first().is_some_and(|&end| away(end, level) < 0.5) {
            line = from_apart(&line, level, reach);
        }
        line.reverse();
    }
    line
}

/// The shapes moved by `by`.
fn moved(shapes: &[Shape], by: [f64; 2]) -> Vec<Shape> {
    let ring = |ring: &Line| ring.iter().map(|p| [p[0] + by[0], p[1] + by[1]]).collect();
    shapes
        .iter()
        .map(|shape| shape.iter().map(ring).collect())
        .collect()
}

fn total(shapes: &[Shape]) -> f64 {
    shapes.iter().map(area).sum()
}

/// A bridge's outline along which this much track runs is a railway bridge's, not one that only
/// crosses it.
const ALONG: f64 = 10.0;

/// Makes the mapped outlines of railway bridges their decks, and takes away the paths under them.
/// A path that stays beside the tracks is carried on the deck, so it stays.
pub(crate) fn claim(
    rails: &mut Rails,
    span: &mut Vec<Span>,
    walkway: &mut Vec<Walkway>,
    ways: &Ways,
) {
    if rails.track[1].is_empty() {
        return;
    }
    let streets = union(
        &ways
            .decks
            .iter()
            .flat_map(|deck| stroke(&deck.street.line, deck.street.width))
            .collect(),
    );
    let mut deck = rails.bridge.clone();
    span.retain(|span| {
        let inside = Cutter::new(&span.shape);
        let along: f64 = rails.track[1]
            .iter()
            .flat_map(|(line, _)| inside.clip(line, true))
            .map(|part| line_length(&part))
            .sum();
        // A bridge with a street as well stays a street bridge.
        let rail = along > ALONG && total(&intersection(&span.shape, &streets)) < 1.0;
        if rail {
            deck.extend(span.shape.iter().cloned());
            rails
                .bridge_edge
                .extend(span.edge.iter().map(|edge| edge.line.clone()));
        }
        !rail
    });
    rails.bridge = union(&deck);
    let under = Cutter::new(&rails.bridge);
    let tracks = rails.track[1]
        .iter()
        .flat_map(|(line, _)| stroke(line, 0.2))
        .collect();
    let tracks = Cutter::new(&union(&tracks));
    *walkway = walkway
        .drain(..)
        .flat_map(|path| {
            let crosses = under
                .clip(&path.line, true)
                .iter()
                .any(|part| !tracks.clip(part, true).is_empty());
            let left = if crosses {
                under.clip(&path.line, false)
            } else {
                vec![path.line.clone()]
            };
            left.into_iter().map(move |line| Walkway {
                line,
                ..path.clone()
            })
        })
        .collect();
}

/// Where the tracks' tags aren't prepared, the basemap's own lines over whatever would cover them.
pub(crate) fn plain(ways: &Ways, covering: [&[Shape]; 3]) -> Vec<Line> {
    if !ways.tracks.is_empty() || ways.rail_lines.is_empty() {
        return Vec::new();
    }
    let covered = covering.iter().flat_map(|shapes| shapes.iter().cloned());
    let covered = Cutter::new(&union(&covered.collect()));
    ways.rail_lines
        .iter()
        .flat_map(|line| covered.clip(line, true))
        .collect()
}

/// Works out the tracks.
pub(crate) fn rails(ways: &Ways) -> Rails {
    let mut out = Rails::default();
    let mut beds: [Vec<Shape>; 2] = Default::default();
    // The lines on an embankment and those in a cutting, each with the width of its bed.
    let mut raised: Vec<(&Line, f64)> = Vec::new();
    let mut sunk: Vec<(&Line, f64)> = Vec::new();
    let mut level: Vec<&Line> = Vec::new();
    for track in &ways.tracks {
        // A line with no length has no direction to draw along.
        let ends = track.line.first().zip(track.line.last());
        if ends.is_none_or(|(a, b)| track.line.len() < 3 && unit(sub(*b, *a)).is_none()) {
            continue;
        }
        if track.stands == "tunnel" {
            out.tunnel.push(track.line.clone());
            continue;
        }
        let width = track.gauge + BED[usize::from(track.service)];
        let bed = stroke(&track.line, width);
        let on_bridge = track.stands == "bridge";
        out.track[usize::from(on_bridge)].push((track.line.clone(), track.gauge));
        if on_bridge {
            out.bridge.extend(bed);
            continue;
        }
        let banked =
            track.stands == "embankment" || track.stands == "ground" && banked(track, &ways.banks);
        if banked {
            raised.push((&track.line, width));
        } else if track.stands == "cutting" {
            sunk.push((&track.line, width));
        } else {
            level.push(&track.line);
        }
        beds[usize::from(track.service)].extend(bed);
    }
    // A bed's width and a gap that would be filled apart, there is a slope between two tracks.
    let cut: Vec<(Line, f64)> = sunk
        .iter()
        .map(|&(line, width)| (ended(line, &level, width + 2.0 * BESIDE), width))
        .filter(|(line, _)| line.len() >= 2)
        .collect();
    let sunk: Vec<(&Line, f64)> = cut.iter().map(|(line, width)| (line, *width)).collect();
    let joined = |shapes: &Vec<Shape>| grow(&grow(&union(shapes), BESIDE), -BESIDE);
    let widened = |lines: &[(&Line, f64)], by: f64| -> Vec<Shape> {
        let strokes = lines
            .iter()
            .flat_map(|&(line, width)| stroke(line, width + by));
        union(&strokes.collect())
    };
    // The light is from the north-west: a raised bed shades its south-east side, and a sunk
    // one has the shade of its north-western wall on it.
    let slopes: Vec<_> = [
        (&raised, SLOPE[0], [SHADE, -SHADE]),
        (&sunk, SLOPE[1], [-SHADE, SHADE]),
    ]
    .into_iter()
    .filter(|(lines, ..)| !lines.is_empty())
    .map(|(lines, reach, away)| {
        let own = widened(lines, 0.0);
        let here = grow(&grow(&own, BETWEEN), -BETWEEN);
        (lines, reach, away, difference(&here, &own), here)
    })
    .collect();
    let [mut main, yard] = beds;
    for (.., between, _) in &slopes {
        main.extend(between.iter().cloned());
    }
    let main = joined(&main);
    let yard = difference(&joined(&yard), &main);
    out.bridge = joined(&out.bridge);
    let all = union(&main.iter().chain(&yard).cloned().collect());
    let mut bank = Vec::new();
    let mut shade = Vec::new();
    for (lines, reach, away, _, here) in slopes {
        // Widened line by line, so a slope ends square where its track does.
        let slope = difference(&difference(&widened(lines, 2.0 * reach), &here), &all);
        shade.extend(intersection(
            &slope,
            &moved(&grow(&here, reach / 2.0), away),
        ));
        bank.extend(slope);
    }
    // No slope runs across a bridge's deck: it starts where the bridge ends.
    out.bank = [union(&bank), union(&shade)].map(|shapes| difference(&shapes, &out.bridge));
    out.bed = [main, yard];
    out
}
