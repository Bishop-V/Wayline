//! `wayline data sync`: gets the extract, runs the stages that are out of date, and publishes
//! what the server reads as a new release folder, then points `current` at it in one step.
//!
//! The data folder holds:
//!
//! ```text
//! current -> releases/<id>     what the server reads; replaced in one rename
//! releases/<id>/               a finished release: release.json and the files the server reads
//! work/                        every stage's output, kept so unchanged stages are skipped
//! inputs/                      the downloaded extract and what its server said about it
//! ```
//!
//! A release folder holds everything the server needs and nothing outside it, so it can be
//! built on one machine and copied to another. The server is pointed at `current/...`, so it
//! never sees a release that is still being written.

use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use serde::{Deserialize, Serialize};

use crate::{
    areas::{self, Wanted},
    fetch::{Fetched, download_extract},
    stage::{Context, Outcome, Stage, fingerprint, hash_file, run_all, write_atomically},
};

/// The link to the newest release.
pub const CURRENT_LINK: &str = "current";
/// The folder of releases.
pub const RELEASES_FOLDER: &str = "releases";
/// The stages' work folder.
pub const WORK_FOLDER: &str = "work";
/// Where a downloaded extract is kept.
pub const INPUTS_FOLDER: &str = "inputs";
/// The manifest in each release.
pub const MANIFEST_FILE: &str = "release.json";

/// Where the extract comes from.
#[derive(Debug, Clone)]
pub enum Extract {
    /// A file on this machine.
    File(PathBuf),
    /// An address to download it from.
    Url(String),
    /// Provinces and cities to download and join.
    Areas(Vec<Wanted>),
}

/// What to sync.
#[derive(Debug, Clone)]
pub struct Plan {
    /// The data folder.
    pub folder: PathBuf,
    /// The extract.
    pub extract: Extract,
    /// Releases to keep, the current one included. At least 1.
    pub keep_releases: usize,
    /// Run every stage even if it is up to date, and make a new release.
    pub force: bool,
}

/// What a sync did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    /// Each stage and whether it ran.
    pub stages: Vec<(&'static str, Outcome)>,
    /// The release `current` points at now.
    pub release: String,
    /// True when a new release was made; false when the current one already had this data.
    pub published: bool,
    /// Old releases removed.
    pub removed: Vec<String>,
}

/// Current release manifest format version. Readers refuse manifests with a higher number.
pub const RELEASE_FORMAT_VERSION: u32 = 1;

fn default_format() -> u32 {
    RELEASE_FORMAT_VERSION
}

/// A release's manifest.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    /// Format version of this manifest and release layout.
    #[serde(default = "default_format")]
    pub format: u32,
    /// The release folder's name.
    pub id: String,
    /// When it was made, in RFC 3339.
    pub created: String,
    /// The version of the program that made it.
    pub builder: String,
    /// The stages' fingerprint: equal fingerprints mean equal data.
    pub fingerprint: String,
    /// The stages that ran to make it, in order.
    pub stages: Vec<String>,
    /// Data sources included in this release and their licences.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<SourceEntry>,
    /// Every file in the release but this manifest, by path inside the release.
    pub files: Vec<FileEntry>,
}

/// A data source used to build a release, with its licence for attribution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceEntry {
    /// Human-readable source name.
    pub name: String,
    /// Licence identifier or short notice.
    pub licence: String,
    /// Optional source homepage or download URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Optional date or version string of the source data.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated: Option<String>,
}

/// One file in a release.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    /// Its path inside the release, with `/` between folders.
    pub path: String,
    /// Its size in bytes.
    pub size: u64,
    /// Its SHA-256, in lower-case hex.
    pub sha256: String,
    /// Optional flat file name used on hosts without nested paths (such as release assets).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset: Option<String>,
}

/// Every program on `PATH` that `stages` need and this machine lacks.
pub fn missing_tools(stages: &[&dyn Stage]) -> Vec<&'static str> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut missing = Vec::new();
    for tool in stages.iter().flat_map(|stage| stage.tools()) {
        let found = std::env::split_paths(&path).any(|folder| folder.join(tool).is_file());
        if !found && !missing.contains(tool) {
            missing.push(*tool);
        }
    }
    missing
}

/// The stages `chosen` can't run without: each pair is a stage of `all` that isn't chosen and
/// a stage that reads what it writes, when no earlier sync left that file in the data folder's
/// work folder. Includes what a missing stage needs in turn.
pub fn missing_stages(
    folder: &Path,
    chosen: &[&dyn Stage],
    all: &[&dyn Stage],
) -> Vec<(&'static str, &'static str)> {
    // Only the work folder matters here; no stage writes the extract.
    let context = Context {
        extract: PathBuf::new(),
        work: folder.join(WORK_FOLDER),
    };
    let mut wanted = chosen.to_vec();
    let mut missing = Vec::new();
    let mut next = 0;
    while let Some(&stage) = wanted.get(next) {
        next += 1;
        for input in stage.inputs(&context) {
            if input.exists() {
                continue;
            }
            let Some(&maker) = all
                .iter()
                .find(|maker| maker.outputs(&context).contains(&input))
            else {
                continue;
            };
            if chosen.iter().any(|stage| stage.name() == maker.name()) {
                continue;
            }
            let pair = (maker.name(), stage.name());
            if !missing.contains(&pair) {
                missing.push(pair);
            }
            if !wanted.iter().any(|stage| stage.name() == maker.name()) {
                wanted.push(maker);
            }
        }
    }
    missing
}

/// Runs a sync. Blocking: run it on its own thread, outside any async runtime.
pub fn sync(plan: &Plan, stages: &[&dyn Stage]) -> anyhow::Result<Report> {
    anyhow::ensure!(!stages.is_empty(), "no stages to run");
    let missing = missing_tools(stages);
    if !missing.is_empty() {
        anyhow::bail!(
            "these programs are needed and aren't on PATH: {}. Install them with the system's \
             package manager; Wayline doesn't download them",
            missing.join(", ")
        );
    }
    fs::create_dir_all(&plan.folder)
        .with_context(|| format!("creating {}", plan.folder.display()))?;
    // One sync at a time per folder: a second one stops rather than racing the first.
    let _lock = Lock::take(&plan.folder.join(".sync.lock"))?;
    clean_partial_files(&plan.folder.join(WORK_FOLDER))?;
    clean_partial_files(&plan.folder.join(INPUTS_FOLDER))?;

    let extract = match &plan.extract {
        Extract::Areas(wanted) => areas::prepare(wanted, &plan.folder.join(INPUTS_FOLDER))?,
        Extract::File(path) => {
            anyhow::ensure!(
                path.is_file(),
                "the extract {} isn't there; set data.extract to a .osm.pbf file",
                path.display()
            );
            let display = path.display().to_string();
            crate::progress::emit(crate::progress::Event::StepDone {
                label: "Using local extract",
                detail: Some(&display),
            });
            path.clone()
        }
        Extract::Url(url) => {
            let (path, fetched) = download_extract(url, &plan.folder.join(INPUTS_FOLDER))?;
            if fetched == Fetched::Unchanged {
                tracing::info!("using the extract downloaded before");
            }
            path
        }
    };
    let context = Context {
        extract,
        work: plan.folder.join(WORK_FOLDER),
    };
    let outcomes = run_all(stages, &context, plan.force)?;
    let fingerprint = fingerprint(stages, &context)?;

    let releases = plan.folder.join(RELEASES_FOLDER);
    fs::create_dir_all(&releases).with_context(|| format!("creating {}", releases.display()))?;
    ensure_dir_traversable(&plan.folder)?;
    ensure_dir_traversable(&releases)?;
    if !plan.force
        && let Some(current) = current_release(&plan.folder)?
        && read_manifest(&releases.join(&current)).is_ok_and(|m| m.fingerprint == fingerprint)
    {
        tracing::info!(
            release = current,
            "the current release already has this data"
        );
        let removed = prune(&plan.folder, plan.keep_releases, &current)?;
        return Ok(Report {
            stages: outcomes,
            release: current,
            published: false,
            removed,
        });
    }

    let id = release_id(&releases, &fingerprint);
    let release = releases.join(&id);
    crate::progress::emit(crate::progress::Event::StepStart {
        label: "Publishing release",
        detail: Some(&id),
    });
    write_release(&release, &id, &fingerprint, stages, &context)?;
    point_current_at(&plan.folder, &id)?;
    crate::progress::emit(crate::progress::Event::StepDone {
        label: "Published release",
        detail: Some(&id),
    });
    tracing::info!(release = id, "current now points at the new release");
    let removed = prune(&plan.folder, plan.keep_releases, &id)?;
    Ok(Report {
        stages: outcomes,
        release: id,
        published: true,
        removed,
    })
}

/// The release `current` points at, if any.
pub fn current_release(folder: &Path) -> anyhow::Result<Option<String>> {
    match fs::read_link(folder.join(CURRENT_LINK)) {
        Ok(target) => Ok(target
            .file_name()
            .and_then(|name| name.to_str())
            .map(str::to_owned)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => {
            Err(error).with_context(|| format!("reading {}", folder.join(CURRENT_LINK).display()))
        }
    }
}

/// Reads a release's manifest.
pub fn read_manifest(release: &Path) -> anyhow::Result<Manifest> {
    let path = release.join(MANIFEST_FILE);
    let bytes = fs::read(&path).with_context(|| format!("reading {}", path.display()))?;
    serde_json::from_slice(&bytes).with_context(|| format!("reading {}", path.display()))
}

/// A name not yet taken that sorts by age: the time it was made, in UTC to the millisecond,
/// and the start of its fingerprint.
fn release_id(releases: &Path, fingerprint: &str) -> String {
    let now = chrono::Utc::now().format("%Y-%m-%dT%H%M%S%.3fZ");
    let base = format!("{now}-{}", &fingerprint[..8.min(fingerprint.len())]);
    let mut id = base.clone();
    let mut next = 2;
    while releases.join(&id).exists() {
        id = format!("{base}-{next}");
        next += 1;
    }
    id
}

/// Builds a release under a temporary name, then renames it into place, so a stopped sync
/// never leaves a release that looks finished.
fn write_release(
    release: &Path,
    id: &str,
    fingerprint: &str,
    stages: &[&dyn Stage],
    context: &Context,
) -> anyhow::Result<()> {
    let mut part = release.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    if part.exists() {
        fs::remove_dir_all(&part).with_context(|| format!("removing {}", part.display()))?;
    }
    fs::create_dir_all(&part).with_context(|| format!("creating {}", part.display()))?;
    for stage in stages {
        for source in stage.release_files(context) {
            // A file keeps its path inside the work folder, so `site/maps/...` stays together.
            let inside = source
                .strip_prefix(&context.work)
                .with_context(|| format!("{} isn't in the work folder", source.display()))?;
            let target = part.join(inside);
            if let Some(folder) = target.parent() {
                fs::create_dir_all(folder)
                    .with_context(|| format!("creating {}", folder.display()))?;
            }
            link_or_copy(&source, &target)?;
        }
    }
    let mut files = Vec::new();
    list_files(&part, &part, &mut files)?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let manifest = Manifest {
        format: RELEASE_FORMAT_VERSION,
        id: id.to_owned(),
        created: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        builder: concat!("wayline ", env!("CARGO_PKG_VERSION")).to_owned(),
        fingerprint: fingerprint.to_owned(),
        stages: stages.iter().map(|stage| stage.name().to_owned()).collect(),
        sources: release_sources(stages),
        files,
    };
    // The manifest goes in last: a release without one isn't finished.
    write_atomically(&part.join(MANIFEST_FILE), |path| {
        fs::write(path, serde_json::to_vec_pretty(&manifest)?)?;
        Ok(())
    })?;
    ensure_readable(&part)?;
    fs::rename(&part, release)
        .with_context(|| format!("moving {} into place", release.display()))?;
    sync_folder(release.parent());
    Ok(())
}

/// Returns attribution entries for the data sources used by `stages`.
fn release_sources(stages: &[&dyn Stage]) -> Vec<SourceEntry> {
    let has = |name: &str| stages.iter().any(|stage| stage.name() == name);
    let mut sources = vec![SourceEntry {
        name: "OpenStreetMap".to_owned(),
        licence: "ODbL-1.0".to_owned(),
        url: Some("https://www.openstreetmap.org/copyright".to_owned()),
        updated: None,
    }];
    if has("place-store") {
        sources.push(SourceEntry {
            name: "timezone-boundary-builder".to_owned(),
            licence: "ODbL-1.0".to_owned(),
            url: Some("https://github.com/evansiroky/timezone-boundary-builder".to_owned()),
            updated: None,
        });
    }
    if has("place-reviews") {
        sources.push(SourceEntry {
            name: "Mangrove Reviews".to_owned(),
            licence: "CC-BY-SA-4.0".to_owned(),
            url: Some("https://mangrove.reviews/".to_owned()),
            updated: None,
        });
    }
    if has("place-overviews") {
        sources.push(SourceEntry {
            name: "Wikipedia and Wikivoyage".to_owned(),
            licence: "CC-BY-SA-4.0".to_owned(),
            url: Some("https://www.wikipedia.org/".to_owned()),
            updated: None,
        });
        sources.push(SourceEntry {
            name: "Wikidata".to_owned(),
            licence: "CC0-1.0".to_owned(),
            url: Some("https://www.wikidata.org/".to_owned()),
            updated: None,
        });
    }
    if has("map-assets") || has("basemap") {
        sources.push(SourceEntry {
            name: "Protomaps".to_owned(),
            licence: "BSD-3-Clause".to_owned(),
            url: Some("https://protomaps.com/".to_owned()),
            updated: None,
        });
    }
    sources
}

/// Ensures every directory (`+rx`) and file (`+r`) in a release is readable by the server user,
/// even if a stage or library wrote a file with mode `0600`.
#[cfg(unix)]
pub(crate) fn ensure_readable(path: &Path) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt as _;

    let metadata = fs::metadata(path).with_context(|| format!("reading {}", path.display()))?;
    let mut permissions = metadata.permissions();
    let mode = permissions.mode();
    if metadata.is_dir() {
        let wanted = mode | 0o555;
        if mode != wanted {
            permissions.set_mode(wanted);
            fs::set_permissions(path, permissions)
                .with_context(|| format!("setting permissions on {}", path.display()))?;
        }
        for entry in fs::read_dir(path).with_context(|| format!("reading {}", path.display()))? {
            let entry = entry?;
            ensure_readable(&entry.path())?;
        }
    } else {
        let wanted = mode | 0o444;
        if mode != wanted {
            permissions.set_mode(wanted);
            fs::set_permissions(path, permissions)
                .with_context(|| format!("setting permissions on {}", path.display()))?;
        }
    }
    Ok(())
}

#[cfg(not(unix))]
pub(crate) fn ensure_readable(_path: &Path) -> anyhow::Result<()> {
    Ok(())
}

/// Ensures a directory is traversable and listable (`+rx`) by the server user, even when sync
/// runs under a strict umask.
#[cfg(unix)]
pub(crate) fn ensure_dir_traversable(path: &Path) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt as _;

    let metadata = fs::metadata(path).with_context(|| format!("reading {}", path.display()))?;
    let mut permissions = metadata.permissions();
    let mode = permissions.mode();
    let wanted = mode | 0o555;
    if mode != wanted {
        permissions.set_mode(wanted);
        fs::set_permissions(path, permissions)
            .with_context(|| format!("setting permissions on {}", path.display()))?;
    }
    Ok(())
}

#[cfg(not(unix))]
pub(crate) fn ensure_dir_traversable(_path: &Path) -> anyhow::Result<()> {
    Ok(())
}

/// Removes leftover `*.part` files and directories left behind by a previous sync that was
/// killed (for example, by OOM or SIGKILL).
fn clean_partial_files(folder: &Path) -> anyhow::Result<()> {
    if !folder.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(folder).with_context(|| format!("reading {}", folder.display()))? {
        let entry = entry?;
        let path = entry.path();
        let file_type = entry
            .file_type()
            .with_context(|| format!("reading {}", path.display()))?;
        let name = entry.file_name();
        if name.to_str().is_some_and(|s| s.ends_with(".part")) {
            if file_type.is_dir() {
                fs::remove_dir_all(&path)
                    .with_context(|| format!("removing {}", path.display()))?;
            } else {
                fs::remove_file(&path).with_context(|| format!("removing {}", path.display()))?;
            }
            tracing::info!(path = %path.display(), "removed leftover partial file");
        } else if file_type.is_dir() {
            clean_partial_files(&path)?;
        }
    }
    Ok(())
}

/// Puts a stage's output into a release: as a hard link where it can, which costs no space,
/// and as a copy across file systems. Stages replace their outputs by renaming new files into
/// place and never change a file once written, so a linked file in a release never changes.
pub(crate) fn link_or_copy(source: &Path, target: &Path) -> anyhow::Result<()> {
    let metadata = fs::metadata(source).with_context(|| format!("reading {}", source.display()))?;
    if metadata.is_dir() {
        fs::create_dir_all(target).with_context(|| format!("creating {}", target.display()))?;
        for entry in
            fs::read_dir(source).with_context(|| format!("reading {}", source.display()))?
        {
            let entry = entry?;
            link_or_copy(&entry.path(), &target.join(entry.file_name()))?;
        }
        return Ok(());
    }
    if fs::hard_link(source, target).is_err() {
        fs::copy(source, target)
            .with_context(|| format!("copying {} to {}", source.display(), target.display()))?;
    }
    Ok(())
}

fn list_files(root: &Path, folder: &Path, files: &mut Vec<FileEntry>) -> anyhow::Result<()> {
    for entry in fs::read_dir(folder).with_context(|| format!("reading {}", folder.display()))? {
        let path = entry?.path();
        if path.is_dir() {
            list_files(root, &path, files)?;
            continue;
        }
        let inside = path.strip_prefix(root)?;
        let parts: Vec<_> = inside
            .components()
            .map(|part| part.as_os_str().to_string_lossy().into_owned())
            .collect();
        files.push(FileEntry {
            path: parts.join("/"),
            size: fs::metadata(&path)?.len(),
            sha256: hash_file(&path).with_context(|| format!("hashing {}", path.display()))?,
            asset: None,
        });
    }
    Ok(())
}

/// Points `current` at a release by renaming a new link over the old one, which is one step:
/// a reader sees the old release or the new one, never neither.
pub(crate) fn point_current_at(folder: &Path, id: &str) -> anyhow::Result<()> {
    let link = folder.join(CURRENT_LINK);
    let next = folder.join(".current.next");
    let _ = fs::remove_file(&next);
    // Relative, so the data folder still works after it is copied elsewhere.
    let target = Path::new(RELEASES_FOLDER).join(id);
    symlink(&target, &next).with_context(|| format!("creating {}", next.display()))?;
    fs::rename(&next, &link).with_context(|| format!("replacing {}", link.display()))?;
    sync_folder(Some(folder));
    Ok(())
}

#[cfg(unix)]
fn symlink(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

#[cfg(not(unix))]
fn symlink(_target: &Path, _link: &Path) -> std::io::Result<()> {
    Err(std::io::Error::new(
        ErrorKind::Unsupported,
        "data sync needs symbolic links, which this system lacks",
    ))
}

/// Removes the oldest finished releases beyond `keep`, never `current`, and any release left
/// half-written by a stopped sync. Gives the names removed.
pub(crate) fn prune(folder: &Path, keep: usize, current: &str) -> anyhow::Result<Vec<String>> {
    let releases = folder.join(RELEASES_FOLDER);
    let mut finished = Vec::new();
    let mut removed = Vec::new();
    for entry in
        fs::read_dir(&releases).with_context(|| format!("reading {}", releases.display()))?
    {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if name.ends_with(".part") {
            fs::remove_dir_all(entry.path())
                .with_context(|| format!("removing {}", entry.path().display()))?;
            removed.push(name);
        } else if entry.path().join(MANIFEST_FILE).is_file() {
            finished.push(name);
        }
    }
    // Names start with the time they were made, so the newest sort last.
    finished.sort();
    finished.retain(|name| name != current);
    let extra = (finished.len() + 1).saturating_sub(keep.max(1));
    for name in finished.into_iter().take(extra) {
        let path = releases.join(&name);
        fs::remove_dir_all(&path).with_context(|| format!("removing {}", path.display()))?;
        tracing::info!(release = name, "removed an old release");
        removed.push(name);
    }
    Ok(removed)
}

pub(crate) fn sync_folder(folder: Option<&Path>) {
    if let Some(folder) = folder
        && let Ok(folder) = fs::File::open(folder)
    {
        let _ = folder.sync_all();
    }
}

/// A lock file, taken by creating it and given back by removing it.
#[derive(Debug)]
pub(crate) struct Lock(PathBuf);

impl Lock {
    pub(crate) fn take(path: &Path) -> anyhow::Result<Self> {
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
        {
            Ok(mut file) => {
                use std::io::Write as _;
                let _ = writeln!(file, "{}", std::process::id());
                Ok(Self(path.to_owned()))
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                let holder = fs::read_to_string(path).unwrap_or_default();
                let holder = holder.trim();
                if !holder.is_empty() && !process_alive(holder) {
                    tracing::warn!(pid = holder, "taking over the lock of a sync that stopped");
                    fs::write(path, format!("{}\n", std::process::id()))
                        .with_context(|| format!("writing {}", path.display()))?;
                    return Ok(Self(path.to_owned()));
                }
                anyhow::bail!(
                    "another sync is running in this folder (process {holder}); if it isn't, \
                     remove {}",
                    path.display()
                )
            }
            Err(error) => Err(error).with_context(|| format!("creating {}", path.display())),
        }
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Whether a process with this id is running. Only Linux can tell, through `/proc`; elsewhere
/// a lock is always taken as held.
fn process_alive(pid: &str) -> bool {
    if cfg!(target_os = "linux") {
        pid.parse::<u32>().is_err() || Path::new("/proc").join(pid).exists()
    } else {
        true
    }
}
