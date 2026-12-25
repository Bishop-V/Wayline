//! `wayline doctor`: says what to fix before a server goes public.
//!
//! It reads the settings, checks them as `wayline check` does, looks for settings that are
//! valid but not ready for the public, and asks the running server on its local address
//! which server it is. It can't see the server from outside; it prints the command that does.

use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::ErrorKind,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    path::Path,
    process::ExitCode,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};
use wayline_build::{
    download::{read_last_sync, release_age_hours},
    stage::Stage,
    stages::transit::{TRANSIT_FOLDER, ZONES_FILE, ZoneReport},
    sync::{CURRENT_LINK, MANIFEST_FILE, missing_tools, read_manifest},
};
use wayline_kit::{DataSettings, Settings, Shared};
use wayline_model::{Coverage, ReadyReport, ServerKind};
use wayline_server::build_modules;

use super::{data, show, update};

/// The path of the server document, which says which server answers.
const SERVER_DOCUMENT: &str = "/.well-known/wayline-server";

/// How long the running server has to answer.
const WAIT: Duration = Duration::from_secs(3);

/// How serious a finding is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Level {
    /// Fine.
    Ok,
    /// Something to know or to fix before going public.
    Warning,
    /// Something wrong now.
    Problem,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Finding {
    pub(crate) level: Level,
    pub(crate) message: String,
}

impl Finding {
    fn new(level: Level, message: impl Into<String>) -> Self {
        Self {
            level,
            message: message.into(),
        }
    }
}

pub(crate) async fn run(mut settings: Settings, path: Option<&Path>) -> ExitCode {
    let mut findings = vec![match path {
        Some(path) => Finding::new(
            Level::Ok,
            format!("read the settings in {}", path.display()),
        ),
        None => Finding::new(
            Level::Warning,
            "no settings file, so every setting is at its default; `wayline init` writes one",
        ),
    }];
    findings.extend(review(&settings));
    match build_modules(&mut settings, &Shared::new(), true).await {
        Ok(modules) => {
            findings.extend(check_coverage(&settings, &modules.coverage()));
            let names = modules.names();
            findings.push(if names.is_empty() {
                Finding::new(
                    Level::Warning,
                    "no modules are switched on, so the server only answers health checks, /meta and its server document",
                )
            } else {
                Finding::new(Level::Ok, format!("modules switched on: {}", names.join(", ")))
            });
        }
        Err(error) => findings.push(Finding::new(Level::Problem, error.to_string())),
    }
    findings.extend(review_data(&settings.data));
    findings.push(check_running(settings.server.listen, &settings.server.identity.id).await);
    findings.push(newer_release().await);

    let mut text = String::new();
    for finding in &findings {
        let label = match finding.level {
            Level::Ok => "ok",
            Level::Warning => "warning",
            Level::Problem => "problem",
        };
        text.push_str(&format!("{label}: {}\n", finding.message));
    }
    let id = &settings.server.identity.id;
    if !is_test_id(id) {
        text.push_str(&format!(
            "\nOnce the server is public, this shows what apps see:\n  curl https://{id}{SERVER_DOCUMENT}\n"
        ));
    }
    show(&text);
    if findings
        .iter()
        .any(|finding| finding.level == Level::Problem)
    {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}

/// The box around some rings, as west, south, east and north.
fn bounds<'a>(rings: impl Iterator<Item = &'a Vec<[f64; 2]>>) -> Option<[f64; 4]> {
    rings.flatten().fold(None, |found, &[lon, lat]| {
        let [west, south, east, north] = found.unwrap_or([lon, lat, lon, lat]);
        Some([west.min(lon), south.min(lat), east.max(lon), north.max(lat)])
    })
}

/// Whether the first box holds all of the second.
fn holds([west, south, east, north]: [f64; 4], inner: [f64; 4]) -> bool {
    inner[0] >= west && inner[1] >= south && inner[2] <= east && inner[3] <= north
}

/// Says when parts of the server cover different areas: a module with its own `coverage`, or a
/// basemap box that leaves out some of what the server says it covers. A smaller area for a
/// module is a normal setup; one that reaches outside the server's is worth a warning.
fn check_coverage(settings: &Settings, modules: &BTreeMap<String, Coverage>) -> Vec<Finding> {
    let identity = &settings.server.identity.coverage;
    let server = Coverage::from_rings(identity);
    let server_bounds = bounds(identity.iter());
    let mut findings = Vec::new();
    let mut own = Vec::new();
    let mut outside = Vec::new();
    for (name, area) in modules {
        if Some(area) == server.as_ref() {
            continue;
        }
        match (server_bounds, bounds(area.coordinates.iter().flatten())) {
            (Some(server), Some(module)) if !holds(server, module) => outside.push(name.as_str()),
            _ => own.push(name.as_str()),
        }
    }
    if !own.is_empty() {
        findings.push(Finding::new(
            Level::Ok,
            format!("modules with an area of their own: {}", own.join(", ")),
        ));
    }
    if !outside.is_empty() {
        findings.push(Finding::new(
            Level::Warning,
            format!(
                "these modules' `coverage` reaches outside `server.identity.coverage`, so the server states a smaller area than they answer for: {}",
                outside.join(", ")
            ),
        ));
    }
    let basemap = &settings.data.basemap;
    // A local file that already covers the box is used whole, so only a download is surely cut.
    if let (Some(cut), Some(covered)) = (basemap.bbox, server_bounds)
        && basemap.source.starts_with("https://")
        && basemap.boundaries.is_empty()
        && !holds(cut, covered)
    {
        findings.push(Finding::new(
            Level::Warning,
            "data.basemap.bbox leaves out part of the area the server says it covers, so the map is blank there",
        ));
    }
    findings
}

/// Releases older than this trigger a staleness warning in `wayline doctor`.
const STALE_RELEASE_DAYS: i64 = 30;

/// Checks that data sync can use its folder, source, and (for local builds) selected stages.
fn review_data(settings: &DataSettings) -> Vec<Finding> {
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
fn check_data_status(folder: &Path, settings: &DataSettings) -> Vec<Finding> {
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
fn check_data_folder(folder: &Path) -> Finding {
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
fn check_extract(settings: &DataSettings) -> Finding {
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
fn check_built_data(folder: &Path) -> Finding {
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
fn check_planner_zones(folder: &Path) -> Option<Finding> {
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
fn check_sync_tools(stages: &[&dyn Stage]) -> Finding {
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

/// Whether a newer release is out. Not being able to ask is only a warning: some servers can't
/// reach GitHub on purpose.
async fn newer_release() -> Finding {
    let found = update::check(update::releases_url().as_deref()).await;
    let level = match found {
        update::Update::Current { .. } => Level::Ok,
        update::Update::Newer { .. } | update::Update::Unknown(_) => Level::Warning,
    };
    Finding::new(level, found.message())
}

/// True for ids under names kept for testing, which no public server can have.
fn is_test_id(id: &str) -> bool {
    [".test", ".example", ".invalid", ".localhost"]
        .iter()
        .any(|suffix| id.ends_with(suffix))
}

/// Settings that are valid but need a look before the server goes public.
pub(crate) fn review(settings: &Settings) -> Vec<Finding> {
    let server = &settings.server;
    let identity = &server.identity;
    let mut findings = Vec::new();
    if !settings.data.folder.is_empty() {
        let current = Path::new(&settings.data.folder).join("current");
        if current.exists()
            && let Err(error) = read_manifest(&current)
        {
            findings.push(Finding::new(
                Level::Warning,
                format!(
                    "{} is missing or unreadable: {error}",
                    current.join(MANIFEST_FILE).display()
                ),
            ));
        }
    }
    for (module, setting) in [("search", "index"), ("places", "store")] {
        if let Some(path) = settings
            .modules
            .get(module)
            .and_then(|section| section.get(setting))
            .and_then(toml::Value::as_str)
            .filter(|path| !path.is_empty())
            && !Path::new(path).exists()
        {
            findings.push(Finding::new(
                Level::Problem,
                format!("modules.{module}.{setting} points at a path that doesn't exist: {path}"),
            ));
        }
    }
    let accounts = settings.modules.get("accounts");
    let accounts_enabled = accounts.is_some_and(|section| {
        section.get("enabled").and_then(toml::Value::as_bool) != Some(false)
    });
    let cookie_path = accounts
        .and_then(|section| section.get("cookie_path"))
        .and_then(toml::Value::as_str)
        .unwrap_or("/");
    if accounts_enabled && cookie_path == "/" && settings.web.base_path != "/" {
        findings.push(Finding::new(
            Level::Warning,
            format!(
                "accounts cookie_path is / but the web app is served under {}; set modules.accounts.cookie_path to the same path",
                settings.web.base_path
            ),
        ));
    }
    if let Some(context) = settings.modules.get("context")
        && context.get("enabled").and_then(toml::Value::as_bool) != Some(false)
    {
        let own_app = context
            .get("wikimedia_client_id")
            .and_then(toml::Value::as_str)
            .is_some_and(|id| !id.is_empty());
        // Either way works, so neither is something to fix.
        findings.push(Finding::new(
            Level::Ok,
            if own_app {
                "people add photos in the web app, with this site's own Wikimedia app"
            } else {
                "people add photos on Wikimedia Commons' own upload page, as modules.context.wikimedia_client_id is empty; \"Register your apps\" in server/RUNNING.md says how to have them added in the web app"
            },
        ));
    }
    if !settings.web.root.is_empty() {
        let root = Path::new(&settings.web.root);
        if !root.join("index.html").is_file() {
            findings.push(Finding::new(
                Level::Problem,
                format!(
                    "web.root {} has no index.html; build the web app and point web.root at its dist folder",
                    root.display()
                ),
            ));
        }
        for folder in &settings.web.fallback {
            if !Path::new(folder).is_dir() {
                findings.push(Finding::new(
                    Level::Problem,
                    format!("web.fallback {folder} is not a folder; the server won't start"),
                ));
            }
        }
    }
    if is_test_id(&identity.id) {
        findings.push(Finding::new(
            Level::Warning,
            format!(
                "server.identity.id is {}, which is for testing only; set it to the domain this server is reached at",
                identity.id
            ),
        ));
    }
    if identity.operator.trim().is_empty() {
        findings.push(Finding::new(
            Level::Warning,
            "server.identity.operator is empty; apps show who runs a server",
        ));
    }
    if identity.contact.trim().is_empty() {
        findings.push(Finding::new(
            Level::Warning,
            "server.identity.contact is empty; give an email address or web page",
        ));
    }
    if identity.kind == ServerKind::Region && identity.coverage.is_empty() {
        findings.push(Finding::new(
            Level::Warning,
            "server.identity.coverage is empty, so apps can't tell which area this server knows",
        ));
    }
    if identity.privacy_policy_url.is_none() {
        findings.push(Finding::new(
            Level::Warning,
            "server.identity.privacy_policy_url is not set",
        ));
    }
    if server.behind_proxy && !server.listen.ip().is_loopback() {
        findings.push(Finding::new(
            Level::Warning,
            format!(
                "server.listen is {}, but server.behind_proxy is on; behind a proxy on this machine, keep it at a loopback address such as 127.0.0.1:8100, so the API is only reached through the proxy and visitors' addresses are read from it",
                server.listen
            ),
        ));
    }
    let metrics = server.metrics_listen.ip();
    if metrics.is_unspecified() {
        findings.push(Finding::new(
            Level::Warning,
            format!(
                "server.metrics_listen is {}, every address; make sure that port can't be reached from outside",
                server.metrics_listen
            ),
        ));
    } else if !is_private(metrics) {
        findings.push(Finding::new(
            Level::Problem,
            format!(
                "server.metrics_listen is {}, a public address; metrics must stay private",
                server.metrics_listen
            ),
        ));
    }
    findings
}

/// Loopback, private and link-local addresses.
fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        IpAddr::V6(ip) => ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local(),
    }
}

/// The address to reach a server listening on `listen` from this machine.
pub(crate) fn local_address(listen: SocketAddr) -> SocketAddr {
    let ip = match listen.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => IpAddr::V4(Ipv4Addr::LOCALHOST),
        IpAddr::V6(ip) if ip.is_unspecified() => IpAddr::V6(Ipv6Addr::LOCALHOST),
        ip => ip,
    };
    SocketAddr::new(ip, listen.port())
}

/// Asks the server running on `listen` for its server document and compares its id.
pub(crate) async fn check_running(listen: SocketAddr, id: &str) -> Finding {
    let address = local_address(listen);
    let answer = match timeout(WAIT, fetch(address, SERVER_DOCUMENT)).await {
        Ok(Ok(answer)) => answer,
        Ok(Err(FetchError::NotRunning)) | Err(_) => {
            return Finding::new(
                Level::Warning,
                format!(
                    "no server answers at {address}; start it with `wayline serve`, then run `wayline doctor` again"
                ),
            );
        }
        Ok(Err(FetchError::Unreadable(why))) => {
            return Finding::new(
                Level::Problem,
                format!("the server at {address} answered something unreadable: {why}"),
            );
        }
    };
    let (status, body) = answer;
    if status != 200 {
        return Finding::new(
            Level::Problem,
            format!("the server at {address} answered {SERVER_DOCUMENT} with status {status}"),
        );
    }
    let answered_id = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|document| document.get("id")?.as_str().map(str::to_owned));
    match answered_id {
        Some(answered) if answered == id => check_ready(address, id).await,
        Some(answered) => Finding::new(
            Level::Problem,
            format!(
                "the server at {address} answers as {answered}, but the settings say {id}; restart it to use these settings, or check that it is this server"
            ),
        ),
        None => Finding::new(
            Level::Problem,
            format!("the server at {address} answered {SERVER_DOCUMENT} without an id"),
        ),
    }
}

/// Asks the running server's `/readyz` whether every module can answer, and names the ones
/// that can't, with their reasons.
async fn check_ready(address: SocketAddr, id: &str) -> Finding {
    let running = format!("the server at {address} is running and answers as {id}");
    let Ok(Ok((status, body))) = timeout(WAIT, fetch(address, "/readyz")).await else {
        return Finding::new(
            Level::Warning,
            format!("{running}, but /readyz didn't answer"),
        );
    };
    match serde_json::from_str::<ReadyReport>(&body) {
        Ok(report) if status == 200 && report.ready => {
            Finding::new(Level::Ok, format!("{running}, and every module is ready"))
        }
        Ok(report) if !report.not_ready.is_empty() => {
            let reasons: Vec<String> = report
                .not_ready
                .iter()
                .map(|module| format!("{}: {}", module.module, module.reason))
                .collect();
            Finding::new(
                Level::Problem,
                format!(
                    "{running}, but not every module is ready ({})",
                    reasons.join("; ")
                ),
            )
        }
        _ => Finding::new(
            Level::Problem,
            format!("{running}, but /readyz answered status {status} without a readiness report"),
        ),
    }
}

#[derive(Debug)]
enum FetchError {
    NotRunning,
    Unreadable(String),
}

/// A plain HTTP/1.1 request for the server document. The server is local and speaks plain
/// HTTP, so this needs no HTTP client.
async fn fetch(address: SocketAddr, path: &str) -> Result<(u16, String), FetchError> {
    let mut stream = TcpStream::connect(address)
        .await
        .map_err(|_| FetchError::NotRunning)?;
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {address}\r\nAccept: application/json\r\nUser-Agent: wayline-doctor\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(request.as_bytes())
        .await
        .map_err(|error| FetchError::Unreadable(error.to_string()))?;
    let mut bytes = Vec::new();
    stream
        .take(1 << 20)
        .read_to_end(&mut bytes)
        .await
        .map_err(|error| FetchError::Unreadable(error.to_string()))?;
    parse_response(&bytes).map_err(FetchError::Unreadable)
}

/// The status and body of an HTTP/1.1 response, undoing chunked transfer encoding.
pub(crate) fn parse_response(bytes: &[u8]) -> Result<(u16, String), String> {
    let end = find(bytes, b"\r\n\r\n").ok_or("the response has no end of headers")?;
    let head = String::from_utf8_lossy(&bytes[..end]);
    let body = &bytes[end + 4..];
    let mut lines = head.split("\r\n");
    let status = lines
        .next()
        .and_then(|line| line.split(' ').nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or("the response has no status")?;
    let chunked = lines.any(|line| {
        line.split_once(':').is_some_and(|(name, value)| {
            name.trim().eq_ignore_ascii_case("transfer-encoding")
                && value.to_ascii_lowercase().contains("chunked")
        })
    });
    let body = if chunked {
        unchunk(body)?
    } else {
        body.to_vec()
    };
    let body = String::from_utf8(body).map_err(|_| "the body is not UTF-8")?;
    Ok((status, body))
}

/// Where `needle` first starts in `haystack`.
fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

/// Joins the chunks of a chunked body. Sizes count bytes, so this works on bytes.
fn unchunk(mut rest: &[u8]) -> Result<Vec<u8>, String> {
    let mut body = Vec::new();
    loop {
        let line_end = find(rest, b"\r\n").ok_or("a chunk has no size")?;
        let size_line = String::from_utf8_lossy(&rest[..line_end]);
        let size = usize::from_str_radix(size_line.split(';').next().unwrap_or("").trim(), 16)
            .map_err(|_| "a chunk size is not a number")?;
        let after = &rest[line_end + 2..];
        if size == 0 {
            return Ok(body);
        }
        let chunk = after.get(..size).ok_or("a chunk is cut short")?;
        body.extend_from_slice(chunk);
        rest = after
            .get(size..)
            .and_then(|tail| tail.strip_prefix(b"\r\n"))
            .ok_or("a chunk is cut short")?;
    }
}

#[cfg(test)]
mod tests {
    use std::{
        fs,
        net::SocketAddr,
        path::PathBuf,
        sync::{
            Arc,
            atomic::{AtomicU64, Ordering},
        },
        time::{SystemTime, UNIX_EPOCH},
    };

    use tokio::net::TcpListener;
    use wayline_build::{
        stage::{Context, Stage},
        stages,
    };
    use wayline_kit::{DataSettings, Metrics, Settings, Shared};
    use wayline_server::{App, build_modules, router};

    use super::{
        CURRENT_LINK, Level, TRANSIT_FOLDER, ZONES_FILE, check_built_data, check_coverage,
        check_data_folder, check_extract, check_planner_zones, check_running, check_sync_tools,
        local_address, parse_response, review, review_data,
    };

    fn temp_path(name: &str) -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        std::env::temp_dir().join(format!(
            "wayline-doctor-{name}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ))
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("the clock is after 1970")
                .as_nanos();
            let path =
                std::env::temp_dir().join(format!("wayline-doctor-{}-{nanos}", std::process::id()));
            fs::create_dir_all(&path).expect("a temporary folder");
            Self(path)
        }

        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn settings(text: &str) -> Settings {
        Settings::from_toml(text).expect("valid settings")
    }

    #[test]
    fn the_defaults_need_a_look_before_going_public() {
        let findings = review(&Settings::default());
        let text: Vec<_> = findings
            .iter()
            .map(|finding| finding.message.as_str())
            .collect();
        assert!(
            findings
                .iter()
                .all(|finding| finding.level == Level::Warning)
        );
        for part in [
            "identity.id",
            "operator",
            "contact",
            "coverage",
            "privacy_policy_url",
        ] {
            assert!(
                text.iter().any(|line| line.contains(part)),
                "nothing about {part}"
            );
        }
    }

    #[test]
    fn a_filled_in_server_has_nothing_to_fix() {
        let findings = review(&settings(
            r#"
[server.identity]
id = "maps.example.org"
operator = "Example Group"
contact = "maps@example.org"
coverage = [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]]
privacy_policy_url = "https://maps.example.org/privacy"
"#,
        ));
        assert_eq!(findings, vec![]);
    }

    #[test]
    fn warns_when_accounts_cookie_path_does_not_match_the_web_path() {
        let findings = review(&settings(
            r#"
[modules.accounts]
enabled = true

[web]
base_path = "/wayline/"
"#,
        ));
        let warning = "accounts cookie_path is / but the web app is served under /wayline/; set modules.accounts.cookie_path to the same path";
        assert!(
            findings
                .iter()
                .any(|finding| { finding.level == Level::Warning && finding.message == warning })
        );

        let disabled = review(&settings(
            r#"
[modules.accounts]
enabled = false

[web]
base_path = "/wayline/"
"#,
        ));
        assert!(
            disabled
                .iter()
                .all(|finding| !finding.message.contains("accounts cookie_path"))
        );
    }

    #[test]
    fn a_missing_wikimedia_app_is_only_mentioned() {
        let about_photos = |text: &str| {
            let mut findings = review(&settings(text));
            findings.retain(|finding| finding.message.contains("add photos"));
            findings
        };
        let without = about_photos("[modules.context]\nenabled = true\n");
        assert_eq!(without.len(), 1);
        assert_eq!(without[0].level, Level::Ok);
        assert!(without[0].message.contains("Commons' own upload page"));
        assert!(without[0].message.contains("Register your apps"));

        let with = about_photos("[modules.context]\nwikimedia_client_id = \"abc\"\n");
        assert_eq!(with.len(), 1);
        assert_eq!(with[0].level, Level::Ok);
        assert!(!with[0].message.contains("Commons' own upload page"));

        assert_eq!(about_photos("[modules.context]\nenabled = false\n"), []);
        assert_eq!(about_photos(""), []);
    }

    #[test]
    fn public_metrics_are_a_problem() {
        let findings = review(&settings(
            "[server]\nmetrics_listen = \"203.0.113.5:8101\"\n",
        ));
        assert!(
            findings
                .iter()
                .any(|finding| finding.level == Level::Problem
                    && finding.message.contains("metrics"))
        );
        let everywhere = review(&settings("[server]\nmetrics_listen = \"0.0.0.0:8101\"\n"));
        assert!(
            everywhere
                .iter()
                .any(|finding| finding.level == Level::Warning
                    && finding.message.contains("metrics"))
        );
    }

    #[test]
    fn an_empty_data_folder_has_no_data_findings() {
        let settings = DataSettings {
            stages: vec!["unknown".into()],
            ..DataSettings::default()
        };
        assert!(review_data(&settings).is_empty());
    }

    #[tokio::test]
    async fn says_when_parts_of_the_server_cover_different_areas() {
        let square = |size: u8| {
            format!(
                "[[[0.0, 0.0], [{size}.0, 0.0], [{size}.0, {size}.0], [0.0, {size}.0], [0.0, 0.0]]]"
            )
        };
        let found = async |module: u8, cut: u8, source: &str| {
            let mut settings = settings(&format!(
                "[server.identity]\ncoverage = {}\n[data.basemap]\nsource = \"{source}\"\narchive = \"map.pmtiles\"\nbbox = [0.0, 0.0, {cut}.0, {cut}.0]\n[modules.search]\ncoverage = {}\n",
                square(2),
                square(module)
            ));
            // As `wayline doctor` builds them: read and checked, and nothing started.
            let modules = build_modules(&mut settings, &Shared::new(), true)
                .await
                .expect("modules");
            check_coverage(&settings, &modules.coverage())
        };
        let remote = "https://example.org/world.pmtiles";
        assert_eq!(found(2, 2, remote).await, []);
        let smaller = found(1, 2, remote).await;
        assert_eq!(smaller.len(), 1);
        assert_eq!(smaller[0].level, Level::Ok);
        assert!(smaller[0].message.ends_with(": search"));
        let wider = found(3, 1, remote).await;
        assert_eq!(wider.len(), 2);
        assert!(wider.iter().all(|finding| finding.level == Level::Warning));
        assert!(wider[1].message.starts_with("data.basemap.bbox"));
        assert_eq!(found(2, 1, "/srv/world.pmtiles").await, []);
    }

    #[test]
    fn checks_that_an_extract_source_is_configured() {
        let found = check_extract(&DataSettings::default());
        assert_eq!(found.level, Level::Problem);
        assert_eq!(
            found.message,
            "data sync has nothing to build from: set data.areas, data.extract or data.extract_url"
        );

        let from_url = DataSettings {
            extract_url: "https://example.org/map.osm.pbf".into(),
            ..DataSettings::default()
        };
        assert_eq!(check_extract(&from_url).level, Level::Ok);
    }

    #[test]
    fn a_missing_local_extract_is_a_problem_naming_the_file() {
        let extract = temp_path("missing-extract");
        let settings = DataSettings {
            extract: extract.display().to_string(),
            ..DataSettings::default()
        };
        let found = check_extract(&settings);
        assert_eq!(found.level, Level::Problem);
        assert!(found.message.contains(&extract.display().to_string()));
    }

    #[test]
    fn a_folder_without_current_has_not_been_built_yet() {
        let folder = temp_path("no-current");
        std::fs::create_dir_all(&folder).expect("a temporary data folder");
        let found = check_built_data(&folder);
        assert_eq!(found.level, Level::Warning);
        assert_eq!(
            found.message,
            "no data has been built yet; run `wayline data sync`"
        );
        std::fs::remove_dir_all(folder).expect("remove temporary data folder");
    }

    #[cfg(unix)]
    #[test]
    fn a_broken_current_link_is_a_problem() {
        use std::os::unix::fs::symlink;

        let folder = temp_path("broken-current");
        std::fs::create_dir_all(&folder).expect("a temporary data folder");
        let missing_release = folder.join("gone");
        symlink(
            &missing_release,
            folder.join(wayline_build::sync::CURRENT_LINK),
        )
        .expect("a broken current link");
        let found = check_built_data(&folder);
        assert_eq!(found.level, Level::Problem);
        assert!(found.message.contains("current"));
        assert!(found.message.contains("doesn't exist"));
        std::fs::remove_dir_all(folder).expect("remove temporary data folder");
    }

    #[test]
    fn checks_the_data_folder_without_creating_a_missing_one() {
        let root = temp_path("folder");
        let folder = root.join("data");
        std::fs::create_dir_all(&root).expect("a temporary parent");
        let found = check_data_folder(&folder);
        assert_eq!(found.level, Level::Warning, "{}", found.message);
        assert!(found.message.contains("sync can create it"));
        assert!(!folder.exists());
        std::fs::create_dir(&folder).expect("the data folder");
        let found = check_data_folder(&folder);
        assert_eq!(found.level, Level::Ok, "{}", found.message);
        assert!(found.message.contains("is writable"));
        assert_eq!(
            std::fs::read_dir(&folder).expect("the data folder").count(),
            0
        );
        std::fs::remove_dir_all(root).expect("remove temporary folders");
    }

    #[derive(Debug)]
    struct NeedsMissingTool;

    impl Stage for NeedsMissingTool {
        fn name(&self) -> &'static str {
            "doctor-test"
        }

        fn version(&self) -> u32 {
            1
        }

        fn inputs(&self, _: &Context) -> Vec<PathBuf> {
            Vec::new()
        }

        fn outputs(&self, _: &Context) -> Vec<PathBuf> {
            Vec::new()
        }

        fn tools(&self) -> &'static [&'static str] {
            &["wayline-doctor-test-tool-that-does-not-exist"]
        }

        fn run(&self, _: &Context) -> anyhow::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn checks_the_tools_required_by_data_stages() {
        let missing = check_sync_tools(&[&NeedsMissingTool]);
        assert_eq!(missing.level, Level::Problem, "{}", missing.message);
        assert!(
            missing
                .message
                .contains("wayline-doctor-test-tool-that-does-not-exist")
        );

        let found = check_sync_tools(&stages::all());
        assert_eq!(found.level, Level::Ok, "{}", found.message);
    }

    #[test]
    fn checks_the_current_release_manifest() {
        let folder = TempDir::new();
        let current = folder.path().join("current");
        fs::create_dir_all(&current).expect("a current release");
        let mut settings = Settings::default();
        settings.data.folder = folder.path().display().to_string();

        let findings = review(&settings);
        assert!(findings.iter().any(|finding| {
            finding.level == Level::Warning
                && finding.message.contains("current/release.json")
                && finding.message.contains("missing or unreadable")
        }));

        fs::write(
            current.join("release.json"),
            r#"{"id":"release","created":"2026-01-01T00:00:00Z","builder":"test","fingerprint":"abc","stages":[],"files":[]}"#,
        )
        .expect("a manifest");
        assert!(
            review(&settings)
                .iter()
                .all(|finding| !finding.message.contains("current/release.json"))
        );
    }

    #[test]
    fn missing_module_paths_are_problems_named_by_setting() {
        let folder = TempDir::new();
        let search = folder.path().join("index");
        let places = folder.path().join("places.sqlite");
        let mut settings = Settings::default();
        settings.modules.insert(
            "search".to_owned(),
            toml::Table::from_iter([(
                "index".to_owned(),
                toml::Value::String(search.display().to_string()),
            )]),
        );
        settings.modules.insert(
            "places".to_owned(),
            toml::Table::from_iter([(
                "store".to_owned(),
                toml::Value::String(places.display().to_string()),
            )]),
        );

        let findings = review(&settings);
        for setting in ["modules.search.index", "modules.places.store"] {
            assert!(findings.iter().any(|finding| {
                finding.level == Level::Problem && finding.message.contains(setting)
            }));
        }
    }

    #[test]
    fn a_web_root_without_index_is_a_problem() {
        let folder = TempDir::new();
        let mut settings = Settings::default();
        settings.web.root = folder.path().display().to_string();

        assert!(review(&settings).iter().any(|finding| {
            finding.level == Level::Problem
                && finding.message.contains("web.root")
                && finding
                    .message
                    .contains(&folder.path().display().to_string())
        }));

        fs::write(folder.path().join("index.html"), "<!doctype html>").expect("an index");
        assert!(
            review(&settings)
                .iter()
                .all(|finding| !finding.message.contains("web.root"))
        );
    }

    #[test]
    fn a_missing_fallback_folder_is_a_problem() {
        let folder = TempDir::new();
        fs::write(folder.path().join("index.html"), "<!doctype html>").expect("an index");
        let mut settings = Settings::default();
        settings.web.root = folder.path().display().to_string();
        settings.web.fallback = vec![folder.path().join("old").display().to_string()];

        assert!(review(&settings).iter().any(|finding| {
            finding.level == Level::Problem && finding.message.contains("web.fallback")
        }));

        fs::create_dir(folder.path().join("old")).expect("a folder");
        assert!(
            review(&settings)
                .iter()
                .all(|finding| !finding.message.contains("web.fallback"))
        );
    }

    #[test]
    fn asks_every_address_through_this_machine() {
        let any: SocketAddr = "0.0.0.0:8100".parse().expect("an address");
        assert_eq!(
            local_address(any),
            "127.0.0.1:8100".parse().expect("an address")
        );
        let any6: SocketAddr = "[::]:8100".parse().expect("an address");
        assert_eq!(
            local_address(any6),
            "[::1]:8100".parse().expect("an address")
        );
        let set: SocketAddr = "10.0.0.2:8100".parse().expect("an address");
        assert_eq!(local_address(set), set);
    }

    #[test]
    fn reads_plain_and_chunked_answers() {
        let plain = b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}";
        assert_eq!(parse_response(plain), Ok((200, "{}".to_owned())));
        let chunked =
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\n{\"a\r\n4\r\n\":1}\r\n0\r\n\r\n";
        assert_eq!(parse_response(chunked), Ok((200, "{\"a\":1}".to_owned())));
        assert!(parse_response(b"nonsense").is_err());
    }

    #[test]
    fn chunk_sizes_count_bytes() {
        // "é" is two bytes, so a chunk size of 4 covers "{é}" without the closing quote.
        let chunked = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{\"é\r\n2\r\n\"}\r\n0\r\n\r\n";
        assert_eq!(
            parse_response(chunked.as_bytes()),
            Ok((200, "{\"é\"}".to_owned()))
        );
        // A size larger than everything that follows: the chunk is cut short.
        let cut = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nff\r\n{\"é\"}\r\n0\r\n\r\n";
        assert!(
            parse_response(cut.as_bytes())
                .is_err_and(|error| error.contains("a chunk is cut short"))
        );
    }

    #[test]
    fn listening_on_every_address_behind_a_proxy_needs_a_look() {
        let open = review(&settings("[server]\nlisten = \"0.0.0.0:8100\"\n"));
        assert!(
            open.iter().any(|finding| finding.level == Level::Warning
                && finding.message.contains("server.listen"))
        );
        let direct = review(&settings(
            "[server]\nlisten = \"0.0.0.0:8100\"\nbehind_proxy = false\n",
        ));
        assert!(
            !direct
                .iter()
                .any(|finding| finding.message.contains("server.listen"))
        );
    }

    async fn start(settings: Settings) -> SocketAddr {
        let mut settings = settings;
        let modules = build_modules(&mut settings, &Shared::new(), false)
            .await
            .expect("modules");
        let app = Arc::new(App::new(
            settings.server,
            modules,
            Arc::new(Metrics::default()),
        ));
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
        let address = listener.local_addr().expect("an address");
        tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                router(app).into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });
        address
    }

    #[tokio::test]
    async fn checks_which_server_is_running() {
        let address = start(Settings::default()).await;
        let found = check_running(address, "wayline.test").await;
        assert_eq!(found.level, Level::Ok, "{}", found.message);
        let other = check_running(address, "maps.example.org").await;
        assert_eq!(other.level, Level::Problem, "{}", other.message);
    }

    #[tokio::test]
    async fn names_the_modules_that_are_not_ready() {
        let closed = TcpListener::bind("127.0.0.1:0").await.expect("a port");
        let valhalla = closed.local_addr().expect("an address");
        drop(closed);
        let mut settings = Settings::default();
        settings.modules.insert(
            "routing".to_owned(),
            toml::Table::from_iter([(
                "valhalla_url".to_owned(),
                toml::Value::String(format!("http://{valhalla}")),
            )]),
        );
        let address = start(settings).await;
        let found = check_running(address, "wayline.test").await;
        assert_eq!(found.level, Level::Problem, "{}", found.message);
        assert!(found.message.contains("routing: "), "{}", found.message);
        let ready = check_running(start(Settings::default()).await, "wayline.test").await;
        assert!(
            ready.message.ends_with("every module is ready"),
            "{}",
            ready.message
        );
    }

    #[tokio::test]
    async fn a_stopped_server_is_only_a_warning() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a port");
        let address = listener.local_addr().expect("an address");
        drop(listener);
        let found = check_running(address, "wayline.test").await;
        assert_eq!(found.level, Level::Warning, "{}", found.message);
    }

    #[test]
    fn a_planner_with_old_zone_rules_is_reported() {
        let folder = temp_path("planner-zones");
        let transit = folder.join(CURRENT_LINK).join(TRANSIT_FOLDER);
        assert_eq!(check_planner_zones(&folder), None);
        fs::create_dir_all(&transit).expect("a folder");
        let finding = |report: &str| {
            fs::write(transit.join(ZONES_FILE), report).expect("a report");
            check_planner_zones(&folder).expect("a finding")
        };
        let corrected =
            finding(r#"{"corrected":{"America/Edmonton":"Etc/GMT+6"},"uncorrected":[]}"#);
        assert_eq!(corrected.level, Level::Ok);
        assert!(corrected.message.contains("America/Edmonton"));
        let uncorrected = finding(r#"{"corrected":{},"uncorrected":["Europe/Example"]}"#);
        assert_eq!(uncorrected.level, Level::Warning);
        assert!(uncorrected.message.contains("Europe/Example"));
        let _ = fs::remove_dir_all(&folder);
    }

    #[test]
    fn remote_release_skips_extract_and_tool_checks() {
        let folder = temp_path("remote-release");
        fs::create_dir_all(&folder).expect("create folder");
        let data = DataSettings {
            folder: folder.display().to_string(),
            release_url: "https://releases.example.org/data".to_owned(),
            ..DataSettings::default()
        };
        let findings = review_data(&data);
        assert!(
            findings
                .iter()
                .any(|f| f.level == Level::Ok && f.message.contains("releases.example.org")),
            "{findings:?}"
        );
        assert!(
            !findings.iter().any(|f| f.level == Level::Problem),
            "{findings:?}"
        );
        let _ = fs::remove_dir_all(&folder);
    }

    #[test]
    fn data_status_reports_source_age_and_failed_download() {
        use super::check_data_status;
        use wayline_build::{
            download::{LastSync, now_rfc3339, write_last_sync},
            sync::{MANIFEST_FILE, Manifest, RELEASE_FORMAT_VERSION},
        };

        let folder = temp_path("data-status");
        let release = folder.join("releases").join("rel-1");
        fs::create_dir_all(&release).expect("release folder");
        let data = DataSettings {
            folder: folder.display().to_string(),
            release_url: "https://releases.example.org/data".to_owned(),
            ..DataSettings::default()
        };

        // Failed download with no current release is a Problem.
        write_last_sync(
            &folder,
            &LastSync {
                source: "https://releases.example.org/data".to_owned(),
                finished_at: "2026-12-25T10:00:00Z".to_owned(),
                release_id: None,
                ok: false,
                error: Some("connection reset".to_owned()),
            },
        )
        .expect("write last sync");
        let findings = check_data_status(&folder, &data);
        assert_eq!(findings.len(), 1);
        assert_eq!(findings[0].level, Level::Problem);
        assert!(findings[0].message.contains("connection reset"));

        // With a current release present, the failed download becomes a Warning and age/source show.
        let write_manifest = |created: String| {
            let manifest = Manifest {
                format: RELEASE_FORMAT_VERSION,
                id: "rel-1".to_owned(),
                created,
                builder: "wayline test".to_owned(),
                fingerprint: "fp".to_owned(),
                stages: vec![],
                sources: vec![],
                files: vec![],
            };
            fs::write(
                release.join(MANIFEST_FILE),
                serde_json::to_vec(&manifest).expect("json"),
            )
            .expect("write manifest");
        };
        write_manifest(now_rfc3339());
        std::os::unix::fs::symlink("releases/rel-1", folder.join(CURRENT_LINK)).expect("symlink");

        let findings = check_data_status(&folder, &data);
        assert!(
            findings.iter().any(|f| {
                f.level == Level::Ok
                    && f.message.contains("rel-1")
                    && f.message.contains("releases.example.org")
            }),
            "{findings:?}"
        );
        assert!(
            findings
                .iter()
                .any(|f| f.level == Level::Warning && f.message.contains("connection reset")),
            "{findings:?}"
        );

        // A release older than 30 days triggers a staleness Warning.
        write_manifest("2025-01-01T00:00:00Z".to_owned());
        let findings = check_data_status(&folder, &data);
        assert!(
            findings
                .iter()
                .any(|f| f.level == Level::Warning && f.message.contains("days old")),
            "{findings:?}"
        );

        let _ = fs::remove_dir_all(&folder);
    }
}
