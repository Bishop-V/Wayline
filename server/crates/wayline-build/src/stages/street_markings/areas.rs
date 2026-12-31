//! Parking spots mapped one by one, and the paved areas of squares: the outlines a street-level
//! view fills, with the lines and the wheelchair signs painted on them.

use super::crossings::surface_look;
use super::{BTreeMap, HashMap, Marking, Projection, round6};

/// A corner turns more than this, as the sine of its angle. Other nodes of an outline only tie it
/// to its neighbours.
const CORNER: f64 = 0.2;

/// A parking spot, by its nodes: a ring that ends where it starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Spot {
    pub(super) nodes: Vec<i64>,
    /// Kept for people with a disabled parking permit.
    pub(super) accessible: bool,
}

/// A paved area for walking, by its nodes, and its look.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Plaza {
    pub(super) nodes: Vec<i64>,
    pub(super) surface: &'static str,
}

fn closed(nodes: &[i64]) -> bool {
    nodes.len() >= 4 && nodes.first() == nodes.last()
}

/// Whether a tag is there and doesn't say no.
fn yes(value: Option<&str>) -> bool {
    value.is_some_and(|value| value != "no")
}

/// Whether a spot is in a garage, under the ground or on a roof.
fn off_the_street<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> bool {
    let building = matches!(
        tag("parking"),
        Some("underground" | "multi-storey" | "rooftop" | "carport" | "sheds")
    );
    let other_level = ["layer", "level"]
        .into_iter()
        .any(|key| tag(key).is_some_and(|value| value != "0"));
    let inside = ["indoor", "tunnel"].into_iter().any(|key| yes(tag(key)));
    building || other_level || inside || tag("location") == Some("underground")
}

/// Whether a spot is kept for people with a disabled parking permit.
fn accessible<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> bool {
    let permit = ["disabled", "access:disabled"]
        .into_iter()
        .any(|key| matches!(tag(key), Some("designated" | "only" | "official")));
    permit
        || tag("parking_space") == Some("disabled")
        || tag("capacity:disabled").is_some_and(|value| !matches!(value, "no" | "0"))
}

/// The spot a way outlines. One that is no part of the street is left out.
pub(super) fn spot<'a>(nodes: &[i64], tag: impl Fn(&str) -> Option<&'a str>) -> Option<Spot> {
    let outlined = tag("amenity") == Some("parking_space") && closed(nodes);
    (outlined && !off_the_street(&tag)).then(|| Spot {
        nodes: nodes.to_vec(),
        accessible: accessible(&tag),
    })
}

/// Whether a closed way's tags make it parking beside a street on the ground, which is drawn
/// with the street.
pub(in crate::stages) fn is_bay<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> bool {
    let beside =
        tag("amenity") == Some("parking") && matches!(tag("parking"), Some("street_side" | "lane"));
    // Parking on a bridge is not on the ground, and `area=no` says the way is only a line.
    let elsewhere = tag("area") == Some("no") || tag("bridge").is_some_and(|value| value != "no");
    beside && !elsewhere && !off_the_street(&tag)
}

/// The nodes of the parking beside a street that a way outlines.
pub(super) fn bay<'a>(nodes: &[i64], tag: impl Fn(&str) -> Option<&'a str>) -> Option<Vec<i64>> {
    (closed(nodes) && is_bay(tag)).then(|| nodes.to_vec())
}

/// The paved area a way outlines, where it says what it is made of.
pub(super) fn plaza<'a>(nodes: &[i64], tag: impl Fn(&str) -> Option<&'a str>) -> Option<Plaza> {
    let square = matches!(tag("highway"), Some("pedestrian" | "footway"))
        || tag("area:highway") == Some("pedestrian");
    let area = tag("area") == Some("yes") || tag("area:highway").is_some();
    let hidden = ["bridge", "tunnel", "covered", "indoor"]
        .into_iter()
        .any(|key| yes(tag(key)));
    let outlined = square && area && closed(nodes);
    (outlined && !hidden).then_some(())?;
    Some(Plaza {
        nodes: nodes.to_vec(),
        surface: surface_look(tag("surface")?)?,
    })
}

/// The places of an outline's nodes, when the extract has them all.
fn outline(nodes: &[i64], positions: &HashMap<i64, [f64; 2]>) -> Option<Vec<[f64; 2]>> {
    let place = |id| Some(positions.get(id)?.map(round6));
    nodes.iter().map(place).collect()
}

type Edge = (i64, i64);

/// The side between two nodes, whichever way round it was drawn.
fn edge(a: i64, b: i64) -> Edge {
    (a.min(b), a.max(b))
}

/// The corners of a ring, without the nodes along its sides, each with its place in metres.
fn corners(nodes: &[i64], places: &[[f64; 2]]) -> Vec<(i64, [f64; 2])> {
    let count = nodes.len() - 1;
    (0..count)
        .filter(|&i| {
            let [before, here, after] = [
                places[(i + count - 1) % count],
                places[i],
                places[(i + 1) % count],
            ];
            let [a, b] = [
                [here[0] - before[0], here[1] - before[1]],
                [after[0] - here[0], after[1] - here[1]],
            ];
            let size = a[0].hypot(a[1]) * b[0].hypot(b[1]);
            (a[0] * b[1] - a[1] * b[0]).abs() > CORNER * size
        })
        .map(|i| (nodes[i], places[i]))
        .collect()
}

/// The two opposite-facing long sides of a spot, so clipped corners and open ends don't draw lines.
/// Returns `None` for a shape without a clear pair of opposite parallel sides (such as a triangle).
fn long_sides(corners: &[(i64, [f64; 2])]) -> Option<[usize; 2]> {
    let count = corners.len();
    let sides: Vec<([f64; 2], f64)> = (0..count)
        .map(|i| {
            let (_, a) = corners[i];
            let (_, b) = corners[(i + 1) % count];
            let v = [b[0] - a[0], b[1] - a[1]];
            (v, v[0].hypot(v[1]))
        })
        .collect();
    if count == 4 {
        return Some(if sides[0].1 + sides[2].1 >= sides[1].1 + sides[3].1 {
            [0, 2]
        } else {
            [1, 3]
        });
    }
    if count < 4 {
        return None;
    }
    let mut best: Option<(f64, [usize; 2])> = None;
    for (i, &(va, la)) in sides.iter().enumerate() {
        if la == 0.0 {
            continue;
        }
        let (ux, uy) = (va[0] / la, va[1] / la);
        for (j, &(vb, lb)) in sides.iter().enumerate().skip(i + 2) {
            if i == 0 && j == count - 1 {
                continue;
            }
            if lb == 0.0 {
                continue;
            }
            let (vx, vy) = (vb[0] / lb, vb[1] / lb);
            let dot = ux * vx + uy * vy;
            let cross = (ux * vy - uy * vx).abs();
            if dot < 0.0 && cross <= CORNER {
                let sum = la + lb;
                if best.is_none_or(|(best_sum, _)| sum > best_sum) {
                    best = Some((sum, [i, j]));
                }
            }
        }
    }
    best.map(|(_, pair)| pair)
}

/// A spot once its nodes have places.
struct Placed<'a> {
    spot: &'a Spot,
    projection: Projection,
    outline: Vec<[f64; 2]>,
    corners: Vec<(i64, [f64; 2])>,
    long_sides: Option<[usize; 2]>,
}

impl<'a> Placed<'a> {
    fn new(spot: &'a Spot, positions: &HashMap<i64, [f64; 2]>) -> Option<Self> {
        let outline = outline(&spot.nodes, positions)?;
        let projection = Projection::new(outline[0]);
        let places: Vec<[f64; 2]> = outline.iter().map(|point| projection.to(*point)).collect();
        let corners = corners(&spot.nodes, &places);
        (corners.len() >= 3).then(|| {
            let long_sides = long_sides(&corners);
            Self {
                spot,
                projection,
                outline,
                corners,
                long_sides,
            }
        })
    }

    /// Each side, from corner to corner.
    fn sides(&self) -> impl Iterator<Item = [(i64, [f64; 2]); 2]> + '_ {
        let count = self.corners.len();
        (0..count).map(move |i| [self.corners[i], self.corners[(i + 1) % count]])
    }

    /// Whether each side runs along the car: the two opposite-facing long sides when found, or
    /// else all of them for a shape without a clear pair (such as a triangle).
    fn is_long(&self, side: usize) -> bool {
        self.long_sides.is_none_or(|pair| pair.contains(&side))
    }

    /// The lines painted round it that no spot before it has drawn. `sharing` says how many spots
    /// have each side.
    fn lines(&self, sharing: &mut BTreeMap<Edge, usize>) -> Vec<Vec<[f64; 2]>> {
        let mut lines = Vec::new();
        for (i, [(a, from), (b, to)]) in self.sides().enumerate() {
            // Nothing is left of a side once a spot has drawn it.
            let count = sharing.insert(edge(a, b), 0).unwrap_or(0);
            let fewest = if self.is_long(i) { 1 } else { 2 };
            if count >= fewest {
                lines.push(vec![self.projection.from(from), self.projection.from(to)]);
            }
        }
        lines
    }

    /// The wheelchair sign in its middle, for an accessible one.
    fn sign(&self) -> Option<Marking> {
        self.spot.accessible.then_some(())?;
        let (_, [(_, from), (_, to)]) = self.sides().enumerate().find(|(i, _)| self.is_long(*i))?;
        #[allow(clippy::cast_precision_loss, reason = "a few corners")]
        let count = self.corners.len() as f64;
        let middle = self
            .corners
            .iter()
            .fold([0.0, 0.0], |[sx, sy], (_, [x, y])| {
                [sx + x / count, sy + y / count]
            });
        // Clockwise from north. The sign is square, so it lines up with the spot at each quarter
        // turn, and takes the one nearest to upright.
        let turn = (to[0] - from[0]).atan2(to[1] - from[1]).to_degrees();
        let turn = turn - (turn / 90.0).round() * 90.0;
        Some(Marking::AccessibleSpot {
            point: self.projection.from(middle),
            #[allow(
                clippy::cast_possible_truncation,
                reason = "within half a quarter turn"
            )]
            turn: turn.round() as i32,
        })
    }
}

/// The spots, their painted lines and their wheelchair signs. Lines run along each side of a car.
/// The ends stay open, as on the ground, but for an end shared with another spot, such as between
/// two rows or between cars parked one behind the other. A line that two spots share is there once.
pub(super) fn spot_markings(spots: &[Spot], positions: &HashMap<i64, [f64; 2]>) -> Vec<Marking> {
    let placed: Vec<Placed<'_>> = spots
        .iter()
        .filter_map(|spot| Placed::new(spot, positions))
        .collect();
    // How many spots have each side.
    let mut sharing: BTreeMap<Edge, usize> = BTreeMap::new();
    for [(a, _), (b, _)] in placed.iter().flat_map(Placed::sides) {
        *sharing.entry(edge(a, b)).or_default() += 1;
    }
    let mut markings = Vec::new();
    for spot in &placed {
        markings.push(Marking::Spot {
            outline: spot.outline.clone(),
        });
        let lines = spot.lines(&mut sharing);
        markings.extend((!lines.is_empty()).then_some(Marking::SpotLines { lines }));
        markings.extend(spot.sign());
    }
    markings
}

pub(super) fn bay_markings(bays: &[Vec<i64>], positions: &HashMap<i64, [f64; 2]>) -> Vec<Marking> {
    bays.iter()
        .filter_map(|nodes| {
            let outline = outline(nodes, positions)?;
            Some(Marking::Bay { outline })
        })
        .collect()
}

pub(super) fn plaza_markings(plazas: &[Plaza], positions: &HashMap<i64, [f64; 2]>) -> Vec<Marking> {
    plazas
        .iter()
        .filter_map(|plaza| {
            Some(Marking::Plaza {
                surface: plaza.surface,
                outline: outline(&plaza.nodes, positions)?,
            })
        })
        .collect()
}
