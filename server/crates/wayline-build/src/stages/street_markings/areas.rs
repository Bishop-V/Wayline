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

/// The spot a way outlines. One in a garage, under the ground or on a roof is no part of the street.
pub(super) fn spot<'a>(nodes: &[i64], tag: impl Fn(&str) -> Option<&'a str>) -> Option<Spot> {
    if tag("amenity") != Some("parking_space") || !closed(nodes) {
        return None;
    }
    let yes = |key: &str| tag(key).is_some_and(|value| value != "no");
    let elsewhere = yes("indoor")
        || yes("tunnel")
        || tag("location") == Some("underground")
        || matches!(
            tag("parking"),
            Some("underground" | "multi-storey" | "rooftop" | "carport" | "sheds")
        )
        || ["layer", "level"]
            .into_iter()
            .any(|key| tag(key).is_some_and(|value| value != "0"));
    let permit = |key: &str| matches!(tag(key), Some("designated" | "only" | "official"));
    let accessible = tag("parking_space") == Some("disabled")
        || permit("disabled")
        || permit("access:disabled")
        || tag("capacity:disabled").is_some_and(|value| !matches!(value, "no" | "0"));
    (!elsewhere).then(|| Spot {
        nodes: nodes.to_vec(),
        accessible,
    })
}

/// The paved area a way outlines, where it says what it is made of.
pub(super) fn plaza<'a>(nodes: &[i64], tag: impl Fn(&str) -> Option<&'a str>) -> Option<Plaza> {
    let square = matches!(tag("highway"), Some("pedestrian" | "footway"))
        || tag("area:highway") == Some("pedestrian");
    let area = tag("area") == Some("yes") || tag("area:highway").is_some();
    let hidden = ["bridge", "tunnel", "covered", "indoor"]
        .into_iter()
        .any(|key| tag(key).is_some_and(|value| value != "no"));
    if !square || !area || hidden || !closed(nodes) {
        return None;
    }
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

/// A spot once its nodes have places.
struct Placed<'a> {
    spot: &'a Spot,
    projection: Projection,
    outline: Vec<[f64; 2]>,
    corners: Vec<(i64, [f64; 2])>,
}

impl<'a> Placed<'a> {
    fn new(spot: &'a Spot, positions: &HashMap<i64, [f64; 2]>) -> Option<Self> {
        let outline = outline(&spot.nodes, positions)?;
        let projection = Projection::new(outline[0]);
        let places: Vec<[f64; 2]> = outline.iter().map(|point| projection.to(*point)).collect();
        let corners = corners(&spot.nodes, &places);
        (corners.len() >= 3).then_some(Self {
            spot,
            projection,
            outline,
            corners,
        })
    }

    /// Each side, from corner to corner.
    fn sides(&self) -> impl Iterator<Item = [(i64, [f64; 2]); 2]> + '_ {
        let count = self.corners.len();
        (0..count).map(move |i| [self.corners[i], self.corners[(i + 1) % count]])
    }

    /// Whether the sides run along the car (the first and third, or else the second and fourth).
    /// Nothing for a shape that isn't a spot's four corners.
    fn first_is_long(&self) -> Option<bool> {
        let lengths: Vec<f64> = self
            .sides()
            .map(|[(_, a), (_, b)]| (b[0] - a[0]).hypot(b[1] - a[1]))
            .collect();
        match lengths[..] {
            [a, b, c, d] => Some(a + c >= b + d),
            _ => None,
        }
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
    for spot in &placed {
        for [(a, _), (b, _)] in spot.sides() {
            *sharing.entry(edge(a, b)).or_default() += 1;
        }
    }
    let mut markings = Vec::new();
    for spot in &placed {
        markings.push(Marking::Spot {
            outline: spot.outline.clone(),
        });
        let first_is_long = spot.first_is_long();
        let mut lines = Vec::new();
        let mut along = None;
        for (i, [(a, from), (b, to)]) in spot.sides().enumerate() {
            let long = first_is_long.is_none_or(|first| first == (i % 2 == 0));
            if long && along.is_none() {
                along = Some([to[0] - from[0], to[1] - from[1]]);
            }
            // Nothing is left of a side once a spot has drawn it.
            let count = sharing.insert(edge(a, b), 0).unwrap_or(0);
            if count > 1 || (long && count == 1) {
                lines.push(vec![spot.projection.from(from), spot.projection.from(to)]);
            }
        }
        if !lines.is_empty() {
            markings.push(Marking::SpotLines { lines });
        }
        if let (true, Some([x, y])) = (spot.spot.accessible, along) {
            #[allow(clippy::cast_precision_loss, reason = "a few corners")]
            let count = spot.corners.len() as f64;
            let middle = spot
                .corners
                .iter()
                .fold([0.0, 0.0], |[sx, sy], (_, [x, y])| {
                    [sx + x / count, sy + y / count]
                });
            // Clockwise from north. The sign is square, so it lines up with the spot at each quarter
            // turn, and takes the one nearest to upright.
            let turn = x.atan2(y).to_degrees();
            let turn = turn - (turn / 90.0).round() * 90.0;
            markings.push(Marking::AccessibleSpot {
                point: spot.projection.from(middle),
                #[allow(
                    clippy::cast_possible_truncation,
                    reason = "within half a quarter turn"
                )]
                turn: turn.round() as i32,
            });
        }
    }
    markings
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
