//! Bike paths beside streets: where they cross, and the curb that keeps them apart from traffic.

use crate::plane::{Cutter, Near, along, dot, length, line_length, stroke, sub, union, unit};
use crate::{Line, Path, Point, Shape, Street, Ways};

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
