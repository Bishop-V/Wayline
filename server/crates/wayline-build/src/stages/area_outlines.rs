//! The `area-outlines` stage: the outlines of cities, towns, villages and neighbourhoods, for the
//! web app's selected-area outline, its "in this neighbourhood" lines and its list of nearby
//! neighbourhoods.
//!
//! The Node build made the same file (`areas.geojson`) with Osmium, cut to one region. This stage
//! reads the whole extract with no Osmium. Each feature's place gets its OpenStreetMap id, since
//! the region's label list that the Node build matched names against isn't part of a data release.

use std::{fs, path::PathBuf};

use crate::{
    geometry::{Polygon, Shape, label_point},
    osm::read_matching,
    stage::{Context, Stage, write_atomically},
};

/// The file this stage writes, inside the work folder; served beside the web app at
/// `/maps/areas.geojson`, the name the web app asks for.
pub const AREA_OUTLINES_FILE: &str = "site/maps/areas.geojson";

const NEIGHBOURHOODS: [&str; 4] = ["suburb", "neighbourhood", "quarter", "macrohood"];
const LOCALITIES: [&str; 3] = ["city", "town", "village"];
const NEIGHBOURHOOD_LEVELS: [&str; 2] = ["10", "11"];
const LOCALITY_LEVELS: [&str; 2] = ["6", "8"];

/// Whether an area is a neighbourhood or a city, town or village, from its tags. `None` for
/// every other area.
pub fn area_kind(tags: &std::collections::BTreeMap<String, String>) -> Option<&'static str> {
    let tag = |key: &str| tags.get(key).map(String::as_str);
    let place = tag("place").unwrap_or_default();
    let administrative = tag("boundary") == Some("administrative");
    let level = tag("admin_level").unwrap_or_default();
    if NEIGHBOURHOODS.contains(&place) || (administrative && NEIGHBOURHOOD_LEVELS.contains(&level))
    {
        Some("neighbourhood")
    } else if LOCALITIES.contains(&place) || (administrative && LOCALITY_LEVELS.contains(&level)) {
        Some("locality")
    } else {
        None
    }
}

/// The name to show: the English name where there is one, without a leading "City of" or
/// "Town of".
pub fn area_name(tags: &std::collections::BTreeMap<String, String>) -> Option<String> {
    let name = tags
        .get("name:en")
        .filter(|name| !name.is_empty())
        .or_else(|| tags.get("name").filter(|name| !name.is_empty()))?;
    let name = ["city of ", "town of "]
        .iter()
        .find(|prefix| {
            name.get(..prefix.len())
                .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
        })
        .map_or(name.as_str(), |prefix| &name[prefix.len()..]);
    (!name.is_empty()).then(|| name.to_owned())
}

fn number(value: f64) -> String {
    if value == 0.0 {
        "0".to_owned()
    } else {
        format!("{value}")
    }
}

fn coordinate(value: f64) -> String {
    number((value * 1e6).round() / 1e6)
}

fn polygon_json(polygon: &Polygon) -> String {
    let rings: Vec<String> = polygon
        .iter()
        .map(|ring| {
            let points: Vec<String> = ring
                .iter()
                .map(|[x, y]| format!("[{},{}]", coordinate(*x), coordinate(*y)))
                .collect();
            format!("[{}]", points.join(","))
        })
        .collect();
    format!("[{}]", rings.join(","))
}

/// Builds the area outlines.
#[derive(Debug, Clone, Copy)]
pub struct AreaOutlines;

impl Stage for AreaOutlines {
    fn name(&self) -> &'static str {
        "area-outlines"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(AREA_OUTLINES_FILE)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let mut features = Vec::new();
        read_matching(
            &context.extract,
            |tags| area_kind(tags).is_some(),
            |feature| {
                let Shape::Polygons(polygons) = &feature.shape else {
                    return;
                };
                let (Some(kind), Some(name)) = (area_kind(&feature.tags), area_name(&feature.tags))
                else {
                    return;
                };
                if polygons.is_empty() {
                    return;
                }
                let mut bbox = [
                    f64::INFINITY,
                    f64::INFINITY,
                    f64::NEG_INFINITY,
                    f64::NEG_INFINITY,
                ];
                for &[lon, lat] in polygons.iter().flatten().flatten() {
                    bbox = [
                        bbox[0].min(lon),
                        bbox[1].min(lat),
                        bbox[2].max(lon),
                        bbox[3].max(lat),
                    ];
                }
                let Some([x, y]) = label_point(&feature.shape) else {
                    return;
                };
                let osm = format!("{}/{}", feature.kind.as_str(), feature.id);
                let mut place = vec![
                    format!(
                        r#""id":{}"#,
                        serde_json::to_string(&format!("osm:{osm}")).unwrap_or_default()
                    ),
                    format!(
                        r#""name":{}"#,
                        serde_json::to_string(&name).unwrap_or_default()
                    ),
                    format!(r#""kind":"{kind}""#),
                    format!(r#""point":[{},{}]"#, coordinate(x), coordinate(y)),
                    format!(r#""osm":"{osm}""#),
                ];
                if let Some(wikidata) = feature.tags.get("wikidata").filter(|id| !id.is_empty()) {
                    place.push(format!(
                        r#""wikidata":{}"#,
                        serde_json::to_string(wikidata).unwrap_or_default()
                    ));
                }
                let geometry = if let [polygon] = polygons.as_slice() {
                    format!(
                        r#"{{"type":"Polygon","coordinates":{}}}"#,
                        polygon_json(polygon)
                    )
                } else {
                    let list: Vec<String> = polygons.iter().map(polygon_json).collect();
                    format!(
                        r#"{{"type":"MultiPolygon","coordinates":[{}]}}"#,
                        list.join(",")
                    )
                };
                features.push(format!(
                    r#"{{"type":"Feature","bbox":[{}],"properties":{{"osm":"{osm}","place":{{{}}}}},"geometry":{geometry}}}"#,
                    bbox.iter()
                        .map(|value| coordinate(*value))
                        .collect::<Vec<_>>()
                        .join(","),
                    place.join(",")
                ));
            },
        )?;
        let count = features.len();
        write_atomically(&context.work_file(AREA_OUTLINES_FILE), |part| {
            if let Some(folder) = part.parent() {
                fs::create_dir_all(folder)?;
            }
            fs::write(
                part,
                format!(
                    r#"{{"type":"FeatureCollection","features":[{}]}}"#,
                    features.join(",")
                ) + "\n",
            )?;
            Ok(())
        })?;
        tracing::info!(areas = count, "prepared area outlines");
        Ok(())
    }
}
