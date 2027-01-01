//! Packs a finished data release folder for publishing.
//!
//! Validates every file listed in `release.json` (format version, safe relative paths, size, and
//! SHA-256), writes all data files into the output folder first, and writes `release.json`
//! atomically last so a half-exported or half-uploaded release never looks complete.

use std::{
    collections::HashSet,
    fs,
    path::{Component, Path, PathBuf},
};

use anyhow::Context as _;

use crate::{
    stage::{hash_file, write_atomically},
    sync::{
        MANIFEST_FILE, Manifest, RELEASE_FORMAT_VERSION, ensure_readable, link_or_copy,
        read_manifest,
    },
};

/// Options for [`export_release`].
#[derive(Debug, Clone)]
pub struct ExportOptions {
    /// Path to the finished release folder (or a `current` symlink pointing at one).
    pub release: PathBuf,
    /// Destination directory for the exported release.
    pub output: PathBuf,
    /// Write all data files directly under `output` with flat asset names and record each file's
    /// `asset` field in `release.json` (useful for hosts without nested paths, like release assets).
    pub flat: bool,
}

/// Summary of a completed export.
#[derive(Debug, Clone)]
pub struct ExportReport {
    /// Release identifier from the manifest.
    pub release_id: String,
    /// Number of data files exported (excluding `release.json`).
    pub files: usize,
    /// Total bytes across all exported data files.
    pub bytes: u64,
    /// Exported manifest written last into the output folder.
    pub manifest: Manifest,
}

/// Validates that a release identifier is a single safe path segment.
pub fn validate_release_id(id: &str) -> anyhow::Result<()> {
    anyhow::ensure!(
        !id.is_empty()
            && id != "."
            && id != ".."
            && !id.ends_with(".part")
            && !id.contains('/')
            && !id.contains('\\')
            && !id.contains('\0')
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':')),
        "invalid release id {id:?}"
    );
    Ok(())
}

/// Validates that a manifest file path is strictly relative, stays inside the release folder,
/// uses `/` separators, and does not collide with `release.json`.
pub fn validate_relative_path(path: &str) -> anyhow::Result<PathBuf> {
    anyhow::ensure!(!path.is_empty(), "empty file path in manifest");
    anyhow::ensure!(
        !path.contains('\0') && !path.contains('\\'),
        "invalid character in manifest path {path:?}"
    );
    anyhow::ensure!(
        !path.starts_with('/'),
        "manifest path {path:?} must be relative"
    );
    anyhow::ensure!(
        path != MANIFEST_FILE,
        "manifest path {path:?} collides with {MANIFEST_FILE}"
    );
    let candidate = Path::new(path);
    let mut clean = PathBuf::new();
    for component in candidate.components() {
        match component {
            Component::Normal(part) => clean.push(part),
            _ => anyhow::bail!("manifest path {path:?} must not escape the release folder"),
        }
    }
    anyhow::ensure!(
        !clean.as_os_str().is_empty(),
        "invalid manifest path {path:?}"
    );
    Ok(clean)
}

/// Validates a flat asset file name (single safe segment, not `release.json`).
pub fn validate_asset_name(name: &str) -> anyhow::Result<()> {
    anyhow::ensure!(
        !name.is_empty()
            && name != "."
            && name != ".."
            && name != MANIFEST_FILE
            && !name.contains('/')
            && !name.contains('\\')
            && !name.contains('\0'),
        "invalid asset name {name:?}"
    );
    Ok(())
}

/// Converts a manifest path and SHA-256 digest into a deterministic flat asset filename.
fn flat_asset_name(path: &str, sha256: &str) -> String {
    let prefix = &sha256[..12.min(sha256.len())];
    let sanitized: String = path
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
                c
            } else if c == '/' {
                '_'
            } else if c == '.' {
                '.'
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = sanitized.trim_start_matches('.');
    let name = if trimmed.is_empty() {
        format!("{prefix}-file")
    } else {
        format!("{prefix}-{trimmed}")
    };
    name.chars().take(180).collect()
}

/// Validates a finished release folder and exports its files into `options.output`, writing
/// `release.json` atomically last.
pub fn export_release(options: &ExportOptions) -> anyhow::Result<ExportReport> {
    let mut manifest = read_manifest(&options.release)?;
    anyhow::ensure!(
        manifest.format <= RELEASE_FORMAT_VERSION,
        "release format {} is newer than this program supports ({})",
        manifest.format,
        RELEASE_FORMAT_VERSION
    );
    validate_release_id(&manifest.id)?;

    // Validate all paths and check every file before writing anything to the output folder.
    let mut seen_paths = HashSet::with_capacity(manifest.files.len());
    let mut seen_assets = HashSet::with_capacity(manifest.files.len());
    let mut verified: Vec<(PathBuf, PathBuf, u64)> = Vec::with_capacity(manifest.files.len());
    let mut total_bytes = 0_u64;

    let file_count = manifest.files.len();
    crate::progress::emit(crate::progress::Event::StepStart {
        label: "Validating release files",
        detail: None,
    });
    for (idx, entry) in manifest.files.iter_mut().enumerate() {
        let status = format!("{}/{file_count} {}", idx + 1, entry.path);
        crate::progress::emit(crate::progress::Event::StepUpdate { detail: &status });
        let rel = validate_relative_path(&entry.path)?;
        anyhow::ensure!(
            seen_paths.insert(entry.path.clone()),
            "duplicate file path {:?} in manifest",
            entry.path
        );
        let source = options.release.join(&rel);
        let meta = fs::metadata(&source)
            .with_context(|| format!("missing release file {}", source.display()))?;
        anyhow::ensure!(
            meta.is_file(),
            "release entry {} is not a regular file",
            source.display()
        );
        anyhow::ensure!(
            meta.len() == entry.size,
            "size mismatch for {}: manifest says {} bytes, found {}",
            entry.path,
            entry.size,
            meta.len()
        );
        let actual_sha = hash_file(&source)
            .with_context(|| format!("hashing release file {}", source.display()))?;
        anyhow::ensure!(
            actual_sha == entry.sha256,
            "SHA-256 mismatch for {}: manifest says {}, found {}",
            entry.path,
            entry.sha256,
            actual_sha
        );

        let target_rel = if options.flat {
            let asset = flat_asset_name(&entry.path, &entry.sha256);
            validate_asset_name(&asset)?;
            anyhow::ensure!(
                seen_assets.insert(asset.clone()),
                "flat asset name collision for {asset:?}"
            );
            entry.asset = Some(asset.clone());
            PathBuf::from(asset)
        } else {
            entry.asset = None;
            rel
        };
        total_bytes = total_bytes.saturating_add(entry.size);
        verified.push((source, target_rel, entry.size));
    }
    let validated_detail = format!("{file_count} files");
    crate::progress::emit(crate::progress::Event::StepDone {
        label: "Validated release files",
        detail: Some(&validated_detail),
    });

    fs::create_dir_all(&options.output)
        .with_context(|| format!("creating {}", options.output.display()))?;

    // Copy or hard-link every data file first.
    crate::progress::emit(crate::progress::Event::StepStart {
        label: "Exporting release files",
        detail: None,
    });
    for (idx, (source, target_rel, _)) in verified.iter().enumerate() {
        let status = format!("{}/{}", idx + 1, verified.len());
        crate::progress::emit(crate::progress::Event::StepUpdate { detail: &status });
        let target = options.output.join(target_rel);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).with_context(|| format!("creating {}", parent.display()))?;
        }
        if target.exists() {
            fs::remove_file(&target).with_context(|| format!("removing {}", target.display()))?;
        }
        link_or_copy(source, &target)?;
    }

    // Write the manifest last so a half-exported release is never visible as complete.
    write_atomically(&options.output.join(MANIFEST_FILE), |path| {
        fs::write(path, serde_json::to_vec_pretty(&manifest)?)?;
        Ok(())
    })?;
    ensure_readable(&options.output)?;
    let exported_detail = format!("{} files", verified.len());
    crate::progress::emit(crate::progress::Event::StepDone {
        label: "Exported release files",
        detail: Some(&exported_detail),
    });

    Ok(ExportReport {
        release_id: manifest.id.clone(),
        files: verified.len(),
        bytes: total_bytes,
        manifest,
    })
}
