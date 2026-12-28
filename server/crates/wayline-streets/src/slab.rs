//! The lines between a sidewalk's slabs, square to the way it goes.

use crate::{
    Line, Point, SIDEWALK, Shape, Styled,
    curb::{Curbs, turn},
    plane::{Cutter, Measured, Near, along, line_length, sub, unit},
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

/// The lines across a sidewalk that goes along `points`, starting `from` so far to the land side.
fn across(points: &Line, ring: bool, sides: &[Point], from: f64) -> Vec<Line> {
    let slabs = Slabs(Measured::new(points));
    let run_at = &slabs.0;
    let lowered: Vec<f64> = sides
        .iter()
        .filter_map(|side| run_at.place(*side))
        .collect();
    slabs
        .places(sides)
        .into_iter()
        .filter(|far| *far >= 0.5 || ring)
        .filter(|far| lowered.iter().all(|side| (far - side).abs() > 1.0))
        .filter_map(|far| {
            let heading = unit(sub(run_at.point(far + 0.6), run_at.point(far - 0.6)))?;
            let (p, land) = (run_at.point(far), [heading[1], -heading[0]]);
            Some(vec![along(p, land, from), along(p, land, from + SIDEWALK)])
        })
        .collect()
}

/// The parts of `lines` that no longer one has: the map has some of them twice, a little apart.
fn once(lines: &[Line]) -> Vec<Line> {
    let mut lines: Vec<&Line> = lines.iter().collect();
    lines.sort_by(|a, b| line_length(b).total_cmp(&line_length(a)));
    let mut had = Near::default();
    let mut out = Vec::new();
    for line in lines {
        let new: Vec<bool> = line
            .iter()
            .map(|p| had.nearest(*p, 1.0).is_none())
            .collect();
        let mut from = 0;
        for part in new.chunk_by(|a, b| a == b) {
            if part[0] && part.len() > 1 {
                out.push(line[from..from + part.len()].to_vec());
            }
            from += part.len();
        }
        had.add_line(line, 0);
    }
    out
}

/// The lines between slabs. `sides` are where the sides of lowered kerbs meet the curb, which have
/// lines of their own. The slabs go on over a wide `kerb`, where the lines are `wing` like those.
pub(crate) fn joints(
    curbs: &Curbs,
    sides: &[Point],
    sidewalk: &[Styled<Vec<Shape>>],
    kerb: &[Shape],
) -> Vec<Styled<Line>> {
    let lines: Vec<Line> = curbs
        .runs
        .iter()
        .flat_map(|run| across(&run.points, run.ring, sides, 0.0))
        // Away from a curb, a sidewalk lies evenly over its line.
        .chain(
            once(&curbs.elsewhere)
                .iter()
                .flat_map(|line| across(line, false, &[], -SIDEWALK / 2.0))
                // Where one leads to a curb, the slabs along the curb are drawn.
                .filter(|line| !curbs.along_curb(line[0]) && !curbs.along_curb(line[1])),
        )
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
    let kerb = Cutter::new(kerb);
    let on_kerb = lines.iter().flat_map(|line| kerb.clip(line, true));
    out.extend(
        on_kerb
            .filter(|line| line_length(line) > SIDEWALK * 0.9)
            .map(|of| Styled {
                of,
                style: Some("wing".to_owned()),
            }),
    );
    out
}
