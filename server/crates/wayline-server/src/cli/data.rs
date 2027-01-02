//! `wayline data sync`: builds the server's data from the `[data]` settings and points
//! `current` at the new release. The work itself is in `wayline_build::sync`.

use std::{
    fs,
    path::{Path, PathBuf},
    process::ExitCode,
    sync::Arc,
    time::Instant,
};

use wayline_build::{
    areas::{AREAS_FOLDER, OUTLINE_FILE, Wanted, outline_rings},
    download::{DownloadPlan, DownloadReport, LastSync, download_release, write_last_sync},
    export::{ExportOptions, export_release},
    progress::{Reporter, with_reporter},
    stage::{Outcome, Stage},
    stages::{
        self, Basemap, BasemapPlan, COVERAGE_FILE, Coverage, MainRoads, MapAssets, PackPlan, Packs,
        PacksPlan, PlaceOverviews, PlaceReviews, Routing, RoutingPlan, SideStreets, Transit,
        TransitPlan,
    },
    sync::{CURRENT_LINK, Extract, INPUTS_FOLDER, Plan, Report, missing_stages, sync},
};
use wayline_kit::{DataSettings, Settings, find_area};

use crate::cli::{say, ui};

/// Options for `wayline data sync`.
#[derive(Debug, clap::Args)]
pub(crate) struct SyncArgs {
    /// Run every stage even if it is up to date, and make a new release.
    #[arg(long)]
    pub(crate) force: bool,
    /// Don't ask the running server to load a new release; reload it yourself.
    #[arg(long)]
    pub(crate) no_reload: bool,
}

/// Options for `wayline data export`.
#[derive(Debug, clap::Args)]
pub(crate) struct ExportArgs {
    /// Finished release folder to export. Defaults to `<data.folder>/current`.
    #[arg(long, value_name = "PATH")]
    pub(crate) release: Option<PathBuf>,
    /// Destination directory for the exported release.
    #[arg(long, value_name = "DIR")]
    pub(crate) output: PathBuf,
    /// Write files directly under `--output` using flat asset names and record `asset` in
    /// `release.json`, for hosts without nested paths (such as release assets).
    #[arg(long)]
    pub(crate) flat: bool,
}

/// Runs `wayline data export`.
pub(crate) fn run_export(data: &DataSettings, args: &ExportArgs) -> ExitCode {
    let release = match &args.release {
        Some(path) => path.clone(),
        None if !data.folder.is_empty() => Path::new(&data.folder).join(CURRENT_LINK),
        None => {
            say("set --release <PATH> or configure data.folder");
            return ExitCode::from(2);
        }
    };
    ui::header("data export", Some(&args.output.display().to_string()));
    let options = ExportOptions {
        release,
        output: args.output.clone(),
        flat: args.flat,
    };
    let reporter: Arc<dyn Reporter> = Arc::new(ui::BuildReporter::new());
    let started = Instant::now();
    let result = with_reporter(reporter, || export_release(&options));
    match result {
        Ok(report) => {
            ui::ok(&format!(
                "Exported release {} ({} files, {}) to {} in {}",
                report.release_id,
                report.files,
                ui::format_bytes(report.bytes),
                options.output.display(),
                ui::format_duration(started.elapsed()),
            ));
            ExitCode::SUCCESS
        }
        Err(error) => {
            ui::err(&format!("data export failed: {error:#}"));
            ExitCode::FAILURE
        }
    }
}

/// The areas `data.areas` names, as sync takes them.
fn wanted(data: &DataSettings) -> Result<Vec<Wanted>, String> {
    data.areas
        .iter()
        .map(|name| {
            let area = find_area(name).map_err(|error| format!("data.areas: {error}"))?;
            Ok(Wanted {
                name: area.name.clone(),
                path: area.path.clone(),
                city: area.city.clone(),
            })
        })
        .collect()
}

/// Where sync keeps the outline of the areas it builds.
fn outline(data: &DataSettings) -> Option<PathBuf> {
    (!data.areas.is_empty()).then(|| {
        Path::new(&data.folder)
            .join(INPUTS_FOLDER)
            .join(AREAS_FOLDER)
            .join(OUTLINE_FILE)
    })
}

/// The plan for a sync, or why the settings can't make one.
fn plan(data: &DataSettings, force: bool) -> Result<Plan, String> {
    if data.folder.is_empty() {
        return Err(
            "data.folder isn't set; it names the folder sync writes into, such as /var/lib/wayline/data"
                .into(),
        );
    }
    let areas = wanted(data)?;
    let extract = match (data.extract.is_empty(), data.extract_url.is_empty()) {
        (true, true) if !areas.is_empty() => Extract::Areas(areas),
        (false, _) => Extract::File(PathBuf::from(&data.extract)),
        (true, false) => Extract::Url(data.extract_url.clone()),
        (true, true) => {
            return Err(
                "set data.areas to the areas to build, data.extract to a .osm.pbf file, or data.extract_url to download one"
                    .into(),
            );
        }
    };
    Ok(Plan {
        folder: PathBuf::from(&data.folder),
        extract,
        keep_releases: usize::try_from(data.keep_releases).unwrap_or(usize::MAX),
        force,
    })
}

/// States the coverage of the areas built, unless the settings state one by hand. A server
/// that hasn't synced yet states none.
pub(crate) fn coverage_from_areas(settings: &mut Settings) {
    if settings.data.areas.is_empty() || !settings.server.identity.coverage.is_empty() {
        return;
    }
    let path = Path::new(&settings.data.folder)
        .join(CURRENT_LINK)
        .join(COVERAGE_FILE);
    if path.is_file() {
        match outline_rings(&path) {
            Ok(rings) => settings.server.identity.coverage = rings,
            Err(error) => say(&format!("couldn't read the areas' coverage: {error:#}")),
        }
    }
}

/// The stages named in the settings, in the build's order, or every stage. `place-reviews`
/// (Mangrove reviews of the places) runs before `search-index` so positive reviews are indexed.
/// `map-assets` (the map's fonts and icons) comes after the stages that read the extract, and the
/// `basemap` stage after them when `[data.basemap]` names a source. The `packs` stage is last,
/// because it cuts what the others made, when `[data.packs]` names areas.
#[cfg(test)]
fn chosen_stages(data: &DataSettings) -> Result<Vec<&'static dyn Stage>, String> {
    choose(data, every_stage(data))
}

/// Every stage these settings could run, in the build's order.
fn every_stage(data: &DataSettings) -> Vec<&'static dyn Stage> {
    let mut all = stages::all();
    if let Some(position) = all.iter().position(|stage| stage.name() == "search-index") {
        all.insert(position, &PlaceReviews::MANGROVE);
    } else {
        all.push(&PlaceReviews::MANGROVE);
    }
    if !data.main_roads.source.is_empty()
        && let Some(slot) = all.iter_mut().find(|stage| stage.name() == "main-roads")
    {
        let stage: &'static MainRoads = Box::leak(Box::new(MainRoads::with_source(
            data.main_roads.source.clone(),
        )));
        *slot = stage;
    }
    // The command runs once and exits, so stages made from settings simply live as long as it does.
    if data.routing.enabled {
        all.push(Box::leak(Box::new(Routing::new(RoutingPlan {
            listen: data.routing.listen.clone(),
            source: data.routing.source.clone(),
            graph: data.routing.graph.clone(),
        }))));
    }
    if data.transit.enabled {
        all.push(Box::leak(Box::new(Transit::new(TransitPlan {
            motis: data.transit.motis.clone(),
            listen: data.transit.listen.clone(),
            feeds: data.transit.feeds.clone(),
            source: data.transit.source.clone(),
        }))));
    }
    all.push(&PlaceOverviews::WIKIMEDIA);
    all.push(&MapAssets::PROTOMAPS);
    if !data.basemap.source.is_empty() {
        let basemap = &data.basemap;
        // The command runs once and exits, so the stage simply lives as long as it does.
        let stage: &'static Basemap = Box::leak(Box::new(Basemap::new(BasemapPlan {
            source: basemap.source.clone(),
            archive: basemap.archive.clone(),
            boundaries: basemap.boundaries.clone(),
            // With no area of its own, the basemap keeps to the areas built.
            outline: outline(data)
                .filter(|_| basemap.boundaries.is_empty() && basemap.bbox.is_none()),
            bbox: basemap.bbox,
            max_zoom: basemap.max_zoom,
        })));
        all.push(stage);
        if data.side_streets {
            let streets: &'static SideStreets =
                Box::leak(Box::new(SideStreets::new(basemap.archive.clone())));
            all.push(streets);
        }
    }
    if !data.packs.is_empty() {
        let packs = data
            .packs
            .iter()
            .map(|(id, pack)| {
                let plan = PackPlan {
                    name: pack.name.clone(),
                    areas: pack.areas.clone(),
                    bbox: pack.bbox,
                    max_zoom: pack.max_zoom,
                };
                (id.clone(), plan)
            })
            .collect();
        let stage: &'static Packs = Box::leak(Box::new(Packs::new(PacksPlan {
            archive: data.basemap.archive.clone(),
            packs,
        })));
        all.push(stage);
    }
    all
}

/// The stages of `all` that `data.stages` names, or all of them.
fn choose(
    data: &DataSettings,
    all: Vec<&'static dyn Stage>,
) -> Result<Vec<&'static dyn Stage>, String> {
    let names = &data.stages;
    for name in names {
        if !all.iter().any(|stage| stage.name() == name) {
            let known: Vec<_> = all.iter().map(|stage| stage.name()).collect();
            return Err(format!(
                "data.stages: there is no stage called {name}; the stages are {}",
                known.join(", ")
            ));
        }
    }
    let mut chosen: Vec<&'static dyn Stage> = all
        .into_iter()
        .filter(|stage| names.is_empty() || names.iter().any(|name| name == stage.name()))
        .collect();
    // What the server states it covers follows the areas, whichever stages are chosen.
    if let Some(outline) = outline(data) {
        chosen.push(Box::leak(Box::new(Coverage::new(outline))));
    }
    Ok(chosen)
}

/// The chosen stages, once it is certain that each has what it reads.
pub(crate) fn runnable_stages(data: &DataSettings) -> Result<Vec<&'static dyn Stage>, String> {
    let all = every_stage(data);
    let chosen = choose(data, all.clone())?;
    let missing = missing_stages(Path::new(&data.folder), &chosen, &all);
    if missing.is_empty() {
        return Ok(chosen);
    }
    let needs: Vec<_> = missing
        .iter()
        .map(|(maker, user)| format!("{user} needs what {maker} makes"))
        .collect();
    let mut add: Vec<_> = missing.iter().map(|(maker, _)| *maker).collect();
    add.sort_unstable();
    add.dedup();
    Err(format!(
        "data.stages leaves out stages that others need: {}. Add {} to data.stages",
        needs.join(", "),
        add.join(", ")
    ))
}

/// Runs `wayline data sync`.
///
/// When `data.release_url` is set, downloads and verifies a pre-built release instead of running
/// the local build stages. When it publishes a new release and `service` is running under systemd,
/// it asks the server to load it (`systemctl reload`, which sends SIGHUP), so the new data is live
/// without a restart.
pub(crate) fn run(data: &DataSettings, service: &str, args: &SyncArgs) -> ExitCode {
    let style = ui::Style::stderr();
    let default_filter = if style.interactive { "warn" } else { "info" };
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new(default_filter)),
        )
        .with_writer(std::io::stderr)
        .try_init();

    if !data.release_url.is_empty() {
        return run_remote(data, service, args);
    }

    let (plan, chosen) = match plan(data, args.force).and_then(|plan| {
        let chosen = runnable_stages(data)?;
        Ok((plan, chosen))
    }) {
        Ok(found) => found,
        Err(message) => {
            say(&message);
            return ExitCode::from(2);
        }
    };

    ui::header("data sync", Some(&data.folder));
    let coverage = |folder: &Path| fs::read(folder.join(CURRENT_LINK).join(COVERAGE_FILE)).ok();
    let folder = PathBuf::from(&data.folder);
    let covered = coverage(&folder);
    let started = Instant::now();
    // The stages start async runtimes of their own, so the sync runs on a plain thread.
    let result = std::thread::spawn(move || {
        let reporter: Arc<dyn Reporter> = Arc::new(ui::BuildReporter::new());
        with_reporter(reporter, || sync(&plan, &chosen))
    })
    .join()
    .unwrap_or_else(|_| Err(anyhow::anyhow!("the sync stopped unexpectedly")));
    let finished_at = wayline_build::download::now_rfc3339();
    match result {
        Ok(report) => {
            let _ = write_last_sync(
                &folder,
                &LastSync {
                    source: "local".to_owned(),
                    finished_at,
                    release_id: Some(report.release.clone()),
                    ok: true,
                    error: None,
                },
            );
            ui::ok(&format!(
                "{} ({})",
                summary(&report),
                ui::format_duration(started.elapsed()),
            ));
            if report.published && !args.no_reload {
                if !service.is_empty() {
                    let spinner = ui::Spinner::start(format!("Reloading {service}"));
                    // The server reads its coverage when it starts, so a new one needs that.
                    let (ok, msg) = if coverage(&folder) == covered {
                        reload("systemctl", service)
                    } else {
                        restart_for_coverage("systemctl", service)
                    };
                    if ok {
                        spinner.finish_ok(msg, None);
                    } else {
                        spinner.finish_warn(msg, None);
                    }
                }
                for unit in &data.restart {
                    let spinner = ui::Spinner::start(format!("Restarting {unit}"));
                    let (ok, msg) = restart(unit);
                    if ok {
                        spinner.finish_ok(msg, None);
                    } else {
                        spinner.finish_warn(msg, None);
                    }
                }
            }
            ExitCode::SUCCESS
        }
        Err(error) => {
            let _ = write_last_sync(
                &folder,
                &LastSync {
                    source: "local".to_owned(),
                    finished_at,
                    release_id: wayline_build::sync::current_release(&folder).ok().flatten(),
                    ok: false,
                    error: Some(format!("{error:#}")),
                },
            );
            ui::err(&format!("data sync failed: {error:#}"));
            ExitCode::FAILURE
        }
    }
}

fn redact_url_for_display(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let host = authority.rsplit('@').next()?;
    (!scheme.is_empty() && !host.is_empty()).then(|| format!("{scheme}://{host}"))
}

fn run_remote(data: &DataSettings, service: &str, args: &SyncArgs) -> ExitCode {
    if data.folder.is_empty() {
        say(
            "data.folder isn't set; it names the folder sync writes into, such as /var/lib/wayline/data",
        );
        return ExitCode::from(2);
    }
    let subtitle = redact_url_for_display(&data.release_url);
    ui::header("data sync", subtitle.as_deref());
    let download_plan = DownloadPlan {
        folder: PathBuf::from(&data.folder),
        url: data.release_url.clone(),
        keep_releases: usize::try_from(data.keep_releases).unwrap_or(usize::MAX),
        force: args.force,
    };
    let started = Instant::now();
    let result = std::thread::spawn(move || {
        let reporter: Arc<dyn Reporter> = Arc::new(ui::BuildReporter::new());
        with_reporter(reporter, || download_release(&download_plan))
    })
    .join()
    .unwrap_or_else(|_| Err(anyhow::anyhow!("the download stopped unexpectedly")));
    match result {
        Ok(report) => {
            ui::ok(&format!(
                "{} ({})",
                remote_summary(&report),
                ui::format_duration(started.elapsed()),
            ));
            if report.published && !args.no_reload {
                if !service.is_empty() {
                    let spinner = ui::Spinner::start(format!("Reloading {service}"));
                    let (ok, msg) = reload("systemctl", service);
                    if ok {
                        spinner.finish_ok(msg, None);
                    } else {
                        spinner.finish_warn(msg, None);
                    }
                }
                for unit in &data.restart {
                    let spinner = ui::Spinner::start(format!("Restarting {unit}"));
                    let (ok, msg) = restart(unit);
                    if ok {
                        spinner.finish_ok(msg, None);
                    } else {
                        spinner.finish_warn(msg, None);
                    }
                }
            }
            ExitCode::SUCCESS
        }
        Err(error) => {
            ui::err(&format!("data sync failed: {error:#}"));
            ExitCode::FAILURE
        }
    }
}

fn remote_summary(report: &DownloadReport) -> String {
    if report.published {
        format!(
            "downloaded {} files ({}, reused {}); current now points at releases/{}",
            report.downloaded_files,
            ui::format_bytes(report.downloaded_bytes),
            report.reused_files,
            report.release
        )
    } else {
        format!(
            "remote release unchanged; current still points at releases/{}",
            report.release
        )
    }
}

/// What to say where there is no systemd to ask, as in a container.
fn no_systemd(to: &str) -> String {
    format!(
        "restart the server, if one is running, {to} (with Docker Compose, `docker compose restart`)"
    )
}

/// Asks systemd to reload `service` when it is running, and says what happened.
fn reload(systemctl: &str, service: &str) -> (bool, String) {
    let running = std::process::Command::new(systemctl)
        .args(["is-active", "--quiet", service])
        .status();
    if matches!(&running, Err(error) if error.kind() == std::io::ErrorKind::NotFound) {
        return (false, no_systemd("to load the new release"));
    }
    if !running.is_ok_and(|status| status.success()) {
        return (
            false,
            format!(
                "{service} isn't running under systemd, so it will load the new release when it starts"
            ),
        );
    }
    match std::process::Command::new(systemctl)
        .args(["reload", service])
        .status()
    {
        Ok(status) if status.success() => {
            (true, format!("asked {service} to load the new release"))
        }
        _ => (
            false,
            format!(
                "couldn't reload {service}; run `systemctl reload {service}` to load the new release"
            ),
        ),
    }
}

/// Asks systemd to restart `service` when it is running, so it states the new coverage.
fn restart_for_coverage(systemctl: &str, service: &str) -> (bool, String) {
    let done = std::process::Command::new(systemctl)
        .args(["try-restart", service])
        .status();
    if matches!(&done, Err(error) if error.kind() == std::io::ErrorKind::NotFound) {
        return (false, no_systemd("so it states the new coverage"));
    }
    if done.is_ok_and(|status| status.success()) {
        (
            true,
            format!("restarted {service}, if it was running, so it states the new coverage"),
        )
    } else {
        (
            false,
            format!(
                "couldn't restart {service}; run `systemctl restart {service}` to state the new coverage"
            ),
        )
    }
}

/// Restarts a unit that serves data from `current`, and says what happened.
fn restart(unit: &str) -> (bool, String) {
    match std::process::Command::new("systemctl")
        .args(["restart", unit])
        .status()
    {
        Ok(status) if status.success() => (true, format!("restarted {unit} on the new release")),
        _ => (
            false,
            format!(
                "couldn't restart {unit}; run `systemctl restart {unit}` to serve the new release"
            ),
        ),
    }
}

/// One line on what the sync did.
fn summary(report: &Report) -> String {
    let ran = report
        .stages
        .iter()
        .filter(|(_, outcome)| *outcome == Outcome::Ran)
        .count();
    let stages = format!("{ran} of {} stages ran", report.stages.len());
    if report.published {
        format!(
            "{stages}; current now points at releases/{}",
            report.release
        )
    } else {
        format!(
            "{stages}; the data is unchanged, so current still points at releases/{}",
            report.release
        )
    }
}

#[cfg(test)]
mod tests {
    use wayline_build::sync::Extract;
    use wayline_kit::{DataSettings, Settings};

    use super::{chosen_stages, coverage_from_areas, plan, runnable_stages};

    #[test]
    fn without_systemd_it_says_to_restart_the_server() {
        for (ok, said) in [
            super::reload("wayline-no-such-program", "wayline"),
            super::restart_for_coverage("wayline-no-such-program", "wayline"),
        ] {
            assert!(!ok);
            assert!(said.starts_with("restart the server"), "{said}");
            assert!(!said.contains("systemctl"), "{said}");
        }
    }

    #[test]
    fn needs_a_folder_and_an_extract() {
        let mut data = DataSettings::default();
        assert!(
            plan(&data, false)
                .expect_err("refused")
                .contains("data.folder")
        );
        data.folder = "/tmp/data".into();
        assert!(
            plan(&data, false)
                .expect_err("refused")
                .contains("data.extract")
        );
        data.extract_url = "https://example.org/region.osm.pbf".into();
        let found = plan(&data, true).expect("a plan");
        assert!(found.force);
        assert_eq!(found.keep_releases, 2);
    }

    #[test]
    fn areas_are_built_and_their_coverage_published_whichever_stages_are_chosen() {
        let mut data = DataSettings {
            folder: "/tmp/data".into(),
            areas: vec!["alberta".into(), "toronto".into()],
            stages: vec!["places".into()],
            ..DataSettings::default()
        };
        let Extract::Areas(areas) = plan(&data, false).expect("a plan").extract else {
            panic!("not areas");
        };
        assert_eq!(areas[0].path, "north-america/canada/alberta");
        assert_eq!(areas[0].city, None);
        assert_eq!(areas[1].city.as_deref(), Some("Toronto"));
        let names: Vec<_> = chosen_stages(&data)
            .expect("stages")
            .iter()
            .map(|stage| stage.name())
            .collect();
        assert_eq!(names, ["places", "coverage"]);
        data.areas = vec!["atlantis".into()];
        assert!(plan(&data, false).expect_err("refused").contains("closest"));
    }

    #[test]
    fn coverage_follows_the_areas_unless_set_by_hand() {
        let folder = std::env::temp_dir().join(format!("wayline-coverage-{}", std::process::id()));
        std::fs::create_dir_all(folder.join("current")).expect("create");
        std::fs::write(
            folder.join("current/coverage.json"),
            r#"{"type":"MultiPolygon","coordinates":[[[[0,0],[1,0],[1,1],[0,0]]]]}"#,
        )
        .expect("write");
        let mut settings = Settings::default();
        settings.data.folder = folder.to_string_lossy().into_owned();
        coverage_from_areas(&mut settings);
        assert!(settings.server.identity.coverage.is_empty(), "no areas");
        settings.data.areas = vec!["alberta".into()];
        coverage_from_areas(&mut settings);
        assert_eq!(settings.server.identity.coverage[0].len(), 4);
        let by_hand = vec![vec![[5.0, 5.0], [6.0, 5.0], [6.0, 6.0], [5.0, 5.0]]];
        settings.server.identity.coverage = by_hand.clone();
        coverage_from_areas(&mut settings);
        assert_eq!(settings.server.identity.coverage, by_hand);
        std::fs::remove_dir_all(folder).expect("clean up");
    }

    #[test]
    fn the_basemap_stage_runs_only_when_it_has_a_source() {
        let mut data = DataSettings::default();
        let names = |data: &DataSettings| -> Vec<&'static str> {
            chosen_stages(data)
                .expect("stages")
                .iter()
                .map(|stage| stage.name())
                .collect()
        };
        assert!(!names(&data).contains(&"basemap"));
        assert_eq!(names(&data).last(), Some(&"map-assets"));
        data.basemap.source = "https://build.example.org/20261201.pmtiles".into();
        data.basemap.archive = "area-20261201.pmtiles".into();
        // The side streets come with the basemap, unless switched off.
        assert!(names(&data).ends_with(&["basemap", "side-streets"]));
        data.side_streets = false;
        assert_eq!(names(&data).last(), Some(&"basemap"));
        let tools: Vec<_> = chosen_stages(&data)
            .expect("stages")
            .iter()
            .flat_map(|stage| stage.tools())
            .copied()
            .collect();
        assert_eq!(tools, ["pmtiles"]);
        data.packs
            .insert("town".into(), wayline_kit::PackSettings::default());
        assert_eq!(names(&data).last(), Some(&"packs"));
        data.packs.clear();
        data.stages = vec!["basemap".into()];
        assert_eq!(names(&data), ["basemap"]);
    }

    #[test]
    fn a_left_out_stage_that_another_needs_is_named() {
        let folder =
            std::env::temp_dir().join(format!("wayline-missing-stage-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        let mut data = DataSettings {
            folder: folder.display().to_string(),
            stages: vec!["places".into(), "addresses".into(), "search-index".into()],
            ..DataSettings::default()
        };
        let error = runnable_stages(&data)
            .map(|_| ())
            .expect_err("admin-areas is missing");
        assert!(
            error.contains("search-index needs what admin-areas makes"),
            "{error}"
        );

        // What a missing stage needs is named too.
        data.stages = vec!["search-index".into()];
        let error = runnable_stages(&data)
            .map(|_| ())
            .expect_err("four are missing");
        assert!(
            error.contains("Add addresses, admin-areas, places, streets to data.stages"),
            "{error}"
        );

        // A file an earlier sync left is enough.
        std::fs::create_dir_all(folder.join("work")).expect("the work folder");
        for file in [
            "places.jsonl",
            "areas.jsonl",
            "addresses.jsonl",
            "streets.jsonl",
        ] {
            std::fs::write(folder.join("work").join(file), "").expect("a work file");
        }
        assert!(runnable_stages(&data).is_ok());

        // Every stage, as by default, has all it needs.
        data.stages.clear();
        std::fs::remove_dir_all(&folder).expect("removed");
        assert!(runnable_stages(&data).is_ok());
    }

    #[test]
    fn stages_are_chosen_by_name_in_build_order() {
        let named = |names: &[&str]| DataSettings {
            stages: names.iter().map(|name| (*name).to_owned()).collect(),
            ..DataSettings::default()
        };
        let every = chosen_stages(&named(&[])).expect("every stage");
        assert!(every.len() >= 5);
        let some = chosen_stages(&named(&["place-store", "places"])).expect("known stage names");
        let names: Vec<_> = some.iter().map(|stage| stage.name()).collect();
        assert_eq!(names, ["places", "place-store"]);
        let error = chosen_stages(&named(&["roads"]))
            .map(|_| ())
            .expect_err("an unknown stage");
        assert!(error.contains("roads"), "{error}");
    }

    #[test]
    fn main_roads_with_source_stays_in_build_order() {
        let mut data = DataSettings::default();
        let default_names: Vec<_> = chosen_stages(&data)
            .expect("stages")
            .iter()
            .map(|stage| stage.name())
            .collect();
        data.main_roads.source = "/srv/data/main-roads.pmtiles".into();
        let configured_names: Vec<_> = chosen_stages(&data)
            .expect("stages")
            .iter()
            .map(|stage| stage.name())
            .collect();
        assert_eq!(configured_names, default_names);
        assert!(configured_names.contains(&"main-roads"));
        let context = wayline_build::stage::Context {
            extract: "/tmp/unused.osm.pbf".into(),
            work: "/tmp/work".into(),
        };
        let main_roads = chosen_stages(&data)
            .expect("stages")
            .into_iter()
            .find(|stage| stage.name() == "main-roads")
            .expect("main-roads stage");
        assert_eq!(main_roads.inputs(&context).len(), 2);
    }
}
