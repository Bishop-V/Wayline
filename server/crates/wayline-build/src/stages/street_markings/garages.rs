//! The entrances to parking garages, and which way the lane through each goes.

use std::collections::HashMap;

use super::Marking;

/// The roads that a car takes into a garage.
const DRIVEN: [&str; 7] = [
    "service",
    "residential",
    "unclassified",
    "tertiary",
    "secondary",
    "primary",
    "living_street",
];

/// The entrances of the extract, each with the nodes next to it on the lanes through it.
#[derive(Debug, Default)]
pub(super) struct Garages {
    nodes: HashMap<i64, Vec<i64>>,
}

impl Garages {
    /// Keeps a node that is an entrance to a garage, which a lot on the street's level is not.
    pub(super) fn read_node<'a>(&mut self, id: i64, tag: impl Fn(&str) -> Option<&'a str>) {
        if tag("amenity") == Some("parking_entrance")
            && matches!(tag("parking"), Some("underground" | "multi-storey"))
        {
            self.nodes.entry(id).or_default();
        }
    }

    /// Notes where a lane through an entrance goes next.
    pub(super) fn read_way(&mut self, highway: &str, ids: &[i64]) {
        if !DRIVEN.contains(&highway) {
            return;
        }
        for (at, id) in ids.iter().enumerate() {
            let Some(next) = self.nodes.get_mut(id) else {
                continue;
            };
            let before = at.checked_sub(1).and_then(|i| ids.get(i));
            for other in before.into_iter().chain(ids.get(at + 1)) {
                if next.len() < 2 && !next.contains(other) {
                    next.push(*other);
                }
            }
        }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// The nodes whose places the markings need.
    pub(super) fn wanted(&self) -> impl Iterator<Item = i64> + '_ {
        let next = self.nodes.values().flatten();
        self.nodes.keys().chain(next).copied()
    }

    /// The markings, in node order so the output is the same every time.
    pub(super) fn markings(&self, positions: &HashMap<i64, [f64; 2]>) -> Vec<Marking> {
        let mut ids: Vec<&i64> = self.nodes.keys().collect();
        ids.sort_unstable();
        ids.into_iter()
            .filter_map(|id| {
                let lane = self.nodes[id].iter();
                Some(Marking::Garage {
                    point: *positions.get(id)?,
                    lane: lane.filter_map(|id| positions.get(id).copied()).collect(),
                })
            })
            .collect()
    }
}
