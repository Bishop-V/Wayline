//! The `admin-areas` stage: every administrative area in the extract, with its outline.

use std::{
    fs::File,
    io::{BufWriter, Write as _},
    path::PathBuf,
};

use crate::{
    area::Area,
    osm::read_matching,
    stage::{Context, Stage, write_atomically},
};

/// The file this stage writes in the work folder.
pub const AREAS_FILE: &str = "areas.jsonl";

/// Reads the extract's administrative boundaries and writes `areas.jsonl`, largest areas
/// first.
#[derive(Debug, Clone, Copy)]
pub struct AdminAreas;

impl Stage for AdminAreas {
    fn name(&self) -> &'static str {
        "admin-areas"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(AREAS_FILE)]
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let mut areas = Vec::new();
        let counts = read_matching(&context.extract, Area::is_boundary, |feature| {
            areas.extend(Area::from_feature(&feature));
        })?;
        areas.sort_by(|a, b| a.level.cmp(&b.level).then_with(|| a.id.cmp(&b.id)));

        write_atomically(&context.work_file(AREAS_FILE), |path| {
            let mut out = BufWriter::new(File::create(path)?);
            for area in &areas {
                serde_json::to_writer(&mut out, area)?;
                out.write_all(b"\n")?;
            }
            out.flush()?;
            Ok(())
        })?;
        tracing::info!(
            areas = areas.len(),
            incomplete = counts.incomplete,
            "administrative areas read"
        );
        Ok(())
    }
}
