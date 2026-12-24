//! The `basemap` stage: the map the web app draws, cut out of a larger PMTiles archive such as
//! Protomaps' daily world build.
//!
//! It runs the `pmtiles` program from `PATH` (`pmtiles extract`, then `pmtiles verify`), which
//! reads only the parts of the source it needs, so a continent comes from the world build
//! without downloading all of it. The area is the union of GeoJSON outlines, a box, or the
//! whole source. The stage runs only when its settings change: its one input is a file holding
//! them, written before the runner looks.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::Context as _;
use serde::{Deserialize, Serialize};

use crate::{
    fetch::download_small,
    stage::{Context, RemoveFileOnDrop, Stage, write_atomically},
    tiles::{check_pmtiles_complete, read_pmtiles_header},
};

/// Where the basemap goes inside the work folder: served beside the web app at
/// `maps/basemap/<archive>`. The stage owns this folder and empties it before each cut.
pub const BASEMAP_FOLDER: &str = "site/maps/basemap";
/// The settings the archive was cut with, in the work folder.
const REQUEST_FILE: &str = "basemap.json";
/// The largest outline file accepted.
const OUTLINE_LIMIT: usize = 64 << 20;
/// Tolerance in degrees when comparing a PMTiles header's bounds to a target box.
const BOUNDS_TOLERANCE: f64 = 0.01;

/// What to cut, from the `[data.basemap]` settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BasemapPlan {
    /// The archive to cut from, an `https://` address or a file.
    pub source: String,
    /// The file name to write under `maps/`.
    pub archive: String,
    /// GeoJSON outlines of the area to keep.
    pub boundaries: Vec<String>,
    /// An outline on this machine to keep as well, such as that of the areas built.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<PathBuf>,
    /// Or a box: west, south, east, north.
    pub bbox: Option<[f64; 4]>,
    /// The highest zoom to keep.
    pub max_zoom: Option<u8>,
}

/// Cuts the basemap.
#[derive(Debug, Clone)]
pub struct Basemap {
    plan: BasemapPlan,
}

impl Basemap {
    /// A stage for these settings.
    pub fn new(plan: BasemapPlan) -> Self {
        Self { plan }
    }

    fn has_outlines(&self) -> bool {
        !self.plan.boundaries.is_empty() || self.plan.outline.is_some()
    }

    fn output(&self, context: &Context) -> PathBuf {
        context.work_file(BASEMAP_FOLDER).join(&self.plan.archive)
    }
}

fn is_local_source(source: &str) -> bool {
    !source.starts_with("https://") && !source.starts_with("http://")
}

impl Stage for Basemap {
    fn name(&self) -> &'static str {
        "basemap"
    }

    fn version(&self) -> u32 {
        1
    }

    fn prepare(&self, context: &Context) -> anyhow::Result<()> {
        let path = context.work_file(REQUEST_FILE);
        let text = serde_json::to_vec_pretty(&self.plan)?;
        // Written only when it changes, so its hash is read again only then.
        if fs::read(&path).ok().as_deref() != Some(text.as_slice()) {
            fs::create_dir_all(&context.work)?;
            write_atomically(&path, |part| {
                fs::write(part, &text)?;
                Ok(())
            })?;
        }
        Ok(())
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        let mut inputs = vec![context.work_file(REQUEST_FILE)];
        inputs.extend(self.plan.outline.clone());
        if is_local_source(&self.plan.source) {
            inputs.push(PathBuf::from(&self.plan.source));
        }
        inputs
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![self.output(context)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn tools(&self) -> &'static [&'static str] {
        if is_local_source(&self.plan.source) {
            &[]
        } else {
            &["pmtiles"]
        }
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let output = self.output(context);
        let folder = output.parent().context("the basemap has no folder")?;
        // An older basemap here was cut with other settings; a release keeps its own link to it.
        if folder.exists() {
            fs::remove_dir_all(folder).with_context(|| format!("removing {}", folder.display()))?;
        }
        fs::create_dir_all(folder).with_context(|| format!("creating {}", folder.display()))?;
        let mut part = output.as_os_str().to_owned();
        part.push(".part");
        let part = PathBuf::from(part);
        let _ = fs::remove_file(&part);
        let mut cleanup = RemoveFileOnDrop::new(part.clone());

        let mut downloaded_polygons = None;
        if is_local_source(&self.plan.source) {
            let source = Path::new(&self.plan.source);
            let header = read_pmtiles_header(source)?;
            let zoom_ok = self.plan.max_zoom.is_none_or(|max| header.max_zoom <= max);
            let area_ok = if self.has_outlines() {
                let polygons = self.fetch_boundaries()?;
                let fits = polygons_bbox(&polygons).is_some_and(|target| {
                    bounds_within(header.bounds, target) || bounds_covers(header.bounds, target)
                });
                downloaded_polygons = Some(polygons);
                fits
            } else if let Some(bbox) = self.plan.bbox {
                bounds_within(header.bounds, bbox) || bounds_covers(header.bounds, bbox)
            } else {
                true
            };
            if zoom_ok && area_ok {
                // `pmtiles` checks what it cuts; an archive used as it is gets checked here.
                check_pmtiles_complete(source)?;
                tracing::info!(
                    source = %source.display(),
                    min_zoom = header.min_zoom,
                    max_zoom = header.max_zoom,
                    "using the local basemap directly because it already covers or fits the requested area and zoom"
                );
                if fs::hard_link(source, &output).is_err() {
                    fs::copy(source, &part).with_context(|| {
                        format!("copying {} to {}", source.display(), part.display())
                    })?;
                    fs::File::open(&part)
                        .and_then(|file| file.sync_all())
                        .with_context(|| format!("flushing {}", part.display()))?;
                    fs::rename(&part, &output)
                        .with_context(|| format!("moving {} into place", output.display()))?;
                }
                cleanup.disarm();
                tracing::info!(
                    bytes = fs::metadata(&output).map(|meta| meta.len()).unwrap_or(0),
                    "linked the basemap"
                );
                return Ok(());
            }
        }

        let area = self.area(context, downloaded_polygons)?;
        cut_archive(&self.plan.source, &part, &area, self.plan.max_zoom)?;
        fs::rename(&part, &output)
            .with_context(|| format!("moving {} into place", output.display()))?;
        cleanup.disarm();
        tracing::info!(
            bytes = fs::metadata(&output).map(|meta| meta.len()).unwrap_or(0),
            "cut the basemap"
        );
        Ok(())
    }
}

impl Basemap {
    fn fetch_boundaries(&self) -> anyhow::Result<Vec<serde_json::Value>> {
        let mut polygons = Vec::new();
        if let Some(path) = &self.plan.outline {
            let body = fs::read(path).with_context(|| format!("reading {}", path.display()))?;
            polygons.extend(outline_polygons(&body)?);
        }
        for url in &self.plan.boundaries {
            let body = download_small(url, OUTLINE_LIMIT)?;
            polygons.extend(outline_polygons(&body).with_context(|| format!("reading {url}"))?);
        }
        Ok(polygons)
    }

    /// The `pmtiles extract` option for the area: a region file of the outlines, a box, or the
    /// whole world.
    fn area(
        &self,
        context: &Context,
        cached_polygons: Option<Vec<serde_json::Value>>,
    ) -> anyhow::Result<String> {
        if !self.has_outlines() {
            let [west, south, east, north] =
                self.plan.bbox.unwrap_or([-180.0, -85.0511, 180.0, 85.0511]);
            return Ok(format!("--bbox={west},{south},{east},{north}"));
        }
        let polygons = match cached_polygons {
            Some(polygons) => polygons,
            None => self.fetch_boundaries()?,
        };
        write_region(
            &context.work_file("basemap-region.geojson"),
            &serde_json::Value::Array(polygons),
        )
    }
}

/// Cuts `area`, a `pmtiles extract` option, out of an archive into `output`, and checks it.
pub(super) fn cut_archive(
    source: &str,
    output: &Path,
    area: &str,
    max_zoom: Option<u8>,
) -> anyhow::Result<()> {
    let mut extract = Command::new("pmtiles");
    extract.arg("extract").arg(source).arg(output).arg(area);
    if let Some(zoom) = max_zoom {
        extract.arg(format!("--maxzoom={zoom}"));
    }
    run(&mut extract, "pmtiles extract")?;
    run(
        Command::new("pmtiles").arg("verify").arg(output),
        "pmtiles verify",
    )
}

/// Writes the polygons as a GeoJSON file and gives the `pmtiles extract` option that reads it.
pub(super) fn write_region(path: &Path, polygons: &serde_json::Value) -> anyhow::Result<String> {
    let shape = serde_json::json!({ "type": "MultiPolygon", "coordinates": polygons });
    write_atomically(path, |part| {
        let mut bytes = serde_json::to_vec(&shape)?;
        bytes.push(b'\n');
        fs::write(part, bytes)?;
        Ok(())
    })?;
    Ok(format!("--region={}", path.display()))
}

/// Returns true when `archive` fits inside `target`, allowing a small rounding tolerance.
fn bounds_within(archive: [f64; 4], target: [f64; 4]) -> bool {
    archive[0] >= target[0] - BOUNDS_TOLERANCE
        && archive[1] >= target[1] - BOUNDS_TOLERANCE
        && archive[2] <= target[2] + BOUNDS_TOLERANCE
        && archive[3] <= target[3] + BOUNDS_TOLERANCE
}

/// Returns true when `archive` covers `target`, allowing a small rounding tolerance.
fn bounds_covers(archive: [f64; 4], target: [f64; 4]) -> bool {
    archive[0] <= target[0] + BOUNDS_TOLERANCE
        && archive[1] <= target[1] + BOUNDS_TOLERANCE
        && archive[2] >= target[2] - BOUNDS_TOLERANCE
        && archive[3] >= target[3] - BOUNDS_TOLERANCE
}

/// Computes the bounding box `[west, south, east, north]` across GeoJSON polygon coordinates.
fn polygons_bbox(polygons: &[serde_json::Value]) -> Option<[f64; 4]> {
    let mut west = f64::INFINITY;
    let mut south = f64::INFINITY;
    let mut east = f64::NEG_INFINITY;
    let mut north = f64::NEG_INFINITY;
    for polygon in polygons {
        for ring in polygon.as_array().into_iter().flatten() {
            for point in ring.as_array().into_iter().flatten() {
                if let (Some(lon), Some(lat)) = (
                    point.get(0).and_then(serde_json::Value::as_f64),
                    point.get(1).and_then(serde_json::Value::as_f64),
                ) {
                    west = west.min(lon);
                    south = south.min(lat);
                    east = east.max(lon);
                    north = north.max(lat);
                }
            }
        }
    }
    west.is_finite().then_some([west, south, east, north])
}

/// The polygons of a GeoJSON outline: a Polygon, a MultiPolygon, or a Feature or
/// FeatureCollection of them.
pub fn outline_polygons(body: &[u8]) -> anyhow::Result<Vec<serde_json::Value>> {
    let value: serde_json::Value = serde_json::from_slice(body).context("not JSON")?;
    let mut polygons = Vec::new();
    collect(&value, &mut polygons);
    anyhow::ensure!(!polygons.is_empty(), "no Polygon or MultiPolygon in it");
    Ok(polygons)
}

fn collect(value: &serde_json::Value, polygons: &mut Vec<serde_json::Value>) {
    match value.get("type").and_then(serde_json::Value::as_str) {
        Some("Polygon") => polygons.extend(value.get("coordinates").cloned()),
        Some("MultiPolygon") => {
            if let Some(list) = value
                .get("coordinates")
                .and_then(serde_json::Value::as_array)
            {
                polygons.extend(list.iter().cloned());
            }
        }
        Some("Feature") => {
            if let Some(geometry) = value.get("geometry") {
                collect(geometry, polygons);
            }
        }
        Some("FeatureCollection") => {
            for feature in value
                .get("features")
                .and_then(serde_json::Value::as_array)
                .into_iter()
                .flatten()
            {
                collect(feature, polygons);
            }
        }
        _ => {}
    }
}

fn run(command: &mut Command, what: &str) -> anyhow::Result<()> {
    let status = command
        .status()
        .with_context(|| format!("running {what}; is pmtiles on PATH?"))?;
    anyhow::ensure!(status.success(), "{what} failed ({status})");
    Ok(())
}
