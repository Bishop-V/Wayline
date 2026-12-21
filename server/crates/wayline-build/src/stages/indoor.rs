//! The `indoor` stage: the rooms, areas and corridors mapped inside buildings, with the floors
//! they are on, for the web map's indoor floors.
//!
//! It follows the indoor part of `scripts/prepare-places.mjs`, which it replaces: every closed way
//! or multipolygon tagged `indoor=room`, `indoor=area` or `indoor=corridor` that names its floors
//! in `level` or `repeat_on` becomes a feature with its levels, its kind, its name (a room's `ref`
//! when it has no name) and, when named, a point to label it.

use std::{fs, path::PathBuf};

use crate::{
    geometry::{Shape, label_point},
    osm::read_where,
    stage::{Context, Stage, write_atomically},
};

/// The file this stage writes, inside the work folder; served beside the web app at
/// `/maps/indoor.geojson`.
pub const INDOOR_FILE: &str = "site/maps/indoor.geojson";

const INDOOR_KINDS: [&str; 3] = ["room", "area", "corridor"];

/// The floors a `level` or `repeat_on` value names, in order: single floors and ranges such as
/// `0-3`, each list item at most 100 floors long and within a thousand of the ground.
pub fn indoor_levels(value: &str) -> Vec<f64> {
    let mut levels: Vec<f64> = Vec::new();
    let mut add = |level: f64| {
        if !levels.contains(&level) {
            levels.push(level);
        }
    };
    for token in value.split([';', ',']) {
        let Some((first, last)) = level_range(token.trim()) else {
            continue;
        };
        let (start, end) = (first.min(last), first.max(last));
        if start < -1000.0 || end > 1000.0 || end - start > 100.0 {
            continue;
        }
        let mut level = start;
        while level <= end {
            add(level);
            level += 1.0;
        }
        add(end);
    }
    levels.sort_by(f64::total_cmp);
    levels
}

/// A level or a range of levels, as the script's pattern reads one: a number, or two numbers with
/// a `-` between them.
fn level_range(token: &str) -> Option<(f64, f64)> {
    let number = |text: &str| -> Option<f64> {
        let digits = text.strip_prefix('-').unwrap_or(text);
        let (whole, fraction) = match digits.split_once('.') {
            Some((whole, fraction)) => (whole, Some(fraction)),
            None => (digits, None),
        };
        let plain = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
        (plain(whole) && fraction.is_none_or(plain)).then(|| text.parse().ok())?
    };
    if let Some(value) = number(token) {
        return Some((value, value));
    }
    // The first number may be negative, so look for the separating `-` after its first character.
    let split = token
        .char_indices()
        .skip(1)
        .find(|(_, c)| *c == '-')
        .map(|(at, _)| at)?;
    let first = number(token[..split].trim_end())?;
    let rest = token[split + 1..].trim_start();
    Some((first, number(rest)?))
}

/// A number as JavaScript's JSON writes it.
fn number(value: f64) -> String {
    if value == 0.0 {
        "0".to_owned()
    } else {
        format!("{value}")
    }
}

/// A coordinate from the extract, at the seven decimals it is stored with.
fn coordinate(value: f64) -> String {
    number((value * 1e7).round() / 1e7)
}

fn ring_json(ring: &[[f64; 2]]) -> String {
    let points: Vec<String> = ring
        .iter()
        .map(|[x, y]| format!("[{},{}]", coordinate(*x), coordinate(*y)))
        .collect();
    format!("[{}]", points.join(","))
}

/// Builds the indoor spaces.
#[derive(Debug, Clone, Copy)]
pub struct Indoor;

impl Stage for Indoor {
    fn name(&self) -> &'static str {
        "indoor"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(INDOOR_FILE)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let mut features = Vec::new();
        read_where(
            &context.extract,
            |tags| {
                tags.get("indoor")
                    .is_some_and(|kind| INDOOR_KINDS.contains(&kind.as_str()))
            },
            |feature| {
                let Shape::Polygons(polygons) = &feature.shape else {
                    return;
                };
                let tag = |key: &str| feature.tags.get(key).map(String::as_str);
                let kind = tag("indoor").unwrap_or_default();
                let mut levels = indoor_levels(tag("level").unwrap_or_default());
                for level in indoor_levels(tag("repeat_on").unwrap_or_default()) {
                    if !levels.contains(&level) {
                        levels.push(level);
                    }
                }
                if levels.is_empty() || polygons.is_empty() {
                    return;
                }
                let mut bbox = [
                    f64::INFINITY,
                    f64::INFINITY,
                    f64::NEG_INFINITY,
                    f64::NEG_INFINITY,
                ];
                for polygon in polygons {
                    for &[lon, lat] in polygon.first().into_iter().flatten() {
                        bbox = [
                            bbox[0].min(lon),
                            bbox[1].min(lat),
                            bbox[2].max(lon),
                            bbox[3].max(lat),
                        ];
                    }
                }
                let name = tag("name:en")
                    .filter(|name| !name.is_empty())
                    .or(tag("name").filter(|name| !name.is_empty()))
                    .or(if kind == "room" {
                        tag("ref").filter(|r| !r.is_empty())
                    } else {
                        None
                    });
                let geometry = if polygons.len() == 1 {
                    let rings: Vec<String> =
                        polygons[0].iter().map(|ring| ring_json(ring)).collect();
                    format!(
                        r#"{{"type":"Polygon","coordinates":[{}]}}"#,
                        rings.join(",")
                    )
                } else {
                    let list: Vec<String> = polygons
                        .iter()
                        .map(|polygon| {
                            let rings: Vec<String> =
                                polygon.iter().map(|ring| ring_json(ring)).collect();
                            format!("[{}]", rings.join(","))
                        })
                        .collect();
                    format!(
                        r#"{{"type":"MultiPolygon","coordinates":[{}]}}"#,
                        list.join(",")
                    )
                };
                let mut properties = vec![
                    format!(r#""osm":"{}/{}""#, feature.kind.as_str(), feature.id),
                    format!(
                        r#""levels":[{}]"#,
                        levels
                            .iter()
                            .map(|level| number(*level))
                            .collect::<Vec<_>>()
                            .join(",")
                    ),
                    format!(
                        r#""kind":{}"#,
                        serde_json::to_string(kind).unwrap_or_default()
                    ),
                ];
                if let Some(name) = name {
                    properties.push(format!(
                        r#""name":{}"#,
                        serde_json::to_string(name).unwrap_or_default()
                    ));
                    if let Some([x, y]) = label_point(&feature.shape) {
                        properties.push(format!(r#""label":[{},{}]"#, number(x), number(y)));
                    }
                }
                features.push(format!(
                    r#"{{"type":"Feature","geometry":{geometry},"bbox":[{}],"properties":{{{}}}}}"#,
                    bbox.iter()
                        .map(|value| coordinate(*value))
                        .collect::<Vec<_>>()
                        .join(","),
                    properties.join(",")
                ));
            },
        )?;
        let count = features.len();
        write_atomically(&context.work_file(INDOOR_FILE), |part| {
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
        tracing::info!(spaces = count, "prepared indoor spaces");
        Ok(())
    }
}
