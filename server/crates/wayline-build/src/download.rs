//! Downloads a pre-built data release from a remote `https://` URL, verifies every file's size
//! and SHA-256 hash, reuses unchanged files from existing local releases, supports resuming
//! interrupted downloads via HTTP `Range` requests, and swaps `current` in one atomic rename.
//!
//! Any failure leaves `current` pointing at the previous release so the server keeps serving
//! valid data.

use std::{
    collections::{HashMap, HashSet},
    fs::{self, OpenOptions},
    io::{Read as _, Write as _},
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::Context as _;
use reqwest::{
    StatusCode,
    header::{CONTENT_RANGE, RANGE},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use crate::{
    export::{validate_asset_name, validate_relative_path, validate_release_id},
    stage::{hash_file, write_atomically},
    sync::{
        FileEntry, Lock, MANIFEST_FILE, Manifest, RELEASE_FORMAT_VERSION, RELEASES_FOLDER,
        current_release, ensure_dir_traversable, ensure_readable, link_or_copy, point_current_at,
        prune, read_manifest, sync_folder,
    },
};

/// Records the outcome of the most recent sync or download in the data folder.
pub const LAST_SYNC_FILE: &str = "last-sync.json";
/// Holds in-progress `.part` downloads so interrupted transfers can resume on the next run.
pub const DOWNLOADS_FOLDER: &str = "downloads";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const READ_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_MANIFEST_BYTES: u64 = 64 * 1024 * 1024;
const CHUNK_SIZE: usize = 64 * 1024;
/// SHA-256 of an empty (0-byte) file. Some hosts (such as GitHub Releases) refuse 0-byte assets,
/// so clients create verified empty files locally without requesting them over HTTP.
const EMPTY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/// Summary of the most recent `wayline data sync` (local build or remote download).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LastSync {
    /// Where the data came from: the remote `release_url`, or `"local"`.
    pub source: String,
    /// When the sync finished, in RFC 3339 (UTC).
    pub finished_at: String,
    /// The release id `current` points at, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub release_id: Option<String>,
    /// True when the sync succeeded.
    pub ok: bool,
    /// Short description of the failure when `ok` is false.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Reads `last-sync.json` from the data folder, if present and valid.
pub fn read_last_sync(folder: &Path) -> Option<LastSync> {
    let bytes = fs::read(folder.join(LAST_SYNC_FILE)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Current UTC time in RFC 3339 format (seconds precision).
pub fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// How many whole hours ago an RFC 3339 timestamp was, clamped to 0 for clock skew.
pub fn release_age_hours(created: &str) -> Option<i64> {
    let parsed = chrono::DateTime::parse_from_rfc3339(created).ok()?;
    let age = chrono::Utc::now().signed_duration_since(parsed.with_timezone(&chrono::Utc));
    Some(age.num_hours().max(0))
}

/// Atomically writes `last-sync.json` in the data folder.
pub fn write_last_sync(folder: &Path, status: &LastSync) -> anyhow::Result<()> {
    fs::create_dir_all(folder).with_context(|| format!("creating {}", folder.display()))?;
    write_atomically(&folder.join(LAST_SYNC_FILE), |path| {
        fs::write(path, serde_json::to_vec_pretty(status)?)?;
        Ok(())
    })
}

/// Options for downloading a remote data release.
#[derive(Debug, Clone)]
pub struct DownloadPlan {
    /// The server's data folder (`current`, `releases/`, `downloads/`, `last-sync.json`).
    pub folder: PathBuf,
    /// Base URL holding `release.json` and the release's files.
    pub url: String,
    /// Releases to keep, the current one included. At least 1.
    pub keep_releases: usize,
    /// Download and swap even if `current` already matches the remote manifest.
    pub force: bool,
}

/// Summary of a completed remote release download.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadReport {
    /// Release id `current` now points at.
    pub release: String,
    /// True when a new release was installed; false when `current` already matched.
    pub published: bool,
    /// Number of files reused from local releases without downloading.
    pub reused_files: usize,
    /// Number of files downloaded from the remote server.
    pub downloaded_files: usize,
    /// Total bytes downloaded in this run.
    pub downloaded_bytes: u64,
    /// Old releases removed during pruning.
    pub removed: Vec<String>,
}

/// Downloads and installs a remote data release into `plan.folder`.
///
/// Blocking: run outside any async runtime (or on a dedicated thread).
/// Records `last-sync.json` on both success and failure. Any failure leaves `current` untouched.
pub fn download_release(plan: &DownloadPlan) -> anyhow::Result<DownloadReport> {
    fs::create_dir_all(&plan.folder)
        .with_context(|| format!("creating {}", plan.folder.display()))?;
    let _lock = Lock::take(&plan.folder.join(".sync.lock"))?;

    let result = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .context("starting HTTP client runtime")?
        .block_on(run_download(plan));

    let finished_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    match &result {
        Ok(report) => {
            let status = LastSync {
                source: plan.url.clone(),
                finished_at,
                release_id: Some(report.release.clone()),
                ok: true,
                error: None,
            };
            if let Err(error) = write_last_sync(&plan.folder, &status) {
                tracing::warn!(%error, "couldn't write {LAST_SYNC_FILE}");
            }
        }
        Err(error) => {
            let current = current_release(&plan.folder).ok().flatten();
            let status = LastSync {
                source: plan.url.clone(),
                finished_at,
                release_id: current,
                ok: false,
                error: Some(format!("{error:#}")),
            };
            if let Err(write_err) = write_last_sync(&plan.folder, &status) {
                tracing::warn!(%write_err, "couldn't write {LAST_SYNC_FILE}");
            }
        }
    }
    result
}

async fn run_download(plan: &DownloadPlan) -> anyhow::Result<DownloadReport> {
    let base = plan.url.trim_end_matches('/');
    anyhow::ensure!(!base.is_empty(), "data.release_url is empty");

    crate::fetch::install_tls_provider();
    let client = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
        .redirect(crate::fetch::https_redirects())
        .user_agent(concat!("wayline/", env!("CARGO_PKG_VERSION")))
        .build()
        .context("building HTTP client")?;

    crate::progress::emit(crate::progress::Event::StepStart {
        label: "Fetching release manifest",
        detail: Some(base),
    });
    let manifest = fetch_manifest(&client, &format!("{base}/{MANIFEST_FILE}")).await?;
    validate_manifest(&manifest)?;
    let manifest_detail = format!("{} ({} files)", manifest.id, manifest.files.len());
    crate::progress::emit(crate::progress::Event::StepDone {
        label: "Fetched release manifest",
        detail: Some(&manifest_detail),
    });

    let releases_dir = plan.folder.join(RELEASES_FOLDER);
    fs::create_dir_all(&releases_dir)
        .with_context(|| format!("creating {}", releases_dir.display()))?;
    ensure_dir_traversable(&plan.folder)?;
    ensure_dir_traversable(&releases_dir)?;

    if !plan.force
        && let Some(current_id) = current_release(&plan.folder)?
        && current_id == manifest.id
        && release_matches_manifest(&releases_dir.join(&current_id), &manifest)
    {
        tracing::info!(
            release = manifest.id,
            "the current release already matches the remote manifest"
        );
        crate::progress::emit(crate::progress::Event::StepSkip {
            label: "Remote release unchanged",
            detail: Some(&current_id),
        });
        let removed = prune(&plan.folder, plan.keep_releases, &current_id)?;
        return Ok(DownloadReport {
            release: current_id,
            published: false,
            reused_files: manifest.files.len(),
            downloaded_files: 0,
            downloaded_bytes: 0,
            removed,
        });
    }

    crate::progress::emit(crate::progress::Event::StepStart {
        label: "Checking local files for reuse",
        detail: None,
    });
    let local_index = index_local_files(&plan.folder, &releases_dir);
    let downloads_dir = plan.folder.join(DOWNLOADS_FOLDER);
    fs::create_dir_all(&downloads_dir)
        .with_context(|| format!("creating {}", downloads_dir.display()))?;

    let (plan_items, files_to_download, files_to_reuse, bytes_to_download) =
        plan_downloads(&manifest.files, &local_index, &downloads_dir)?;
    let reuse_detail = format!("{files_to_reuse} reused, {files_to_download} to download");
    crate::progress::emit(crate::progress::Event::StepDone {
        label: "Checked local files",
        detail: Some(&reuse_detail),
    });

    if bytes_to_download > 0 {
        let free = fs4::available_space(&plan.folder)
            .with_context(|| format!("checking free disk space in {}", plan.folder.display()))?;
        check_disk_space(bytes_to_download, free)?;
    }

    let target_release = releases_dir.join(&manifest.id);
    let mut part_release = target_release.as_os_str().to_owned();
    part_release.push(".part");
    let part_release = PathBuf::from(part_release);
    if part_release.exists() {
        fs::remove_dir_all(&part_release)
            .with_context(|| format!("removing {}", part_release.display()))?;
    }
    fs::create_dir_all(&part_release)
        .with_context(|| format!("creating {}", part_release.display()))?;

    let mut reused_files = 0_usize;
    let mut downloaded_files = 0_usize;
    let mut downloaded_bytes = 0_u64;
    let mut file_idx = 0_usize;

    let stage_result = async {
        for (entry, local) in plan_items {
            let rel = validate_relative_path(&entry.path)?;
            let dest = part_release.join(&rel);
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)
                    .with_context(|| format!("creating {}", parent.display()))?;
            }
            if entry.size == 0 {
                fs::File::create(&dest).with_context(|| format!("creating {}", dest.display()))?;
                reused_files += 1;
                continue;
            }
            if let Some(source) = local {
                link_or_copy(&source, &dest)?;
                reused_files += 1;
                continue;
            }
            file_idx += 1;
            let remote_name = entry.asset.as_deref().unwrap_or(&entry.path);
            let file_url = format!("{base}/{}", remote_name.trim_start_matches('/'));
            let part_path = part_file_path(&downloads_dir, &entry.sha256);
            let fetched = download_file(
                &client,
                &file_url,
                &part_path,
                entry,
                Some((file_idx, files_to_download)),
            )
            .await?;
            downloaded_files += 1;
            downloaded_bytes = downloaded_bytes.saturating_add(fetched);
            link_or_copy(&part_path, &dest)?;
        }

        // Write manifest last so a half-staged release never looks finished.
        crate::progress::emit(crate::progress::Event::StepStart {
            label: "Activating release",
            detail: Some(&manifest.id),
        });
        write_atomically(&part_release.join(MANIFEST_FILE), |path| {
            fs::write(path, serde_json::to_vec_pretty(&manifest)?)?;
            Ok(())
        })?;
        ensure_readable(&part_release)?;
        Ok::<(), anyhow::Error>(())
    }
    .await;

    if let Err(error) = stage_result {
        let _ = fs::remove_dir_all(&part_release);
        return Err(error);
    }

    if target_release.exists() {
        fs::remove_dir_all(&target_release)
            .with_context(|| format!("replacing {}", target_release.display()))?;
    }
    fs::rename(&part_release, &target_release)
        .with_context(|| format!("moving {} into place", target_release.display()))?;
    sync_folder(target_release.parent());
    point_current_at(&plan.folder, &manifest.id)?;
    let _ = fs::remove_dir_all(&downloads_dir);
    let removed = prune(&plan.folder, plan.keep_releases, &manifest.id)?;
    crate::progress::emit(crate::progress::Event::StepDone {
        label: "Activated release",
        detail: Some(&manifest.id),
    });

    tracing::info!(
        release = manifest.id,
        reused_files,
        downloaded_files,
        downloaded_bytes,
        "installed remote data release"
    );

    Ok(DownloadReport {
        release: manifest.id,
        published: true,
        reused_files,
        downloaded_files,
        downloaded_bytes,
        removed,
    })
}

/// Ensures there is enough free disk space for the bytes still to download.
pub(crate) fn check_disk_space(needed: u64, available: u64) -> anyhow::Result<()> {
    anyhow::ensure!(
        available >= needed,
        "not enough disk space for data release: need {} bytes, have {} bytes free",
        needed,
        available
    );
    Ok(())
}

type DownloadPlanItems<'a> = (Vec<(&'a FileEntry, Option<PathBuf>)>, usize, usize, u64);

/// Decides which manifest files can be reused locally and calculates bytes still to download.
fn plan_downloads<'a>(
    files: &'a [FileEntry],
    local_index: &HashMap<(String, u64), PathBuf>,
    downloads_dir: &Path,
) -> anyhow::Result<DownloadPlanItems<'a>> {
    let mut plan_items = Vec::with_capacity(files.len());
    let mut bytes_to_download = 0_u64;
    let mut files_to_download = 0_usize;
    let mut files_to_reuse = 0_usize;
    for entry in files {
        if entry.size == 0 {
            anyhow::ensure!(
                entry.sha256.eq_ignore_ascii_case(EMPTY_SHA256),
                "SHA-256 mismatch for empty file {}: expected {EMPTY_SHA256}, got {}",
                entry.path,
                entry.sha256
            );
            plan_items.push((entry, None));
            files_to_reuse += 1;
            continue;
        }
        let local = local_index
            .get(&(entry.sha256.clone(), entry.size))
            .filter(|path| path.is_file() && hash_file(path).ok().as_deref() == Some(&entry.sha256))
            .cloned();
        if local.is_none() {
            files_to_download += 1;
            let part_path = part_file_path(downloads_dir, &entry.sha256);
            let have = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
            if have < entry.size {
                bytes_to_download = bytes_to_download.saturating_add(entry.size - have);
            } else if have > entry.size {
                bytes_to_download = bytes_to_download.saturating_add(entry.size);
            }
        } else {
            files_to_reuse += 1;
        }
        plan_items.push((entry, local));
    }
    Ok((
        plan_items,
        files_to_download,
        files_to_reuse,
        bytes_to_download,
    ))
}

async fn fetch_manifest(client: &reqwest::Client, url: &str) -> anyhow::Result<Manifest> {
    let mut response = client
        .get(url)
        .send()
        .await
        .with_context(|| format!("fetching {url}"))?;
    let status = response.status();
    anyhow::ensure!(
        status.is_success(),
        "couldn't fetch manifest from {url}: HTTP {status}"
    );
    if let Some(len) = response.content_length() {
        anyhow::ensure!(
            len <= MAX_MANIFEST_BYTES,
            "manifest from {url} is too large ({len} bytes)"
        );
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .with_context(|| format!("reading manifest from {url}"))?
    {
        anyhow::ensure!(
            body.len().saturating_add(chunk.len()) as u64 <= MAX_MANIFEST_BYTES,
            "manifest from {url} exceeded {MAX_MANIFEST_BYTES} bytes"
        );
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).with_context(|| format!("parsing manifest from {url}"))
}

/// Validates a remote manifest's format version, release id, file paths, and optional asset names.
pub fn validate_manifest(manifest: &Manifest) -> anyhow::Result<()> {
    anyhow::ensure!(
        manifest.format <= RELEASE_FORMAT_VERSION,
        "release format {} is newer than this program supports ({})",
        manifest.format,
        RELEASE_FORMAT_VERSION
    );
    validate_release_id(&manifest.id)?;
    let mut seen_paths = HashSet::with_capacity(manifest.files.len());
    for entry in &manifest.files {
        validate_relative_path(&entry.path)?;
        anyhow::ensure!(
            seen_paths.insert(entry.path.as_str()),
            "duplicate file path {:?} in manifest",
            entry.path
        );
        if let Some(asset) = &entry.asset {
            validate_asset_name(asset)?;
        }
        anyhow::ensure!(
            entry.sha256.len() == 64 && entry.sha256.bytes().all(|b| b.is_ascii_hexdigit()),
            "invalid SHA-256 digest for {:?} in manifest",
            entry.path
        );
    }
    Ok(())
}

fn release_matches_manifest(release_dir: &Path, manifest: &Manifest) -> bool {
    let Ok(existing) = read_manifest(release_dir) else {
        return false;
    };
    if existing.id != manifest.id || existing.files.len() != manifest.files.len() {
        return false;
    }
    for entry in &manifest.files {
        let Ok(rel) = validate_relative_path(&entry.path) else {
            return false;
        };
        let path = release_dir.join(rel);
        let Ok(meta) = fs::metadata(&path) else {
            return false;
        };
        if !meta.is_file() || meta.len() != entry.size {
            return false;
        }
        if hash_file(&path).ok().as_deref() != Some(&entry.sha256) {
            return false;
        }
    }
    true
}

fn index_local_files(folder: &Path, releases_dir: &Path) -> HashMap<(String, u64), PathBuf> {
    let mut index = HashMap::new();
    let mut dirs = Vec::new();
    if let Ok(Some(current)) = current_release(folder) {
        dirs.push(releases_dir.join(current));
    }
    if let Ok(entries) = fs::read_dir(releases_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir()
                && !path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.ends_with(".part"))
                && !dirs.contains(&path)
            {
                dirs.push(path);
            }
        }
    }
    for dir in dirs {
        let Ok(manifest) = read_manifest(&dir) else {
            continue;
        };
        for entry in manifest.files {
            if let Ok(rel) = validate_relative_path(&entry.path) {
                let candidate = dir.join(rel);
                if candidate.is_file() {
                    index.entry((entry.sha256, entry.size)).or_insert(candidate);
                }
            }
        }
    }
    index
}

fn part_file_path(downloads_dir: &Path, sha256: &str) -> PathBuf {
    downloads_dir.join(format!("{}.part", sha256.to_ascii_lowercase()))
}

async fn download_file(
    client: &reqwest::Client,
    url: &str,
    part_path: &Path,
    entry: &FileEntry,
    index: Option<(usize, usize)>,
) -> anyhow::Result<u64> {
    let expected_sha = entry.sha256.to_ascii_lowercase();
    let mut existing_len = fs::metadata(part_path).map(|m| m.len()).unwrap_or(0);

    // If a complete .part file is already present from an interrupted run, verify it first.
    if existing_len == entry.size {
        if hash_file(part_path).ok().as_deref() == Some(expected_sha.as_str()) {
            return Ok(0);
        }
        let _ = fs::remove_file(part_path);
        existing_len = 0;
    } else if existing_len > entry.size {
        let _ = fs::remove_file(part_path);
        existing_len = 0;
    }

    let mut request = client.get(url);
    if existing_len > 0 {
        request = request.header(RANGE, format!("bytes={existing_len}-"));
    }

    let mut response = request
        .send()
        .await
        .with_context(|| format!("downloading {url}"))?;
    let status = response.status();

    let mut file = match status {
        StatusCode::PARTIAL_CONTENT if existing_len > 0 => {
            if !content_range_starts_at(
                response
                    .headers()
                    .get(CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok()),
                existing_len,
            ) {
                let _ = fs::remove_file(part_path);
                anyhow::bail!("unexpected Content-Range while resuming {url}");
            }
            OpenOptions::new()
                .append(true)
                .open(part_path)
                .with_context(|| format!("opening {} to resume", part_path.display()))?
        }
        StatusCode::OK => {
            existing_len = 0;
            OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(part_path)
                .with_context(|| format!("creating {}", part_path.display()))?
        }
        _ => anyhow::bail!("couldn't download {url}: HTTP {status}"),
    };

    let started = std::time::Instant::now();
    crate::progress::emit(crate::progress::Event::TransferStart {
        label: &entry.path,
        total: Some(entry.size),
        index,
    });
    let mut written = existing_len;
    let mut downloaded_now = 0_u64;
    if written > 0 {
        crate::progress::emit(crate::progress::Event::TransferProgress {
            downloaded: written,
            total: Some(entry.size),
        });
    }
    while let Some(chunk) = response
        .chunk()
        .await
        .with_context(|| format!("reading {url}"))?
    {
        if written.saturating_add(chunk.len() as u64) > entry.size {
            drop(file);
            let _ = fs::remove_file(part_path);
            anyhow::bail!(
                "download for {} exceeded declared size ({} bytes)",
                entry.path,
                entry.size
            );
        }
        file.write_all(&chunk)
            .with_context(|| format!("writing {}", part_path.display()))?;
        written += chunk.len() as u64;
        downloaded_now += chunk.len() as u64;
        crate::progress::emit(crate::progress::Event::TransferProgress {
            downloaded: written,
            total: Some(entry.size),
        });
    }
    file.flush()
        .with_context(|| format!("flushing {}", part_path.display()))?;
    drop(file);

    if written < entry.size {
        // Keep the .part file so the next attempt can resume from `written`.
        anyhow::bail!(
            "download for {} ended early: got {} of {} bytes",
            entry.path,
            written,
            entry.size
        );
    }

    let actual_sha = hash_file_streaming(part_path)?;
    if actual_sha != expected_sha {
        let _ = fs::remove_file(part_path);
        anyhow::bail!(
            "SHA-256 mismatch for {}: expected {expected_sha}, got {actual_sha}",
            entry.path
        );
    }
    crate::progress::emit(crate::progress::Event::TransferDone {
        label: &entry.path,
        bytes: written,
        seconds: started.elapsed().as_secs_f64(),
    });
    Ok(downloaded_now)
}

fn hash_file_streaming(path: &Path) -> anyhow::Result<String> {
    let mut file = fs::File::open(path).with_context(|| format!("reading {}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0_u8; CHUNK_SIZE];
    loop {
        let read = file
            .read(&mut buf)
            .with_context(|| format!("reading {}", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buf[..read]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

fn content_range_starts_at(header: Option<&str>, expected_start: u64) -> bool {
    let Some(header) = header else {
        return false;
    };
    let Some(rest) = header.strip_prefix("bytes ") else {
        return false;
    };
    let Some((range, _total)) = rest.split_once('/') else {
        return false;
    };
    let Some((start, _end)) = range.split_once('-') else {
        return false;
    };
    start.trim().parse::<u64>().ok() == Some(expected_start)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disk_space_check_enforces_required_bytes() {
        assert!(check_disk_space(100, 100).is_ok());
        assert!(check_disk_space(100, 101).is_ok());
        assert!(check_disk_space(100, 99).is_err());
    }

    #[test]
    fn content_range_checks_start_offset() {
        assert!(content_range_starts_at(Some("bytes 10-19/20"), 10));
        assert!(!content_range_starts_at(Some("bytes 0-19/20"), 10));
        assert!(!content_range_starts_at(None, 10));
    }
}
