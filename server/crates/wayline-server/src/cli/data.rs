//! `wayline data sync`: builds the server's data from the `[data]` settings and points
//! `current` at the new release. The work itself is in `wayline_build::sync`.

use std::{
    path::{Path, PathBuf},
    process::ExitCode,
};

use wayline_build::{
    stage::{Outcome, Stage},
    stages::{
        self, Basemap, BasemapPlan, MainRoads, MapAssets, PackPlan, Packs, PacksPlan, PlaceReviews,
        Routing, RoutingPlan, Transit, TransitPlan,
    },
    sync::{Extract, Plan, Report, missing_stages, sync},
};
use wayline_kit::DataSettings;

use crate::cli::say;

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

/// The plan for a sync, or why the settings can't make one.
fn plan(data: &DataSettings, force: bool) -> Result<Plan, String> {
    if data.folder.is_empty() {
        return Err(
            "data.folder isn't set; it names the folder sync writes into, such as /var/lib/wayline/data"
                .into(),
        );
    }
    let extract = match (data.extract.is_empty(), data.extract_url.is_empty()) {
        (false, _) => Extract::File(PathBuf::from(&data.extract)),
        (true, false) => Extract::Url(data.extract_url.clone()),
        (true, true) => {
            return Err(
                "set data.extract to a .osm.pbf file, or data.extract_url to download one".into(),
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

/// The stages named in the settings, in the build's order, or every stage. The stages that
/// download, `place-reviews` (Mangrove reviews of the places) and `map-assets` (the map's fonts
/// and icons), come after the stages that read the extract, and the
/// `basemap` stage after them when `[data.basemap]` names a source. The `packs` stage is last,
/// because it cuts what the others made, when `[data.packs]` names areas.
#[cfg(test)]
fn chosen_stages(data: &DataSettings) -> Result<Vec<&'static dyn Stage>, String> {
    choose(data, every_stage(data))
}

/// Every stage these settings could run, in the build's order.
fn every_stage(data: &DataSettings) -> Vec<&'static dyn Stage> {
    let mut all = stages::all();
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
    all.push(&PlaceReviews::MANGROVE);
    all.push(&MapAssets::PROTOMAPS);
    if !data.basemap.source.is_empty() {
        let basemap = &data.basemap;
        // The command runs once and exits, so the stage simply lives as long as it does.
        let stage: &'static Basemap = Box::leak(Box::new(Basemap::new(BasemapPlan {
            source: basemap.source.clone(),
            archive: basemap.archive.clone(),
            boundaries: basemap.boundaries.clone(),
            bbox: basemap.bbox,
            max_zoom: basemap.max_zoom,
        })));
        all.push(stage);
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
    Ok(all
        .into_iter()
        .filter(|stage| names.is_empty() || names.iter().any(|name| name == stage.name()))
        .collect())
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
/// When it publishes a new release and `service` is running under systemd, it asks the server to
/// load it (`systemctl reload`, which sends SIGHUP), so the new data is live without a restart.
pub(crate) fn run(data: &DataSettings, service: &str, args: &SyncArgs) -> ExitCode {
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
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .with_writer(std::io::stderr)
        .try_init();

    // The stages start async runtimes of their own, so the sync runs on a plain thread.
    let result = std::thread::spawn(move || sync(&plan, &chosen))
        .join()
        .unwrap_or_else(|_| Err(anyhow::anyhow!("the sync stopped unexpectedly")));
    match result {
        Ok(report) => {
            say(&summary(&report));
            if report.published && !args.no_reload {
                if !service.is_empty() {
                    say(&reload(service));
                }
                for unit in &data.restart {
                    say(&restart(unit));
                }
            }
            ExitCode::SUCCESS
        }
        Err(error) => {
            say(&format!("data sync failed: {error:#}"));
            ExitCode::FAILURE
        }
    }
}

/// Asks systemd to reload `service` when it is running, and says what happened.
fn reload(service: &str) -> String {
    let running = std::process::Command::new("systemctl")
        .args(["is-active", "--quiet", service])
        .status()
        .is_ok_and(|status| status.success());
    if !running {
        return format!(
            "{service} isn't running under systemd, so it will load the new release when it starts"
        );
    }
    match std::process::Command::new("systemctl")
        .args(["reload", service])
        .status()
    {
        Ok(status) if status.success() => format!("asked {service} to load the new release"),
        _ => format!(
            "couldn't reload {service}; run `systemctl reload {service}` to load the new release"
        ),
    }
}

/// Restarts a unit that serves data from `current`, and says what happened.
fn restart(unit: &str) -> String {
    match std::process::Command::new("systemctl")
        .args(["restart", unit])
        .status()
    {
        Ok(status) if status.success() => format!("restarted {unit} on the new release"),
        _ => format!(
            "couldn't restart {unit}; run `systemctl restart {unit}` to serve the new release"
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
    use wayline_kit::DataSettings;

    use super::{chosen_stages, plan, runnable_stages};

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
            .expect_err("three are missing");
        assert!(
            error.contains("Add addresses, admin-areas, places to data.stages"),
            "{error}"
        );

        // A file an earlier sync left is enough.
        std::fs::create_dir_all(folder.join("work")).expect("the work folder");
        for file in ["places.jsonl", "areas.jsonl", "addresses.jsonl"] {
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
