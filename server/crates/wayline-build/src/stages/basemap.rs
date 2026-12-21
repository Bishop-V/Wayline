//! The `basemap` stage: the map the web app draws, cut out of a larger PMTiles archive such as
//! Protomaps' daily world build, as `scripts/prepare-basemap.mjs` did.
//!
//! It runs the `pmtiles` program from `PATH` (`pmtiles extract`, then `pmtiles verify`), which
//! reads only the parts of the source it needs, so a continent comes from the world build
//! without downloading all of it. The area is the union of GeoJSON outlines, a box, or the
//! whole source. The stage runs only when its settings change: its one input is a file holding
//! them, written before the runner looks.

use std::{fs, path::PathBuf, process::Command};

use anyhow::Context as _;
use serde::{Deserialize, Serialize};

use crate::{
    fetch::download_small,
    stage::{Context, Stage, write_atomically},
};

/// Where the basemap goes inside the work folder: served beside the web app at
/// `maps/basemap/<archive>`. The stage owns this folder and empties it before each cut.
pub const BASEMAP_FOLDER: &str = "site/maps/basemap";
/// The settings the archive was cut with, in the work folder.
const REQUEST_FILE: &str = "basemap.json";
/// The largest outline file accepted.
const OUTLINE_LIMIT: usize = 64 << 20;

/// What to cut, from the `[data.basemap]` settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BasemapPlan {
    /// The archive to cut from, an `https://` address or a file.
    pub source: String,
    /// The file name to write under `maps/`.
    pub archive: String,
    /// GeoJSON outlines of the area to keep.
    pub boundaries: Vec<String>,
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

    fn output(&self, context: &Context) -> PathBuf {
        context.work_file(BASEMAP_FOLDER).join(&self.plan.archive)
    }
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
        vec![context.work_file(REQUEST_FILE)]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![self.output(context)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn tools(&self) -> &'static [&'static str] {
        &["pmtiles"]
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let output = self.output(context);
        let folder = output.parent().context("the basemap has no folder")?;
        // An older basemap here was cut with other settings; a release keeps its own link to it.
        if folder.exists() {
            fs::remove_dir_all(folder).with_context(|| format!("removing {}", folder.display()))?;
        }
        fs::create_dir_all(folder).with_context(|| format!("creating {}", folder.display()))?;
        let area = self.area(context)?;
        let mut part = output.as_os_str().to_owned();
        part.push(".part");
        let part = PathBuf::from(part);
        let _ = fs::remove_file(&part);
        let mut extract = Command::new("pmtiles");
        extract
            .arg("extract")
            .arg(&self.plan.source)
            .arg(&part)
            .arg(&area);
        if let Some(zoom) = self.plan.max_zoom {
            extract.arg(format!("--maxzoom={zoom}"));
        }
        run(&mut extract, "pmtiles extract")?;
        run(
            Command::new("pmtiles").arg("verify").arg(&part),
            "pmtiles verify",
        )?;
        fs::rename(&part, &output)
            .with_context(|| format!("moving {} into place", output.display()))?;
        tracing::info!(
            bytes = fs::metadata(&output).map(|meta| meta.len()).unwrap_or(0),
            "cut the basemap"
        );
        Ok(())
    }
}

impl Basemap {
    /// The `pmtiles extract` option for the area: a region file of the outlines, a box, or the
    /// whole world.
    fn area(&self, context: &Context) -> anyhow::Result<String> {
        if self.plan.boundaries.is_empty() {
            let [west, south, east, north] =
                self.plan.bbox.unwrap_or([-180.0, -85.0511, 180.0, 85.0511]);
            return Ok(format!("--bbox={west},{south},{east},{north}"));
        }
        let mut polygons = Vec::new();
        for url in &self.plan.boundaries {
            let body = download_small(url, OUTLINE_LIMIT)?;
            polygons.extend(outline_polygons(&body).with_context(|| format!("reading {url}"))?);
        }
        let region = context.work_file("basemap-region.geojson");
        let shape = serde_json::json!({ "type": "MultiPolygon", "coordinates": polygons });
        write_atomically(&region, |part| {
            let mut bytes = serde_json::to_vec(&shape)?;
            bytes.push(b'\n');
            fs::write(part, bytes)?;
            Ok(())
        })?;
        Ok(format!("--region={}", region.display()))
    }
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
