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
            .any(|finding| finding.level == Level::Problem && finding.message.contains("metrics"))
    );
    let everywhere = review(&settings("[server]\nmetrics_listen = \"0.0.0.0:8101\"\n"));
    assert!(
        everywhere
            .iter()
            .any(|finding| finding.level == Level::Warning && finding.message.contains("metrics"))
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
    let chunked =
        "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{\"é\r\n2\r\n\"}\r\n0\r\n\r\n";
    assert_eq!(
        parse_response(chunked.as_bytes()),
        Ok((200, "{\"é\"}".to_owned()))
    );
    // A size larger than everything that follows: the chunk is cut short.
    let cut = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nff\r\n{\"é\"}\r\n0\r\n\r\n";
    assert!(
        parse_response(cut.as_bytes()).is_err_and(|error| error.contains("a chunk is cut short"))
    );
}

#[test]
fn listening_on_every_address_behind_a_proxy_needs_a_look() {
    let open = review(&settings("[server]\nlisten = \"0.0.0.0:8100\"\n"));
    assert!(open.iter().any(
        |finding| finding.level == Level::Warning && finding.message.contains("server.listen")
    ));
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
    let corrected = finding(r#"{"corrected":{"America/Edmonton":"Etc/GMT+6"},"uncorrected":[]}"#);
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
