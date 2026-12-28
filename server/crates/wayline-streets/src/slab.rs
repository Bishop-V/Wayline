//! The lines between a sidewalk's slabs, square to the curb.

use crate::{
    Line, Point, SIDEWALK, Shape, Styled,
    curb::{Curbs, Run, turn},
    plane::{Cutter, Measured, along, line_length, sub, unit},
};

/// How long a slab is.
const SLAB: f64 = 3.0;
/// What is laid in one piece, without slabs.
const SEAMLESS: [&str; 5] = ["asphalt", "gravel", "earth", "sand", "grass"];

/// Where the slabs of a run of curb end.
struct Slabs<'a>(Measured<'a>);

impl Slabs<'_> {
    /// Where a rounded corner starts and ends.
    fn bends(&self) -> Vec<f64> {
        let points = self.0.points;
        let bent = |i: usize| {
            unit(sub(points[i], points[i - 1]))
                .zip(unit(sub(points[i + 1], points[i])))
                .is_some_and(|(a, b)| turn(a, b).abs() > 0.05)
        };
        (2..points.len().max(2) - 2)
            .filter(|i| bent(*i) != bent(i - 1) && (bent(*i) || !bent(i + 1)))
            .map(|i| self.0.at[i])
            .collect()
    }
    /// Slabs are even between fixed places: the ends of a run, the bends, and `sides`.
    fn places(&self, sides: &[Point]) -> Vec<f64> {
        let mut fixed = vec![0.0, self.0.total()];
        fixed.extend(sides.iter().filter_map(|side| self.0.place(*side)));
        fixed.extend(self.bends());
        fixed.sort_by(f64::total_cmp);
        fixed.dedup_by(|a, b| *a - *b < 1.0);
        let mut places = Vec::new();
        for pair in fixed.windows(2) {
            let count = ((pair[1] - pair[0]) / SLAB).round().max(1.0);
            let mut k = 0.0;
            while k < count {
                places.push(pair[0] + (pair[1] - pair[0]) * k / count);
                k += 1.0;
            }
        }
        places
    }
}

fn across(run: &Run, sides: &[Point]) -> Vec<Line> {
    let slabs = Slabs(Measured::new(&run.points));
    let run_at = &slabs.0;
    slabs
        .places(sides)
        .into_iter()
        .filter(|far| *far >= 0.5 || run.ring)
        .filter_map(|far| {
            let heading = unit(sub(run_at.point(far + 0.6), run_at.point(far - 0.6)))?;
            let (p, land) = (run_at.point(far), [heading[1], -heading[0]]);
            Some(vec![p, along(p, land, SIDEWALK)])
        })
        .collect()
}

/// The lines between slabs. `sides` are where the sides of lowered kerbs meet the curb.
pub(crate) fn joints(
    curbs: &Curbs,
    sides: &[Point],
    sidewalk: &[Styled<Vec<Shape>>],
) -> Vec<Styled<Line>> {
    let lines: Vec<Line> = curbs
        .runs
        .iter()
        .flat_map(|run| across(run, sides))
        .collect();
    let mut out = Vec::new();
    for Styled { of, style } in sidewalk {
        if style.as_deref().is_some_and(|s| SEAMLESS.contains(&s)) {
            continue;
        }
        let slabs = Cutter::new(of);
        out.extend(
            lines
                .iter()
                .flat_map(|line| slabs.clip(line, true))
                .filter(|line| line_length(line) > SIDEWALK * 0.6)
                .map(|of| Styled {
                    of,
                    style: style.clone(),
                }),
        );
    }
    out
}
