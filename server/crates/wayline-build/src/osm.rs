//! Reads the named objects of an OpenStreetMap extract with their shapes.
//!
//! Nodes become points. Closed ways and multipolygon or boundary relations become polygons,
//! assembled from their member ways. Open ways are left out, as the Node place script leaves
//! them out. A PBF file lists nodes, then ways, then relations, so a shape needs up to three
//! passes: the named objects, the ways of the named relations, then the nodes of every way
//! kept. Only the coordinates that a kept shape uses are held in memory.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};

use anyhow::Context as _;
use osmpbf::{BlobDecode, BlobReader, Element, ElementReader, RelMemberType};

use crate::geometry::{Point, Polygon, Ring, Shape, ring_contains};

/// What kind of object a feature came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ObjectKind {
    /// A node.
    Node,
    /// A way.
    Way,
    /// A relation.
    Relation,
}

impl ObjectKind {
    /// The word OpenStreetMap uses: `node`, `way` or `relation`.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Node => "node",
            Self::Way => "way",
            Self::Relation => "relation",
        }
    }
}

/// One named object with its tags and shape.
#[derive(Debug, Clone)]
pub struct Feature {
    /// Node, way or relation.
    pub kind: ObjectKind,
    /// The object's id.
    pub id: i64,
    /// Every tag.
    pub tags: BTreeMap<String, String>,
    /// When it was last changed, in milliseconds since 1970, when the extract says.
    pub timestamp: Option<i64>,
    /// Its point or polygons.
    pub shape: Shape,
}

/// What a read found, for the build log.
#[derive(Debug, Default, Clone, Copy)]
pub struct ReadCounts {
    /// Named nodes.
    pub nodes: usize,
    /// Named closed ways.
    pub ways: usize,
    /// Named multipolygon and boundary relations with a complete outline.
    pub relations: usize,
    /// Named ways and relations left out because the extract lacks some of their outline.
    pub incomplete: usize,
}

struct Pending {
    id: i64,
    tags: BTreeMap<String, String>,
    timestamp: Option<i64>,
}

struct PendingRelation {
    pending: Pending,
    members: Vec<(i64, bool)>,
}

/// Calls `visit` with every object that has a `name` or `name:en` tag and a shape.
pub fn read_named(path: &Path, visit: impl FnMut(Feature)) -> anyhow::Result<ReadCounts> {
    read_matching(path, |_| true, visit)
}

/// Like [`read_named`], but only for named objects whose tags pass `keep`. Objects left out
/// cost no memory, so a stage that needs a few kinds of object reads only those.
pub fn read_matching(
    path: &Path,
    keep: impl Fn(&BTreeMap<String, String>) -> bool,
    visit: impl FnMut(Feature),
) -> anyhow::Result<ReadCounts> {
    read_where(
        path,
        |tags| (tags.contains_key("name") || tags.contains_key("name:en")) && keep(tags),
        visit,
    )
}

/// Calls `visit` with every tagged object whose tags pass `keep`, named or not, such as the
/// unnamed houses that carry an address.
pub fn read_where(
    path: &Path,
    keep: impl Fn(&BTreeMap<String, String>) -> bool,
    mut visit: impl FnMut(Feature),
) -> anyhow::Result<ReadCounts> {
    let kept = |tags: Option<BTreeMap<String, String>>| tags.filter(|tags| keep(tags));
    let mut counts = ReadCounts::default();
    let mut ways: Vec<(Pending, Vec<i64>)> = Vec::new();
    let mut relations: Vec<PendingRelation> = Vec::new();

    reader(path)?
        .for_each(|element| match element {
            Element::Node(node) => {
                if let Some(tags) = kept(tagged(node.tags())) {
                    counts.nodes += 1;
                    visit(Feature {
                        kind: ObjectKind::Node,
                        id: node.id(),
                        tags,
                        timestamp: node.info().milli_timestamp(),
                        shape: Shape::Point([node.lon(), node.lat()]),
                    });
                }
            }
            Element::DenseNode(node) => {
                if let Some(tags) = kept(tagged(node.tags())) {
                    counts.nodes += 1;
                    visit(Feature {
                        kind: ObjectKind::Node,
                        id: node.id(),
                        tags,
                        timestamp: node.info().map(|info| info.milli_timestamp()),
                        shape: Shape::Point([node.lon(), node.lat()]),
                    });
                }
            }
            Element::Way(way) => {
                let refs: Vec<i64> = way.refs().collect();
                let closed = refs.len() >= 4 && refs.first() == refs.last();
                if !closed {
                    return;
                }
                if let Some(tags) = kept(tagged(way.tags())) {
                    if tags.get("area").map(String::as_str) == Some("no") {
                        return;
                    }
                    ways.push((
                        Pending {
                            id: way.id(),
                            tags,
                            timestamp: way.info().milli_timestamp(),
                        },
                        refs,
                    ));
                }
            }
            Element::Relation(relation) => {
                let Some(tags) = kept(tagged(relation.tags())) else {
                    return;
                };
                if !matches!(
                    tags.get("type").map(String::as_str),
                    Some("multipolygon" | "boundary")
                ) {
                    return;
                }
                let members = relation
                    .members()
                    .filter(|member| member.member_type == RelMemberType::Way)
                    .map(|member| (member.member_id, member.role().unwrap_or("") == "inner"))
                    .collect();
                relations.push(PendingRelation {
                    pending: Pending {
                        id: relation.id(),
                        tags,
                        timestamp: relation.info().milli_timestamp(),
                    },
                    members,
                });
            }
        })
        .context("reading the extract")?;

    // Second pass: the outlines of the named relations.
    let wanted_ways: HashSet<i64> = relations
        .iter()
        .flat_map(|relation| relation.members.iter().map(|(id, _)| *id))
        .collect();
    let mut member_ways: HashMap<i64, Vec<i64>> = HashMap::new();
    if !wanted_ways.is_empty() {
        reader(path)?
            .for_each(|element| {
                if let Element::Way(way) = element
                    && wanted_ways.contains(&way.id())
                {
                    member_ways.insert(way.id(), way.refs().collect());
                }
            })
            .context("reading the extract's relation outlines")?;
    }

    // Third pass: the coordinates of every node those outlines use.
    let wanted_nodes: HashSet<i64> = ways
        .iter()
        .flat_map(|(_, refs)| refs.iter().copied())
        .chain(member_ways.values().flatten().copied())
        .collect();
    let mut coordinates: HashMap<i64, Point> = HashMap::with_capacity(wanted_nodes.len());
    if !wanted_nodes.is_empty() {
        reader(path)?
            .for_each(|element| match element {
                Element::Node(node) if wanted_nodes.contains(&node.id()) => {
                    coordinates.insert(node.id(), [node.lon(), node.lat()]);
                }
                Element::DenseNode(node) if wanted_nodes.contains(&node.id()) => {
                    coordinates.insert(node.id(), [node.lon(), node.lat()]);
                }
                _ => {}
            })
            .context("reading the extract's nodes")?;
    }

    for (pending, refs) in ways {
        match ring(&refs, &coordinates) {
            Some(ring) => {
                counts.ways += 1;
                visit(feature(ObjectKind::Way, pending, vec![vec![ring]]));
            }
            None => counts.incomplete += 1,
        }
    }
    for relation in relations {
        match multipolygon(&relation.members, &member_ways, &coordinates) {
            Some(polygons) => {
                counts.relations += 1;
                visit(feature(ObjectKind::Relation, relation.pending, polygons));
            }
            None => counts.incomplete += 1,
        }
    }
    Ok(counts)
}

/// The day of the data in an extract, as `YYYY-MM-DD`, when its header says.
pub fn extract_date(path: &Path) -> anyhow::Result<Option<String>> {
    let first = BlobReader::from_path(path)
        .with_context(|| format!("opening {}", path.display()))?
        .next();
    let Some(blob) = first else { return Ok(None) };
    let blob = blob.with_context(|| format!("reading {}", path.display()))?;
    let BlobDecode::OsmHeader(header) = blob.decode()? else {
        return Ok(None);
    };
    Ok(header
        .osmosis_replication_timestamp()
        .and_then(|seconds| chrono::DateTime::from_timestamp(seconds, 0))
        .map(|time| time.format("%Y-%m-%d").to_string()))
}

fn reader(path: &Path) -> anyhow::Result<ElementReader<std::io::BufReader<std::fs::File>>> {
    ElementReader::from_path(path).with_context(|| format!("opening {}", path.display()))
}

/// The object's tags, or `None` when it has none, as most nodes don't.
fn tagged<'a>(
    mut tags: impl Iterator<Item = (&'a str, &'a str)>,
) -> Option<BTreeMap<String, String>> {
    let (key, value) = tags.next()?;
    let mut all = BTreeMap::from([(key.to_owned(), value.to_owned())]);
    all.extend(tags.map(|(key, value)| (key.to_owned(), value.to_owned())));
    Some(all)
}

fn feature(kind: ObjectKind, pending: Pending, polygons: Vec<Polygon>) -> Feature {
    Feature {
        kind,
        id: pending.id,
        tags: pending.tags,
        timestamp: pending.timestamp,
        shape: Shape::Polygons(polygons),
    }
}

fn ring(refs: &[i64], coordinates: &HashMap<i64, Point>) -> Option<Ring> {
    refs.iter().map(|id| coordinates.get(id).copied()).collect()
}

/// Joins a relation's member ways end to end into closed rings, then puts each inner ring in
/// the outer ring that holds it. A relation whose outer outline isn't whole, with a way or a
/// node missing or a piece that doesn't close, has no shape: the rings that did close would
/// stand for only a part of it. An inner ring that isn't whole is left out.
fn multipolygon(
    members: &[(i64, bool)],
    ways: &HashMap<i64, Vec<i64>>,
    coordinates: &HashMap<i64, Point>,
) -> Option<Vec<Polygon>> {
    let mut outers = Vec::new();
    let mut inners = Vec::new();
    for inner in [false, true] {
        let mut whole = true;
        let mut pieces: Vec<Vec<i64>> = Vec::new();
        for (id, _) in members.iter().filter(|(_, is_inner)| *is_inner == inner) {
            match ways.get(id) {
                Some(refs) if refs.len() >= 2 => pieces.push(refs.clone()),
                _ => whole = false,
            }
        }
        let segments =
            |pieces: &[Vec<i64>]| pieces.iter().map(|refs| refs.len() - 1).sum::<usize>();
        let given = segments(&pieces);
        let rings = join_rings(pieces);
        // A piece that didn't close took its segments with it.
        whole &= segments(&rings) == given;
        for refs in rings {
            match ring(&refs, coordinates) {
                Some(ring) if inner => inners.push(ring),
                Some(ring) => outers.push(ring),
                None => whole = false,
            }
        }
        if !inner && !whole {
            return None;
        }
    }
    if outers.is_empty() {
        return None;
    }
    let mut polygons: Vec<Polygon> = outers.into_iter().map(|outer| vec![outer]).collect();
    for inner in inners {
        let Some(&first) = inner.first() else {
            continue;
        };
        if let Some(polygon) = polygons
            .iter_mut()
            .find(|polygon| ring_contains(&polygon[0], first))
        {
            polygon.push(inner);
        }
    }
    Some(polygons)
}

fn join_rings(mut pieces: Vec<Vec<i64>>) -> Vec<Vec<i64>> {
    let mut rings = Vec::new();
    while let Some(mut ring) = pieces.pop() {
        while let (Some(&start), Some(&end)) = (ring.first(), ring.last()) {
            if start == end && ring.len() >= 4 {
                rings.push(ring);
                break;
            }
            let Some(index) = pieces
                .iter()
                .position(|piece| piece.first() == Some(&end) || piece.last() == Some(&end))
            else {
                break;
            };
            let mut next = pieces.swap_remove(index);
            if next.first() != Some(&end) {
                next.reverse();
            }
            ring.extend(next.into_iter().skip(1));
        }
    }
    rings
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::{join_rings, multipolygon};

    #[test]
    fn an_outline_with_a_missing_piece_has_no_shape() {
        // Two islands: one closed way, and one made of two halves.
        let ways = HashMap::from([
            (1, vec![1, 2, 3, 1]),
            (2, vec![4, 5, 6]),
            (3, vec![6, 7, 4]),
        ]);
        let coordinates: HashMap<i64, [f64; 2]> = (1..=7)
            .map(|id| (id, [id as f64, (id * id) as f64]))
            .collect();
        let outer = |ids: &[i64]| ids.iter().map(|&id| (id, false)).collect::<Vec<_>>();
        let polygons = |members: &[(i64, bool)]| multipolygon(members, &ways, &coordinates);

        assert_eq!(
            polygons(&outer(&[1, 2, 3])).map(|found| found.len()),
            Some(2)
        );
        // The second half isn't in the extract, or isn't listed, so that island is open.
        assert!(polygons(&outer(&[1, 2, 9])).is_none());
        assert!(polygons(&outer(&[1, 2])).is_none());
        // A hole that isn't whole is left out, and the rest stands.
        let mut with_hole = outer(&[1]);
        with_hole.push((2, true));
        assert_eq!(polygons(&with_hole).map(|found| found.len()), Some(1));
    }

    #[test]
    fn pieces_join_end_to_end_in_either_direction() {
        let rings = join_rings(vec![vec![1, 2, 3], vec![1, 4, 3]]);
        assert_eq!(rings, vec![vec![1, 4, 3, 2, 1]]);
    }

    #[test]
    fn an_unclosed_outline_makes_no_ring() {
        assert!(join_rings(vec![vec![1, 2, 3], vec![3, 4]]).is_empty());
    }
}
