//! Bike paths: which of them are lanes of a street, the lines down their middles, and the curbs
//! that keep those beside a street apart from its traffic.

use std::cell::LazyCell;

use crate::plane::{Cutter, Near, along, dot, length, line_length, stroke, sub, union, unit};
use crate::walkway::Walkway;
use crate::{
    Footing, Line, Named, PATCH, Path, Point, SURFACE, Shape, Street, Styled, Ways, cut_by,
    middles, run_on, running_along,
};

/// Half of the width a bike path is drawn at, and the curb beside it, in metres.
const CURB_OUT: f64 = 1.3;
/// How far past a street's drawn edge a path still runs beside it.
const BESIDE: f64 = 3.0;
/// Nearer a street's middle than this, a path is on the street's own line and has no side of it.
const ON_MIDDLE: f64 = 1.6;
/// How finely a path is walked, in metres.
const STEP: f64 = 2.0;
/// A shorter piece of curb is left out.
const SHORTEST: f64 = 3.0;
/// How much room a crosswalk and a driveway take out of a curb, on top of their own width.
const OPENING: f64 = 3.0;

/// How long a stretch of a bike path has to be to be drawn unlike the rest of it.
const STRETCH: f64 = 12.0;

/// Whether the words of a bike path hold this one.
fn says(words: Option<&str>, word: &str) -> bool {
    words.is_some_and(|words| words.split(' ').any(|said| said == word))
}

/// Whether the words of a bike path say that something is painted on it which only a bike path has.
pub(crate) fn painted(words: &str) -> bool {
    words
        .split(' ')
        .any(|word| !matches!(word, "shared" | "lines") && !word.starts_with(SURFACE))
}

/// Whether a bike path can be a lane of a street by what is said of it: it isn't shared with people
/// on foot, and isn't made of something a street isn't.
fn may_be_lane(words: Option<&str>) -> bool {
    let shared = says(words, "split") || says(words, "shared");
    let made = words
        .into_iter()
        .flat_map(|words| words.split(' '))
        .find_map(|word| word.strip_prefix(SURFACE));
    !shared && made.is_none_or(|made| made == "asphalt")
}

/// The words with `lane` among them.
fn as_lane(words: Option<&str>) -> String {
    words.map_or_else(|| "lane".to_owned(), |words| format!("{words} lane"))
}

/// Bike paths with a name that isn't a street's, such as a greenway's: each is a path of its own,
/// however close a street comes. Only on the ground: a lane on a bridge often goes by the bridge's
/// name, which is not always the road's.
#[derive(Default)]
struct OwnNames {
    lines: Vec<Styled<Line>>,
    near: Near,
}

impl OwnNames {
    fn new(ways: &Ways) -> Self {
        let streets: Vec<String> = ways.street_names.iter().map(|n| n.to_lowercase()).collect();
        let own = |named: &&Named| {
            named
                .said
                .iter()
                .find(|(key, _)| key == "name")
                .map(|(_, name)| name.to_lowercase())
                .is_some_and(|name| !streets.iter().any(|street| name.contains(street.as_str())))
        };
        let lines: Vec<Styled<Line>> = ways
            .named
            .iter()
            .filter(|named| !named.bridge)
            .filter(own)
            .map(|named| Styled {
                of: named.line.clone(),
                style: Some("own".to_owned()),
            })
            .collect();
        let mut near = Near::default();
        for (at, path) in lines.iter().enumerate() {
            near.add_line(&path.of, at);
        }
        Self { lines, near }
    }

    fn along(&self, at: Point, way: Point) -> bool {
        running_along(at, way, &self.near, &self.lines).is_some()
    }
}

/// Streets, found by where they run.
struct Alongside<'a> {
    streets: &'a [Street],
    near: Near,
}

impl<'a> Alongside<'a> {
    fn new(streets: &'a [Street]) -> Self {
        let mut near = Near::default();
        for (at, street) in streets.iter().enumerate() {
            near.add_line(&street.line, at);
        }
        Self { streets, near }
    }

    /// The parts of a line, each with whether it is a lane there: a street runs beside it, and it
    /// has no name of its own.
    fn cut(&self, line: &[Point], own: &OwnNames) -> Vec<(Line, Option<String>)> {
        cut_by(line, STRETCH, |at, way| {
            let beside = self.near.around(at, 20.0).any(|(a, b, street)| {
                let level = unit(sub(*b, *a)).is_some_and(|dir| dot(dir, way).abs() > 0.9);
                let reach = self.streets[*street].width / 2.0 + BESIDE;
                level && crate::plane::nearest(at, *a, *b).1 <= reach
            });
            (beside && !own.along(at, way)).then_some("lane")
        })
    }
}

/// The paths, with each bike path cut where it leaves the side of a street: only beside one is it a
/// lane.
pub(crate) fn laned(paths: Vec<Path>, ways: &Ways) -> Vec<Path> {
    let streets = Alongside::new(&ways.streets);
    let own = OwnNames::new(ways);
    let lanes = |path: Path| {
        if path.footing != Footing::Cycle || !may_be_lane(path.paint.as_deref()) {
            return vec![path];
        }
        let part = |(line, lane): (Line, Option<String>)| Path {
            line,
            paint: match lane {
                Some(_) => Some(as_lane(path.paint.as_deref())),
                None => path.paint.clone(),
            },
            ..path.clone()
        };
        streets
            .cut(&path.line, &own)
            .into_iter()
            .map(part)
            .collect()
    };
    paths.into_iter().flat_map(lanes).collect()
}

/// What is said along most of a line that was cut into parts.
fn mostly(parts: Vec<(Line, Option<String>)>) -> Option<String> {
    parts
        .into_iter()
        .max_by(|a, b| line_length(&a.0).total_cmp(&line_length(&b.0)))
        .and_then(|(_, words)| words)
}

/// The paths on the ground, found by where they run.
struct Below {
    lines: Vec<Styled<Line>>,
    near: Near,
}

impl Below {
    fn new(paths: &[Path]) -> Self {
        let lines: Vec<Styled<Line>> = paths
            .iter()
            .map(|path| Styled {
                of: path.line.clone(),
                style: Some("path".to_owned()),
            })
            .collect();
        let mut near = Near::default();
        for (at, path) in lines.iter().enumerate() {
            near.add_line(&path.of, at);
        }
        Self { lines, near }
    }

    fn runs_along(&self, line: &[Point]) -> bool {
        mostly(cut_by(line, PATCH, |at, way| {
            running_along(at, way, &self.near, &self.lines)
        }))
        .is_some()
    }
}

/// Says of each bike path on a bridge how it looks, as `laned` and the paint do on the ground.
pub(crate) fn dressed(walkway: &mut [Walkway], ways: &Ways) {
    let mut near = Near::default();
    for (at, path) in ways.painted_paths.iter().enumerate() {
        near.add_line(&path.of, at);
    }
    let decks: Vec<Street> = ways.decks.iter().map(|deck| deck.street.clone()).collect();
    let decks = Alongside::new(&decks);
    let own = OwnNames::default();
    let below = LazyCell::new(|| Below::new(&ways.paths));
    let steps = |path: &Walkway| path.kind.as_deref() == Some("steps");
    for path in walkway.iter_mut().filter(|path| !steps(path)) {
        let words = mostly(cut_by(&path.line, PATCH, |at, way| {
            running_along(at, way, &near, &ways.painted_paths)
        }));
        // As on the ground, only a split or a colour makes a bike path of another path. Paint is
        // found by where it runs, not how high: over a path on the ground, it is that path's.
        if !path.is_cycleway() {
            if !words.as_deref().is_some_and(painted) || below.runs_along(&path.line) {
                continue;
            }
            path.kind = Some("cycleway".to_owned());
        }
        let lane = may_be_lane(words.as_deref()) && mostly(decks.cut(&path.line, &own)).is_some();
        path.paint = if lane {
            Some(as_lane(words.as_deref()))
        } else {
            words
        };
    }
}

/// The lines down the middle of bike paths, on the ground and on bridges, over and under.
pub(crate) struct Middles {
    /// On the ground.
    pub(crate) ground: Vec<Line>,
    /// On bridges, and under them.
    pub(crate) bridge: [Vec<Line>; 2],
}

/// The line down the middle of a two-way bike path: a lane has one, and another path only where
/// the map says lines are painted on it and not a split.
pub(crate) fn dashes(paths: &[Path], walkway: &[Walkway]) -> Middles {
    let lined = |words: Option<&str>| {
        says(words, "lane") || (says(words, "lines") && !says(words, "split"))
    };
    middle_lines(paths, walkway, |words, oneway| !oneway && lined(words))
}

/// The painted line that splits a path into a side for walking and a side for bikes.
pub(crate) fn splits(paths: &[Path], walkway: &[Walkway]) -> Middles {
    middle_lines(paths, walkway, |words, _| says(words, "split"))
}

/// One line along the middle of the bike paths that `wanted` picks.
fn middle_lines(
    paths: &[Path],
    walkway: &[Walkway],
    wanted: impl Fn(Option<&str>, bool) -> bool,
) -> Middles {
    let on_ground = paths
        .iter()
        .filter(|path| path.footing == Footing::Cycle)
        .filter(|path| wanted(path.paint.as_deref(), path.oneway));
    let ground = middles(&run_on(on_ground.map(|path| path.line.clone())));
    // One line all the way where a path goes from one bridge to another, so its dashes run on.
    let bridge = [false, true].map(|covered| {
        let paths = walkway
            .iter()
            .filter(|path| path.covered == covered && path.is_cycleway())
            .filter(|path| wanted(path.paint.as_deref(), false));
        middles(&run_on(paths.map(|path| path.line.clone())))
    });
    Middles { ground, bridge }
}

/// The curbs between bike paths and the streets they run beside, broken where a street or a
/// driveway crosses the path, and at crosswalks.
pub(crate) fn curbs(paths: &[&Path], ways: &Ways, streets: &Near) -> Vec<Line> {
    let mut lanes = Near::default();
    for (at, lane) in ways.lanes.iter().enumerate() {
        lanes.add_line(&lane.line, at);
    }
    let mut crosswalks = Near::default();
    for (at, crossing) in ways.crossings.iter().enumerate() {
        crosswalks.add_line(&crossing.line, at);
    }
    paths
        .iter()
        .flat_map(|path| beside(&path.line, &ways.streets, streets))
        .flat_map(|curb| {
            open(curb, |mid, way, reach| {
                let across = |a: &Point, b: &Point| {
                    unit(sub(*b, *a)).is_some_and(|dir| dot(dir, way).abs() < 0.7)
                };
                let crossed = streets
                    .around(mid, reach + 12.0)
                    .filter(|(a, b, _)| across(a, b))
                    .flat_map(|(a, b, at)| stroke(&vec![*a, *b], ways.streets[*at].width + 1.0));
                let driveways = lanes
                    .around(mid, reach + 6.0)
                    .filter(|(a, b, _)| across(a, b))
                    .flat_map(|(a, b, at)| stroke(&vec![*a, *b], ways.lanes[*at].width + OPENING));
                let walked = crosswalks
                    .around(mid, reach + 6.0)
                    .flat_map(|(a, b, _)| stroke(&vec![*a, *b], OPENING));
                crossed.chain(driveways).chain(walked).collect()
            })
        })
        .filter(|curb| line_length(curb) >= SHORTEST)
        .collect()
}

/// The parts of a curb that nothing crosses.
fn open(curb: Line, across: impl Fn(Point, Point, f64) -> Vec<Shape>) -> Vec<Line> {
    let span = sub(curb[curb.len() - 1], curb[0]);
    let Some(way) = unit(span) else {
        return Vec::new();
    };
    let shapes = across(along(curb[0], span, 0.5), way, length(span) / 2.0);
    if shapes.is_empty() {
        vec![curb]
    } else {
        Cutter::new(&union(&shapes)).clip(&curb, false)
    }
}

/// The line along a path's street side, for as long as it runs beside a street.
fn beside(line: &Line, streets: &[Street], near: &Near) -> Vec<Line> {
    let mut out: Vec<Line> = Vec::new();
    let mut curb: Line = Vec::new();
    for step in line.windows(2) {
        let span = sub(step[1], step[0]);
        let far = length(span);
        let Some(way) = unit(span) else {
            continue;
        };
        #[allow(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a few steps"
        )]
        let count = (far / STEP).ceil().max(1.0) as usize;
        for i in 0..=count {
            #[allow(clippy::cast_precision_loss, reason = "a few steps")]
            let at = along(step[0], span, i as f64 / count as f64);
            match toward_street(at, way, streets, near) {
                Some(toward) => curb.push(along(at, toward, CURB_OUT)),
                None => out.push(std::mem::take(&mut curb)),
            }
        }
    }
    out.push(curb);
    out.retain(|curb| curb.len() >= 2);
    out
}

/// Which way the street that a path runs beside is from it, as a unit step.
fn toward_street(at: Point, way: Point, streets: &[Street], near: &Near) -> Option<Point> {
    near.around(at, 20.0)
        .filter(|(a, b, _)| unit(sub(*b, *a)).is_some_and(|dir| dot(dir, way).abs() > 0.9))
        .filter_map(|(a, b, street)| {
            let (to, far) = crate::plane::nearest(at, *a, *b);
            let reach = streets[*street].width / 2.0 + BESIDE;
            (far >= ON_MIDDLE && far <= reach).then_some((to, far))
        })
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .and_then(|(to, _)| {
            // Square to the path, so the curb runs level with it even by a street's end.
            let square = [-way[1], way[0]];
            let side = dot(sub(to, at), square);
            (side.abs() > 0.5).then(|| [square[0] * side.signum(), square[1] * side.signum()])
        })
}
