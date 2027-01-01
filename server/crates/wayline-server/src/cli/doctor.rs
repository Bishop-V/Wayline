//! `wayline doctor`: says what to fix before a server goes public.
//!
//! It reads the settings, checks them as `wayline check` does, looks for settings that are
//! valid but not ready for the public, and asks the running server on its local address
//! which server it is. It can't see the server from outside; it prints the command that does.

mod built;
mod running;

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
use built::review_data;
#[cfg(test)]
use built::{
    check_built_data, check_data_folder, check_data_status, check_extract, check_planner_zones,
    check_sync_tools,
};
use running::check_running;
pub(crate) use running::local_address;
#[cfg(test)]
use running::parse_response;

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

/// Options for `wayline doctor`.
#[derive(Debug, clap::Args)]
pub(crate) struct DoctorArgs {
    /// Print the findings as JSON, for scripts and monitoring.
    #[arg(long)]
    json: bool,
    /// Exit with 1 on warnings too, not only on problems.
    #[arg(long)]
    strict: bool,
}

impl Level {
    fn name(self) -> &'static str {
        match self {
            Level::Ok => "ok",
            Level::Warning => "warning",
            Level::Problem => "problem",
        }
    }
}

impl DoctorArgs {
    /// Whether the findings are wanted as JSON.
    pub(crate) fn json(&self) -> bool {
        self.json
    }
}

fn show_json(ok: bool, findings: &[Finding]) {
    let items: Vec<_> = findings
        .iter()
        .map(|finding| serde_json::json!({"level": finding.level.name(), "message": finding.message}))
        .collect();
    let out = serde_json::json!({"ok": ok, "findings": items});
    show(&format!("{out}\n"));
}

/// `doctor --json`'s answer when the settings don't load, with nothing else to look at.
pub(crate) fn show_not_loaded(message: &str) {
    show_json(false, &[Finding::new(Level::Problem, message)]);
}

pub(crate) async fn run(
    mut settings: Settings,
    path: Option<&Path>,
    args: &DoctorArgs,
) -> ExitCode {
    let spinner = super::ui::Spinner::start("Checking settings");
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
    spinner.set_label("Checking modules");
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
    spinner.set_label("Checking data");
    findings.extend(review_data(&settings.data));
    spinner.set_label("Checking running server");
    findings.push(check_running(settings.server.listen, &settings.server.identity.id).await);
    spinner.set_label("Checking for newer release");
    findings.push(newer_release().await);
    spinner.clear();

    let failed = |findings: &[Finding]| {
        findings.iter().any(|finding| {
            finding.level == Level::Problem || (args.strict && finding.level == Level::Warning)
        })
    };
    if args.json {
        show_json(!failed(&findings), &findings);
        return if failed(&findings) {
            ExitCode::FAILURE
        } else {
            ExitCode::SUCCESS
        };
    }

    let style = super::ui::Style::stdout();
    let mut text = String::new();
    let (mut ok_count, mut warn_count, mut problem_count) = (0_usize, 0_usize, 0_usize);
    if style.color {
        text.push_str(&format!(
            "{} {}\n\n",
            style.cyan_bold("wayline"),
            style.bold("doctor")
        ));
    }
    for finding in &findings {
        let label = match finding.level {
            Level::Ok => {
                ok_count += 1;
                if style.color {
                    style.green("✓ ok     ")
                } else {
                    "ok".to_owned()
                }
            }
            Level::Warning => {
                warn_count += 1;
                if style.color {
                    style.yellow("! warning")
                } else {
                    "warning".to_owned()
                }
            }
            Level::Problem => {
                problem_count += 1;
                if style.color {
                    style.red_bold("✗ problem")
                } else {
                    "problem".to_owned()
                }
            }
        };
        if style.color {
            text.push_str(&format!("  {label}  {}\n", finding.message));
        } else {
            text.push_str(&format!("{label}: {}\n", finding.message));
        }
    }
    if style.color {
        let summary = format!(
            "{ok_count} ok · {warn_count} warning{} · {problem_count} problem{}",
            if warn_count == 1 { "" } else { "s" },
            if problem_count == 1 { "" } else { "s" },
        );
        text.push_str(&format!("\n  {}\n", style.dim(&summary)));
    }
    let id = &settings.server.identity.id;
    if !is_test_id(id) {
        let cmd = format!("curl https://{id}{SERVER_DOCUMENT}");
        if style.color {
            text.push_str(&format!(
                "\n  {}\n    {}\n",
                style.dim("Once the server is public, this shows what apps see:"),
                style.cyan(&cmd)
            ));
        } else {
            text.push_str(&format!(
                "\nOnce the server is public, this shows what apps see:\n  {cmd}\n"
            ));
        }
    }
    show(&text);
    if failed(&findings) {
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

#[cfg(test)]
mod tests;
