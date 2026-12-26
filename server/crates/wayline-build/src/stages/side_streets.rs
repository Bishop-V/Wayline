//! The `side-streets` stage: the basemap's side streets one zoom before the basemap has them,
//! as a small PMTiles archive the web app draws as thin lines at city zoom.
//!
//! It reads the basemap the `basemap` stage cut, so it covers what the map covers, wherever
//! that is. Memory stays flat however large the basemap is: the streets of one tile are held at
//! a time, and finished tiles wait on disk.

use std::path::PathBuf;

use wayline_basemap::{Line, STREET_ZOOM, each_street_tile, tile_id};

use crate::{
    stage::{Context, Stage},
    stages::BASEMAP_FOLDER,
    tiles::{
        ArchiveInfo, LineFeature, TileWriter, encode_line_tile, gzip, js_round,
        read_pmtiles_header, simplify,
    },
};

/// Where the archive goes, inside the work folder. Files under `site/` are served beside the
/// web app, at the same path under its root.
pub const SIDE_STREETS_FILE: &str = "site/maps/side-streets.pmtiles";
/// The archive's one zoom.
pub const SIDE_STREETS_ZOOM: u8 = STREET_ZOOM - 1;
/// How far a simplified line may stray, in tile units: under a pixel where the tile is drawn.
const TOLERANCE: f64 = 6.0;
/// The shortest line kept, in tile units, about two pixels.
const SHORTEST: f64 = 16.0;

/// Builds the side streets archive from the basemap.
#[derive(Debug, Clone)]
pub struct SideStreets {
    archive: String,
}

impl SideStreets {
    /// A stage for the basemap with this file name.
    pub fn new(archive: String) -> Self {
        Self { archive }
    }

    fn basemap(&self, context: &Context) -> PathBuf {
        context.work_file(BASEMAP_FOLDER).join(&self.archive)
    }
}

impl Stage for SideStreets {
    fn name(&self) -> &'static str {
        "side-streets"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![self.basemap(context)]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(SIDE_STREETS_FILE)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let basemap = self.basemap(context);
        let header = read_pmtiles_header(&basemap)?;
        let mut writer = TileWriter::create(&context.work_file(SIDE_STREETS_FILE))?;
        each_street_tile(&basemap, |tile| {
            let lines = tidy(&tile.lines);
            if lines.is_empty() {
                return Ok(());
            }
            let feature = LineFeature {
                values: Vec::new(),
                lines,
            };
            let data = gzip(&encode_line_tile("roads", &[], &[feature]))?;
            writer.add(tile_id(SIDE_STREETS_ZOOM, tile.x, tile.y), &data)
        })?;
        let (tiles, bytes) = writer.finish(&ArchiveInfo {
            min_zoom: SIDE_STREETS_ZOOM,
            max_zoom: SIDE_STREETS_ZOOM,
            bounds: header.bounds,
            metadata: serde_json::json!({
                "name": "Wayline side streets",
                "attribution": "© OpenStreetMap contributors, Protomaps",
                "vector_layers": [{
                    "id": "roads",
                    "minzoom": SIDE_STREETS_ZOOM,
                    "maxzoom": SIDE_STREETS_ZOOM,
                    "fields": {},
                }],
            }),
        })?;
        tracing::info!(tiles, bytes, "wrote the side streets");
        Ok(())
    }
}

/// Lines simplified for the zoom they are drawn at, without the ones too short to see.
fn tidy(lines: &[Line]) -> Vec<Line> {
    lines
        .iter()
        .filter_map(|line| {
            let flat: Vec<f64> = line.iter().flat_map(|point| point.map(f64::from)).collect();
            let simple = simplify(&flat, TOLERANCE);
            let length: f64 = simple
                .chunks_exact(2)
                .zip(simple.chunks_exact(2).skip(1))
                .map(|(a, b)| (b[0] - a[0]).hypot(b[1] - a[1]))
                .sum();
            (length >= SHORTEST).then(|| {
                simple
                    .chunks_exact(2)
                    .map(|point| {
                        #[allow(clippy::cast_possible_truncation, reason = "tile units")]
                        let point = [js_round(point[0]) as i32, js_round(point[1]) as i32];
                        point
                    })
                    .collect()
            })
        })
        .collect()
}
