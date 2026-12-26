//! What `wayline doctor` says about the data folder, the extract, what sync has built and the programs it needs.

use super::*;

/// Releases older than this trigger a staleness warning in `wayline doctor`.
const STALE_RELEASE_DAYS: i64 = 30;

/// Checks that data sync can use its folder, source, and (for local builds) selected stages.
pub(super) fn review_data(settings: &DataSettings) -> Vec<Finding> {
    if settings.folder.is_empty() {
        return Vec::new();
    }

    let folder = Path::new(&settings.folder);
    let mut findings = vec![check_data_folder(folder)];
    if !settings.release_url.is_empty() {
        findings.push(Finding::new(
            Level::Ok,
            format!(
                "data downloads pre-built releases from {}",
                settings.release_url
            ),
        ));
    } else {
        findings.push(check_extract(settings));
        match data::runnable_stages(settings) {
            Ok(stages) => findings.push(check_sync_tools(&stages)),
            Err(message) => findings.push(Finding::new(Level::Problem, message)),
        }
    }
    if folder.is_dir() {
        findings.push(check_built_data(folder));
        findings.extend(check_data_status(folder, settings));
        if settings.transit.enabled {
            findings.extend(check_planner_zones(folder));
        }
    }
    findings
}

/// Reports where the current data release came from, how old it is, and whether the last sync
/// or download failed.
pub(super) fn check_data_status(folder: &Path, settings: &DataSettings) -> Vec<Finding> {
    let mut findings = Vec::new();
    let last_sync = read_last_sync(folder);
    let current = read_manifest(&folder.join(CURRENT_LINK)).ok();

    if let Some(manifest) = &current {
        let source = last_sync
            .as_ref()
            .map(|status| status.source.as_str())
            .filter(|source| !source.is_empty())
            .or_else(|| (!settings.release_url.is_empty()).then_some(settings.release_url.as_str()))
            .unwrap_or("local build");
        match release_age_hours(&manifest.created) {
            Some(hours) => {
                let age = format_age(hours);
                let level = if hours >= STALE_RELEASE_DAYS * 24 {
                    Level::Warning
                } else {
                    Level::Ok
                };
                findings.push(Finding::new(
                    level,
                    format!(
                        "data release {} is {age} old (source: {source})",
                        manifest.id
                    ),
                ));
            }
            None => findings.push(Finding::new(
                Level::Warning,
                format!(
                    "data release {} has an unreadable timestamp {:?} (source: {source})",
                    manifest.id, manifest.created
                ),
            )),
        }
    }

    if let Some(status) = last_sync
        && !status.ok
    {
        let level = if current.is_some() {
            Level::Warning
        } else {
            Level::Problem
        };
        let reason = status.error.as_deref().unwrap_or("unknown error");
        let verb = if status.source == "local" {
            "sync"
        } else {
            "download"
        };
        findings.push(Finding::new(
            level,
            format!(
                "last data {verb} from {} failed ({}): {reason}",
                status.source, status.finished_at
            ),
        ));
    }

    findings
}

fn format_age(hours: i64) -> String {
    if hours < 1 {
        "less than an hour".to_owned()
    } else if hours == 1 {
        "1 hour".to_owned()
    } else if hours < 48 {
        format!("{hours} hours")
    } else {
        format!("{} days", hours / 24)
    }
}

/// Checks the data folder, or the nearest existing parent when sync still needs to create it.
pub(super) fn check_data_folder(folder: &Path) -> Finding {
    let mut candidate = folder;
    loop {
        match fs::metadata(candidate) {
            Ok(metadata) if !metadata.is_dir() => {
                return Finding::new(
                    Level::Problem,
                    format!("data folder {} is not a directory", candidate.display()),
                );
            }
            Ok(_) => {
                if let Err(error) = check_writable(candidate) {
                    return Finding::new(
                        Level::Problem,
                        format!(
                            "data folder {} can't be written: {error}",
                            candidate.display()
                        ),
                    );
                }
                return if candidate == folder {
                    Finding::new(
                        Level::Ok,
                        format!("data folder {} is writable", folder.display()),
                    )
                } else {
                    Finding::new(
                        Level::Warning,
                        format!(
                            "data folder {} doesn't exist yet; {} is writable and sync can create it",
                            folder.display(),
                            candidate.display()
                        ),
                    )
                };
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {
                if fs::symlink_metadata(candidate).is_ok() {
                    return Finding::new(
                        Level::Problem,
                        format!("data folder {} can't be read: {error}", candidate.display()),
                    );
                }
                candidate = candidate
                    .parent()
                    .filter(|parent| !parent.as_os_str().is_empty())
                    .unwrap_or_else(|| Path::new("."));
            }
            Err(error) => {
                return Finding::new(
                    Level::Problem,
                    format!("data folder {} can't be read: {error}", candidate.display()),
                );
            }
        }
    }
}

/// Proves that sync can create files in a directory, then removes the probe.
fn check_writable(folder: &Path) -> std::io::Result<()> {
    static NEXT_PROBE: AtomicU64 = AtomicU64::new(0);
    for _ in 0..3 {
        let probe = folder.join(format!(
            ".wayline-doctor-{}-{}",
            std::process::id(),
            NEXT_PROBE.fetch_add(1, Ordering::Relaxed)
        ));
        match OpenOptions::new().write(true).create_new(true).open(&probe) {
            Ok(file) => {
                drop(file);
                return fs::remove_file(probe);
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    Err(std::io::Error::new(
        ErrorKind::AlreadyExists,
        "couldn't make a temporary write check",
    ))
}

/// Checks that a local extract exists, or that a URL is configured.
pub(super) fn check_extract(settings: &DataSettings) -> Finding {
    if settings.areas.is_empty() && settings.extract.is_empty() && settings.extract_url.is_empty() {
        return Finding::new(
            Level::Problem,
            "data sync has nothing to build from: set data.areas, data.extract or data.extract_url",
        );
    }
    if !settings.extract.is_empty() && !Path::new(&settings.extract).is_file() {
        return Finding::new(
            Level::Problem,
            format!(
                "data.extract file {} doesn't exist",
                Path::new(&settings.extract).display()
            ),
        );
    }
    Finding::new(Level::Ok, "data sync has an extract source")
}

/// Checks whether the configured folder has a built-data link.
pub(super) fn check_built_data(folder: &Path) -> Finding {
    let link = folder.join(CURRENT_LINK);
    match fs::symlink_metadata(&link) {
        Err(error) if error.kind() == ErrorKind::NotFound => Finding::new(
            Level::Warning,
            "no data has been built yet; run `wayline data sync`",
        ),
        Err(error) => Finding::new(
            Level::Problem,
            format!("can't read {}: {error}", link.display()),
        ),
        Ok(_) => match fs::metadata(&link) {
            Ok(metadata) if metadata.is_dir() => Finding::new(
                Level::Ok,
                format!("built data is available through {}", link.display()),
            ),
            Ok(_) => Finding::new(
                Level::Problem,
                format!("{} doesn't point to a data folder", link.display()),
            ),
            Err(error) if error.kind() == ErrorKind::NotFound => Finding::new(
                Level::Problem,
                format!("{} points to a folder that doesn't exist", link.display()),
            ),
            Err(error) => Finding::new(
                Level::Problem,
                format!("can't read {}: {error}", link.display()),
            ),
        },
    }
}

/// What the last sync found of MOTIS's time zone rules, when there is transit data.
pub(super) fn check_planner_zones(folder: &Path) -> Option<Finding> {
    let transit = folder.join(CURRENT_LINK).join(TRANSIT_FOLDER);
    if !transit.is_dir() {
        return None;
    }
    let report = fs::read(transit.join(ZONES_FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<ZoneReport>(&bytes).ok());
    Some(match report {
        None => Finding::new(
            Level::Warning,
            "MOTIS's time zone rules weren't checked for the transit data; `wayline data sync` checks them",
        ),
        Some(report) if !report.uncorrected.is_empty() => {
            let zones: Vec<&str> = report.uncorrected.iter().map(String::as_str).collect();
            Finding::new(
                Level::Warning,
                format!(
                    "MOTIS has old time zone rules for {} and the timetables can't be corrected, so trips there may be an hour out; a newer MOTIS may have the new rules",
                    zones.join(", ")
                ),
            )
        }
        Some(report) if !report.corrected.is_empty() => {
            let zones: Vec<&str> = report.corrected.keys().map(String::as_str).collect();
            Finding::new(
                Level::Ok,
                format!(
                    "MOTIS has old time zone rules for {}; the timetables it was given are corrected",
                    zones.join(", ")
                ),
            )
        }
        Some(_) => Finding::new(
            Level::Ok,
            "MOTIS's time zone rules agree with this system's",
        ),
    })
}

/// Checks the external programs needed by the selected data stages.
pub(super) fn check_sync_tools(stages: &[&dyn Stage]) -> Finding {
    let missing = missing_tools(stages);
    if missing.is_empty() {
        Finding::new(
            Level::Ok,
            "the selected data stages have all their required tools",
        )
    } else {
        Finding::new(
            Level::Problem,
            format!(
                "data sync needs these programs on PATH: {}; install them with the system's package manager",
                missing.join(", ")
            ),
        )
    }
}
