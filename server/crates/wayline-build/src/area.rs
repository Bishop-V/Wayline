//! Administrative areas: countries, states, provinces, counties, cities and the like.

use serde::{Deserialize, Serialize};

use crate::{
    geometry::{Point, Polygon, Shape, double_area, pole_of_inaccessibility},
    lookup::{Bounds, bounds},
    osm::Feature,
    place::{aliases, display_name, wikidata},
};

/// One administrative area, as `areas.jsonl` holds it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Area {
    /// `osm:relation:123` or `osm:way:45`.
    pub id: String,
    /// The English name where there is one, otherwise the name.
    pub name: String,
    /// Every other name it goes by.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    /// OpenStreetMap's `admin_level`: 2 for a country, larger numbers for smaller areas. What
    /// each level means differs between countries.
    pub level: u8,
    /// Its Wikidata item.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wikidata: Option<String>,
    /// Where to put its label.
    pub point: Point,
    /// West, south, east and north edges.
    pub bounds: Bounds,
    /// Its outline: outer rings and their holes.
    pub polygons: Vec<Polygon>,
}

impl Area {
    /// Whether the tags mark an administrative boundary. The reader passes only these on.
    pub fn is_boundary(tags: &std::collections::BTreeMap<String, String>) -> bool {
        tags.get("boundary").map(String::as_str) == Some("administrative")
            && tags
                .get("admin_level")
                .and_then(|level| level.parse::<u8>().ok())
                .is_some()
    }

    /// The area an object makes, or `None` when it isn't an administrative boundary with an
    /// outline.
    pub fn from_feature(feature: &Feature) -> Option<Self> {
        if !Self::is_boundary(&feature.tags) {
            return None;
        }
        let Shape::Polygons(polygons) = &feature.shape else {
            return None;
        };
        let level = feature.tags.get("admin_level")?.parse().ok()?;
        let name = display_name(&feature.tags)?;
        let main = polygons.iter().max_by(|a, b| {
            let a = a.first().map_or(0.0, |ring| double_area(ring));
            let b = b.first().map_or(0.0, |ring| double_area(ring));
            a.total_cmp(&b)
        })?;
        let main_bounds = bounds(std::slice::from_ref(main));
        // A thousandth of the area's size is close enough for a label, and keeps the search
        // for a country's label point short.
        let precision = ((main_bounds[2] - main_bounds[0]).max(main_bounds[3] - main_bounds[1])
            / 1000.0)
            .max(0.000_001);
        let [lon, lat] = pole_of_inaccessibility(main, precision);
        Some(Self {
            id: format!("osm:{}:{}", feature.kind.as_str(), feature.id),
            aliases: aliases(&feature.tags, &name),
            name,
            level,
            wikidata: wikidata(&feature.tags),
            point: [round7(lon), round7(lat)],
            bounds: outward(bounds(polygons)),
            polygons: polygons.clone(),
        })
    }
}

/// Bounds to seven decimals, as OpenStreetMap stores positions, rounded outward so they
/// still hold every point.
fn outward([west, south, east, north]: Bounds) -> Bounds {
    // Reading a position can leave noise in the last bits; drop it before rounding outward,
    // so 36.900000000000006 is 36.9 and not 36.9000001.
    let scaled = |value: f64| (value * 1e9).round() / 100.0;
    [
        scaled(west).floor() / 1e7,
        scaled(south).floor() / 1e7,
        scaled(east).ceil() / 1e7,
        scaled(north).ceil() / 1e7,
    ]
}

fn round7(value: f64) -> f64 {
    (value * 1e7).round() / 1e7
}
