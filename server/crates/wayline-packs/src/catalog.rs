//! The list of packs a data release holds, as the build writes it and the module reads it.

use std::path::{Path, PathBuf};

use anyhow::Context as _;
use serde::{Deserialize, Serialize};
use wayline_model::PackManifest;

/// The folder of packs in a data release.
pub const PACKS_FOLDER: &str = "packs";
/// The list of packs, in [`PACKS_FOLDER`].
pub const CATALOG_FILE: &str = "catalog.json";
/// The packs' files, in [`PACKS_FOLDER`], each named after its contents.
pub const FILES_FOLDER: &str = "files";
/// The layout of a pack's files: which parts there are, and the tables of the place database.
/// Raised whenever an app that knows the last layout couldn't read the new one.
pub const PACK_FORMAT: u32 = 1;

/// Every pack in a release.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Catalog {
    /// [`PACK_FORMAT`] when it was written.
    pub format: u32,
    /// The packs, by name.
    pub packs: Vec<PackManifest>,
}

/// A release's packs, read once.
#[derive(Debug)]
pub(crate) struct Release {
    /// Where its files are, with links followed, so it stays the same release when `current`
    /// points at the next one.
    pub(crate) files: PathBuf,
    pub(crate) catalog: Catalog,
}

impl Release {
    /// Reads the packs in `folder`. A release without packs has none to offer.
    pub(crate) fn read(folder: &Path) -> anyhow::Result<Self> {
        let path = folder.join(CATALOG_FILE);
        if !path.exists() {
            tracing::warn!(
                path = %path.display(),
                "there are no packs in the data; name their areas under [data.packs] and run `wayline data sync`"
            );
            return Ok(Self {
                files: folder.join(FILES_FOLDER),
                catalog: Catalog {
                    format: PACK_FORMAT,
                    packs: Vec::new(),
                },
            });
        }
        let bytes = std::fs::read(&path).with_context(|| format!("reading {}", path.display()))?;
        let catalog: Catalog = serde_json::from_slice(&bytes)
            .with_context(|| format!("reading {}", path.display()))?;
        anyhow::ensure!(
            catalog.format == PACK_FORMAT,
            "{} has packs of format {}, and this version reads {PACK_FORMAT}; run `wayline data sync`",
            path.display(),
            catalog.format
        );
        let files = folder.join(FILES_FOLDER);
        Ok(Self {
            files: files.canonicalize().unwrap_or(files),
            catalog,
        })
    }

    /// Where the file a pack names is, or `None` for any other name.
    pub(crate) fn file(&self, name: &str) -> Option<PathBuf> {
        self.catalog
            .packs
            .iter()
            .flat_map(|pack| &pack.parts)
            .any(|part| part.file == name)
            .then(|| self.files.join(name))
    }
}
