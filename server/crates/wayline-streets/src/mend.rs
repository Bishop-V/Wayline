//! Mends what the data leaves uneven on bridges: a jog where two tiles cut an outline a little
//! differently, a step where a road changes width, bare deck between roads that fork or beside a
//! road, a narrow slot between two roads, and the arm of an outline whose road is missing from
//! the data.

use std::collections::BTreeMap;

use crate::{
    Deck, Edge, Line, Point, Shape, Street, Ways,
    deck::apart,
    plane::{
        Cutter, Measured, area, closed, difference, grow, grow_flat, intersection, length,
        line_length, smooth, start, stroke, sub, union, unit,
    },
};

/// Tiles simplify an outline each in their own way, and no step between two of them is this big.
const JOG: f64 = 0.6;
/// A sidewalk this far from every street has lost its road.
const ORPHANED: f64 = 12.0;
/// This much of such a sidewalk on a part of an outline makes that part a road that isn't there.
const LOST: f64 = 60.0;
/// How far beyond the streets the rest of an outline is kept when such a part is cut off.
const KEPT: f64 = 4.0;
/// Two roads that fork are paved between until they are twice this far apart.
const FORK: f64 = 3.0;
/// A wall this far out from a deck's edge is one it meets.
const WALL: f64 = 1.2;
/// A deck that runs along a wall for this long meets the building there.
const ALONGSIDE: f64 = 6.0;
/// Bare deck narrower than this beside a road is road too.
const SLIVER: f64 = 1.0;
/// Smaller bits of it than this, in square metres, are left alone.
const CRUMB: f64 = 0.5;
/// Road ends this near to another road join it.
const JOINS: f64 = 0.8;
/// A change of width is spread over this many metres for each metre of it.
const EASE: f64 = 8.0;
const STEPS: u8 = 12;
const LAP: f64 = 1.5;
/// The nose is drawn in arcs of this many radians.
const NOSE: f64 = 0.2;

fn streets(decks: &[Deck]) -> Vec<Shape> {
    let drawn = decks
        .iter()
        .flat_map(|deck| stroke(&deck.street.line, deck.street.width));
    union(&drawn.collect())
}

/// The outlines evened out, without the arms that only a sidewalk shows had a road on them. The
/// bridge then ends beside its last road, and the sidewalk goes on as a footbridge.
pub(crate) fn outlines(mapped: &mut Vec<Shape>, ways: &Ways, decks: &[Deck]) {
    smooth(mapped, JOG);
    let streets = streets(decks);
    let beside = Cutter::new(&grow(&streets, ORPHANED));
    let sidewalks = ways
        .walkways
        .iter()
        .filter(|path| path.style.as_deref() == Some("sidewalk") && path.of.len() >= 2);
    let orphaned: Vec<_> = sidewalks
        .flat_map(|path| beside.clip(&path.of, false))
        .collect();
    if orphaned.is_empty() {
        return;
    }
    // An outline with no road on it is a footbridge's own, and its sidewalks never had a road to lose.
    let far = mapped
        .iter()
        .filter(|shape| !intersection(&vec![(*shape).clone()], &streets).is_empty())
        .cloned()
        .collect();
    let far = difference(&far, &grow(&streets, KEPT));
    let lost: Vec<Shape> = far
        .into_iter()
        .filter(|part| {
            let part = Cutter::new(std::slice::from_ref(part));
            let on = orphaned.iter().flat_map(|line| part.clip(line, true));
            on.map(|line| line_length(&line)).sum::<f64>() > LOST
        })
        .collect();
    if !lost.is_empty() {
        let cut = grow(&lost, 0.05);
        *mapped = difference(mapped, &cut);
        // Cutting an arm off must not leave a hole where it left the rest of the bridge.
        for shape in mapped.iter_mut() {
            let mut outer = true;
            shape.retain(|ring| {
                let hole: Vec<Shape> = vec![vec![ring.iter().rev().copied().collect()]];
                std::mem::take(&mut outer) || intersection(&hole, &grow(&cut, 0.1)).is_empty()
            });
        }
    }
}

/// An edge without the stretches where the deck meets a building: it runs along the wall there,
/// and neither a line nor a shadow lies over it. `deck` is what the edge goes round.
pub(crate) fn off_walls(edge: Edge, deck: &Cutter, walls: &Cutter) -> Vec<Edge> {
    let measured = Measured::new(&edge.line);
    let total = measured.total();
    let meets = |at: f64| {
        let [before, after] = [at - 0.5, at + 0.5].map(|at| measured.point(at.clamp(0.0, total)));
        let Some([x, y]) = unit(sub(after, before)) else {
            return false;
        };
        let [px, py] = measured.point(at);
        let [one, two] = [WALL, -WALL].map(|off| [px - y * off, py + x * off]);
        let against = |inner: Point, outer: Point| {
            deck.holds(inner) && !walls.holds(inner) && !deck.holds(outer) && walls.holds(outer)
        };
        against(one, two) || against(two, one)
    };
    // Where to cut: the runs along a wall that are long enough to be no mere crossing of one.
    let mut cuts: Vec<[f64; 2]> = Vec::new();
    let (mut from, mut at) = (None, 0.0);
    while at <= total + 1.0 {
        match (at <= total && meets(at), from) {
            (true, None) => from = Some(at),
            (false, Some(start)) => {
                if at - start > ALONGSIDE {
                    cuts.push([start, at - 1.0]);
                }
                from = None;
            }
            _ => {}
        }
        at += 1.0;
    }
    if cuts.is_empty() {
        return vec![edge];
    }
    let starts = std::iter::once(0.0).chain(cuts.iter().map(|cut| cut[1]));
    let ends = cuts.iter().map(|cut| cut[0]).chain(std::iter::once(total));
    starts
        .zip(ends)
        .filter(|(from, to)| to - from > 1.0)
        .map(|(from, to)| Edge {
            line: measured.between(from, to),
            fades: [
                if from > 0.0 { 0.0 } else { edge.fades[0] },
                if to < total { 0.0 } else { edge.fades[1] },
            ],
        })
        .collect()
}

/// The road from where a narrower one carries on from a wider one, easing from one width to the
/// other along the narrower.
fn eased(one: &Street, other: &Street) -> Option<Shape> {
    let (wide, narrow) = if one.width < other.width {
        (other, one)
    } else {
        (one, other)
    };
    if wide.width - narrow.width < 0.5 {
        return None;
    }
    let ends = |line: &Line| [line.first().copied(), line.last().copied()];
    let line = &narrow.line;
    let turned: Line = line.iter().rev().copied().collect();
    let from = [line, &turned].into_iter().find(|line| {
        ends(&wide.line)
            .into_iter()
            .flatten()
            .any(|end| length(sub(end, line[0])) < JOINS)
    })?;
    let long = ((wide.width - narrow.width) * EASE).min(line_length(from));
    let (mut left, mut right) = (Line::new(), Line::new());
    for step in 0..=STEPS {
        // Never quite the start, so there is always a way to have come.
        let part = (f64::from(step) / f64::from(STEPS)).max(0.01);
        let so_far = start(from, long * part);
        let &[.., before, at] = so_far.as_slice() else {
            continue;
        };
        let way = unit(sub(at, before))?;
        if step == 0 {
            // Back over the wider road, which may not end square to the narrower one.
            let back = [at[0] - way[0] * LAP, at[1] - way[1] * LAP];
            let out = [-way[1] * wide.width / 2.0, way[0] * wide.width / 2.0];
            left.push([back[0] + out[0], back[1] + out[1]]);
            right.push([back[0] - out[0], back[1] - out[1]]);
        }
        let ease = part * part * (3.0 - 2.0 * part);
        let half = (wide.width + (narrow.width - wide.width) * ease) / 2.0;
        let out = [-way[1] * half, way[0] * half];
        left.push([at[0] + out[0], at[1] + out[1]]);
        right.push([at[0] - out[0], at[1] - out[1]]);
    }
    left.reverse();
    right.extend(left);
    Some(vec![right])
}

/// Paves between the roads of whole bridges, a level at a time, wherever they are close: the
/// wedge where they fork or join, however their lines were mapped. A narrow slot in the outline
/// there is filled in as well, so an opening starts with a round nose where the roads part.
/// Returns what was paved at each level.
pub(crate) fn between(
    decks: &[Deck],
    level: &[u8],
    covered: &mut Vec<Shape>,
) -> BTreeMap<u8, Vec<Shape>> {
    let mut out: BTreeMap<u8, Vec<Shape>> = BTreeMap::new();
    if covered.is_empty() {
        return out;
    }
    let near = closed(covered, FORK, NOSE);
    for &at in level {
        out.entry(at).or_insert_with(|| {
            let on = decks.iter().zip(level).filter(|(_, other)| **other == at);
            let roads = streets(&on.map(|(deck, _)| deck.clone()).collect::<Vec<_>>());
            let mut gores = intersection(&difference(&closed(&roads, FORK, NOSE), &roads), &near);
            // Closing leaves hairs along every edge it moves out and back: thousands of them.
            gores.retain(|part| area(part) > CRUMB);
            gores
        });
    }
    let filled: Vec<Shape> = out.values().flatten().cloned().collect();
    if !filled.is_empty() {
        covered.extend(filled);
        *covered = union(covered);
    }
    out
}

/// The strips of a whole bridge left bare beside its roads that are too thin to be anything: they
/// are road, and the edge is right beside it.
pub(crate) fn slivers(decks: &[Deck], paved: &[Shape], covered: &Vec<Shape>) -> Vec<Shape> {
    let mut roads = streets(decks);
    // Paving leaves specks of its own. Joining hundreds of them makes tens of thousands of points.
    roads.extend(paved.iter().filter(|part| area(part) > CRUMB).cloned());
    let roads = union(&roads);
    let mut bare = difference(covered, &roads);
    // Specks too small to matter are costly to shrink, and can stall it.
    bare.retain(|part| area(part) > CRUMB);
    // What stays of the bare deck shrunk by half a sliver, worked out from the outline and the
    // roads: shrinking the ragged bare deck itself is slow, and can stall.
    let half = SLIVER / 2.0;
    let mut core = difference(&grow_flat(covered, -half), &grow_flat(&roads, half));
    core.retain(|part| area(part) > CRUMB);
    // Its many tiny steps make growing it back slow.
    smooth(&mut core, 0.05);
    let wide = grow_flat(&core, half + 0.05);
    let beside = grow_flat(&roads, 0.1);
    difference(&bare, &wide)
        .into_iter()
        .filter(|part| area(part) > CRUMB && !intersection(&vec![part.clone()], &beside).is_empty())
        .collect()
}

/// The road surface to add where one road carries on or forks from another: the run from one width
/// to the other, and the ground between them.
pub(crate) fn paving(decks: &[Deck], level: &[u8], covered: &[Shape]) -> BTreeMap<u8, Vec<Shape>> {
    let covered: Vec<Shape> = covered.to_vec();
    let mut out: BTreeMap<u8, Vec<Shape>> = BTreeMap::new();
    for (at, deck) in decks.iter().enumerate() {
        let others = decks.iter().enumerate().skip(at + 1);
        for (_, other) in others.filter(|(other, _)| level[*other] == level[at]) {
            let (one, two) = (&deck.street.line, &other.street.line);
            let forks = [(one, two), (two, one)].into_iter().any(|(from, to)| {
                [from.first(), from.last()]
                    .into_iter()
                    .flatten()
                    .any(|end| apart(*end, to) < JOINS)
            });
            if !forks {
                continue;
            }
            let pair = [deck.clone(), other.clone()];
            let mut add: Vec<Shape> = eased(&deck.street, &other.street).into_iter().collect();
            let both = streets(&pair);
            // Grown and shrunk again, so where the roads get too far apart the ground between
            // them starts with a round nose, not a square end.
            let between = difference(&closed(&both, FORK, NOSE), &both);
            add.extend(intersection(&between, &covered));
            if !add.is_empty() {
                out.entry(level[at]).or_default().extend(add);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Point, Styled};

    fn deck(line: &[Point], width: f64) -> Deck {
        Deck {
            street: Street {
                line: line.to_vec(),
                width,
            },
            rank: 1,
            layer: None,
        }
    }

    fn outline(corners: &[Point]) -> Vec<Shape> {
        vec![vec![corners.to_vec()]]
    }

    fn total(shapes: &[Shape]) -> f64 {
        shapes.iter().map(area).sum()
    }

    #[test]
    fn an_arm_whose_road_is_missing_is_cut_off_the_bridge() {
        let decks = [deck(&[[0.0, 0.0], [200.0, 0.0]], 8.0)];
        let sidewalk = Styled {
            of: vec![[20.0, -25.0], [180.0, -25.0]],
            style: Some("sidewalk".to_owned()),
        };
        let ways = Ways {
            walkways: vec![sidewalk],
            ..Ways::default()
        };
        // The road's deck, a link down to the arm, and the arm the sidewalk runs along.
        let mut mapped = union(&vec![
            vec![vec![[0.0, -6.0], [200.0, -6.0], [200.0, 6.0], [0.0, 6.0]]],
            vec![vec![[0.0, -28.0], [10.0, -28.0], [10.0, 0.0], [0.0, 0.0]]],
            vec![vec![
                [0.0, -28.0],
                [180.0, -28.0],
                [180.0, -18.0],
                [0.0, -18.0],
            ]],
        ]);
        outlines(&mut mapped, &ways, &decks);
        let arm = intersection(
            &mapped,
            &outline(&[[40.0, -28.0], [180.0, -28.0], [180.0, -18.0], [40.0, -18.0]]),
        );
        assert!(total(&arm) < 1.0, "{mapped:?}");
        assert!(total(&mapped) > 2000.0);

        // With no sidewalk to say a road was there, a wide deck stays as mapped.
        let mut plaza = outline(&[[0.0, -30.0], [200.0, -30.0], [200.0, 6.0], [0.0, 6.0]]);
        outlines(&mut plaza, &Ways::default(), &decks);
        assert!((total(&plaza) - 7200.0).abs() < 1.0);
    }

    #[test]
    fn a_footbridge_with_sidewalks_keeps_its_outline() {
        // A road on a bridge of its own, and a path-only bridge well away from it.
        let decks = [deck(&[[0.0, 0.0], [200.0, 0.0]], 8.0)];
        let sidewalks = [46.0, 54.0].map(|north| Styled {
            of: vec![[0.0, north], [130.0, north]],
            style: Some("sidewalk".to_owned()),
        });
        let ways = Ways {
            walkways: sidewalks.to_vec(),
            ..Ways::default()
        };
        let mut mapped = outline(&[[0.0, 44.0], [130.0, 44.0], [130.0, 56.0], [0.0, 56.0]]);
        outlines(&mut mapped, &ways, &decks);
        assert!((total(&mapped) - 1560.0).abs() < 1.0, "{mapped:?}");
    }

    #[test]
    fn a_change_of_width_eases_and_a_fork_is_paved_between() {
        let covered = outline(&[[-50.0, -30.0], [100.0, -30.0], [100.0, 30.0], [-50.0, 30.0]]);
        let on = [
            deck(&[[-50.0, 0.0], [0.0, 0.0]], 10.0),
            deck(&[[0.0, 0.0], [60.0, 0.0]], 6.0),
        ];
        let added = paving(&on, &[0, 0], &covered);
        let easing = union(&added[&0]);
        let halfway = outline(&[[11.0, 3.5], [13.0, 3.5], [13.0, 3.7], [11.0, 3.7]]);
        assert!(total(&intersection(&easing, &halfway)) > 0.3, "{easing:?}");

        let fork = [
            deck(&[[0.0, 0.0], [80.0, 0.0]], 6.0),
            deck(&[[0.0, 0.0], [80.0, 16.0]], 6.0),
        ];
        let added = paving(&fork, &[0, 0], &covered);
        let gore = union(&added[&0]);
        // 40 m along, the roads are 8 m apart at their middles, with 2 m of bare deck between.
        let between = outline(&[[39.0, 3.5], [41.0, 3.5], [41.0, 4.5], [39.0, 4.5]]);
        assert!(total(&intersection(&gore, &between)) > 1.5, "{gore:?}");
    }

    #[test]
    fn a_deck_that_meets_a_building_has_no_edge_along_its_wall() {
        // A deck from y = 0 to 10, and a building against its far side from x = 20 to 60.
        let deck = Cutter::new(&outline(&[
            [0.0, 0.0],
            [80.0, 0.0],
            [80.0, 10.0],
            [0.0, 10.0],
        ]));
        let walls = Cutter::new(&outline(&[
            [20.0, 10.0],
            [60.0, 10.0],
            [60.0, 30.0],
            [20.0, 30.0],
        ]));
        let edge = Edge {
            line: vec![[80.0, 10.0], [0.0, 10.0]],
            fades: [0.0, 0.0],
        };
        let parts = off_walls(edge.clone(), &deck, &walls);
        let lengths: Vec<f64> = parts.iter().map(|part| line_length(&part.line)).collect();
        assert_eq!(parts.len(), 2, "{lengths:?}");
        assert!(
            lengths.iter().all(|long| (long - 20.0).abs() < 2.0),
            "{lengths:?}"
        );
        // One that only runs over a building keeps its edge.
        let under = Cutter::new(&outline(&[
            [20.0, -5.0],
            [60.0, -5.0],
            [60.0, 30.0],
            [20.0, 30.0],
        ]));
        assert_eq!(off_walls(edge, &deck, &under).len(), 1);
    }

    #[test]
    fn a_wedge_between_two_roads_is_paved_though_neither_ends_on_the_other() {
        // Two roads mapped side by side, parting: a metre apart at one end and 9 m at the other.
        let decks = [
            deck(&[[0.0, 0.0], [80.0, 0.0]], 6.0),
            deck(&[[0.0, 7.0], [80.0, 15.0]], 6.0),
        ];
        // The outline has a slot between them that runs most of the way back.
        let mut covered = union(&vec![
            vec![vec![[0.0, -3.0], [80.0, -3.0], [80.0, 3.2], [0.0, 3.2]]],
            vec![vec![[0.0, 3.8], [80.0, 11.8], [80.0, 18.0], [0.0, 10.0]]],
            vec![vec![[0.0, 3.0], [8.0, 3.0], [8.0, 4.8], [0.0, 4.0]]],
        ]);
        let added = between(&decks, &[0, 0], &mut covered);
        let gore = union(&added[&0]);
        // 20 m along the roads are 3 m apart, and 70 m along 8 m.
        let near = outline(&[[19.0, 4.0], [21.0, 4.0], [21.0, 5.0], [19.0, 5.0]]);
        let far = outline(&[[69.0, 6.0], [71.0, 6.0], [71.0, 7.0], [69.0, 7.0]]);
        assert!(total(&intersection(&gore, &near)) > 1.9, "{gore:?}");
        assert!(total(&intersection(&covered, &near)) > 1.9, "{covered:?}");
        assert!(total(&intersection(&covered, &far)) < 0.1, "{covered:?}");
    }

    #[test]
    fn a_strip_too_thin_to_be_a_sidewalk_is_road() {
        let decks = [deck(&[[0.0, 0.0], [80.0, 0.0]], 8.0)];
        // Half a metre beyond the road on one side, and three on the other.
        let covered = outline(&[[0.0, -4.5], [80.0, -4.5], [80.0, 7.0], [0.0, 7.0]]);
        let thin = slivers(&decks, &[], &covered);
        let rim = outline(&[[20.0, -4.5], [60.0, -4.5], [60.0, -4.0], [20.0, -4.0]]);
        let walk = outline(&[[20.0, 4.5], [60.0, 4.5], [60.0, 6.5], [20.0, 6.5]]);
        assert!(total(&intersection(&thin, &rim)) > 19.0, "{thin:?}");
        assert!(total(&intersection(&thin, &walk)) < 0.1, "{thin:?}");
    }
}
