//! The `places` stage: every named place in the extract, one JSON object a line.

use std::{
    fs::File,
    io::{BufWriter, Write as _},
    path::PathBuf,
};

use crate::{
    geometry::{Polygon, Shape, polygon_contains},
    osm::read_named,
    place::Place,
    stage::{Context, Stage, write_atomically},
};

/// The file this stage writes in the work folder.
pub const PLACES_FILE: &str = "places.jsonl";

/// Campuses smaller than this aren't campuses, so their buildings aren't marked.
const SMALLEST_CAMPUS_M2: i64 = 10_000;

/// Reads the extract and writes `places.jsonl`.
#[derive(Debug, Clone, Copy)]
pub struct Places;

impl Stage for Places {
    fn name(&self) -> &'static str {
        "places"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(PLACES_FILE)]
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let mut places = Vec::new();
        let mut campuses: Vec<Polygon> = Vec::new();
        let counts = read_named(&context.extract, |feature| {
            let Some(place) = Place::from_feature(&feature) else {
                return;
            };
            if ["college", "university"].contains(&place.kind.as_str())
                && place.area_m2.is_some_and(|area| area >= SMALLEST_CAMPUS_M2)
                && let Shape::Polygons(polygons) = feature.shape
            {
                campuses.extend(polygons);
            }
            places.push(place);
        })?;
        mark_campus_buildings(&mut places, &campuses);
        // The same object can't be read twice, but sorting keeps the file stable between runs.
        places.sort_by(|a, b| a.id.cmp(&b.id));

        write_atomically(&context.work_file(PLACES_FILE), |path| {
            let mut out = BufWriter::new(File::create(path)?);
            for place in &places {
                serde_json::to_writer(&mut out, place)?;
                out.write_all(b"\n")?;
            }
            out.flush()?;
            Ok(())
        })?;
        tracing::info!(
            places = places.len(),
            nodes = counts.nodes,
            ways = counts.ways,
            relations = counts.relations,
            incomplete = counts.incomplete,
            "places read"
        );
        Ok(())
    }
}

/// Marks buildings and car parks inside a college or university campus, so search can tell a
/// campus building from one in town.
fn mark_campus_buildings(places: &mut [Place], campuses: &[Polygon]) {
    if campuses.is_empty() {
        return;
    }
    let boxes: Vec<[f64; 4]> = campuses.iter().map(bounds).collect();
    for place in places
        .iter_mut()
        .filter(|place| ["building", "parking"].contains(&place.kind.as_str()))
    {
        let [lon, lat] = place.point;
        place.campus = campuses
            .iter()
            .zip(&boxes)
            .any(|(polygon, [west, south, east, north])| {
                lon >= *west
                    && lon <= *east
                    && lat >= *south
                    && lat <= *north
                    && polygon_contains(polygon, place.point)
            });
    }
}

fn bounds(polygon: &Polygon) -> [f64; 4] {
    let mut bounds = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
    for &[lon, lat] in polygon.first().into_iter().flatten() {
        bounds = [
            bounds[0].min(lon),
            bounds[1].min(lat),
            bounds[2].max(lon),
            bounds[3].max(lat),
        ];
    }
    bounds
}
