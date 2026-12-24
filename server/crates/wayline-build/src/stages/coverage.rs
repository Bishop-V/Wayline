//! The `coverage` stage: the outline of the areas built, so the server can state what it covers.

use std::{fs, path::PathBuf};

use anyhow::Context as _;

use crate::stage::{Context, Stage, write_atomically};

/// The outline in the work folder and in each release, as GeoJSON.
pub const COVERAGE_FILE: &str = "coverage.json";

/// Puts the areas' outline into the release.
#[derive(Debug, Clone)]
pub struct Coverage {
    outline: PathBuf,
}

impl Coverage {
    /// A stage that publishes the outline at `outline`.
    pub fn new(outline: PathBuf) -> Self {
        Self { outline }
    }
}

impl Stage for Coverage {
    fn name(&self) -> &'static str {
        "coverage"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, _context: &Context) -> Vec<PathBuf> {
        vec![self.outline.clone()]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(COVERAGE_FILE)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let bytes = fs::read(&self.outline)
            .with_context(|| format!("reading {}", self.outline.display()))?;
        fs::create_dir_all(&context.work)?;
        write_atomically(&context.work_file(COVERAGE_FILE), |part| {
            Ok(fs::write(part, &bytes)?)
        })
    }
}
