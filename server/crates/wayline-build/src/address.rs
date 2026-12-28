//! Address points: house numbers on nodes, buildings and other areas, named or not.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use wayline_places::tags::street_names;

use crate::{
    geometry::{Point, label_point},
    osm::Feature,
};

/// One address, as `addresses.jsonl` holds it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Address {
    /// `osm:node:123` or `osm:way:45`, or one that starts with [`wayline_search::ESTIMATED_ID`]
    /// for a number worked out from the houses beside it.
    pub id: String,
    /// The house number as written, such as `12`, `12a` or `12-14`.
    pub house_number: String,
    /// The street. Some places number houses by a place or hamlet instead, and then this is
    /// empty and `place` is set.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub street: String,
    /// The street's other names, where it has more than one. Searches find the address by them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub other_streets: Vec<String>,
    /// The place or hamlet that numbers houses where there are no street names.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
    /// A flat or suite inside the building.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    /// The postcode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub postcode: Option<String>,
    /// The city as the address gives it. The administrative areas say where it really is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub city: Option<String>,
    /// Longitude and latitude, to seven decimals.
    pub point: Point,
}

impl Address {
    /// Whether the tags hold an address: a house number with a street or a place.
    pub fn has_address(tags: &BTreeMap<String, String>) -> bool {
        let filled = |key: &str| tags.get(key).is_some_and(|value| !value.trim().is_empty());
        filled("addr:housenumber") && (street_names(tags).next().is_some() || filled("addr:place"))
    }

    /// The address an object carries, or `None` when it has none.
    pub fn from_feature(feature: &Feature) -> Option<Self> {
        if !Self::has_address(&feature.tags) {
            return None;
        }
        let tag = |key: &str| {
            feature
                .tags
                .get(key)
                .map(|value| value.trim())
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
        };
        let mut streets = street_names(&feature.tags).map(str::to_owned);
        let [lon, lat] = label_point(&feature.shape)?;
        Some(Self {
            id: format!("osm:{}:{}", feature.kind.as_str(), feature.id),
            house_number: tag("addr:housenumber")?,
            street: streets.next().unwrap_or_default(),
            other_streets: streets.collect(),
            place: tag("addr:place"),
            unit: tag("addr:unit"),
            postcode: tag("addr:postcode"),
            city: tag("addr:city"),
            point: [round7(lon), round7(lat)],
        })
    }
}

/// Seven decimals: about a centimetre.
pub(crate) fn round7(value: f64) -> f64 {
    (value * 1e7).round() / 1e7
}
