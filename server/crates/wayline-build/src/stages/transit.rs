//! The `transit` stage: MOTIS's data for transit trips and stops, built from the extract and the
//! region's GTFS timetables with `motis import`. A wider extract of its own can stand in for the
//! sync's.
//!
//! It writes the folder `transit/`: MOTIS's `config.yml`, the inputs it names and the `data/`
//! that `motis import` makes. MOTIS serves it with `motis server` run inside
//! `<folder>/current/transit`, so a restart after a sync serves the new release. The timetables
//! are downloaded on every sync, and the stage reruns when one of them, the extract or the
//! settings change.

use std::{
    collections::BTreeMap,
    collections::BTreeSet,
    fmt::Write as _,
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{Context as _, bail};
use serde::{Deserialize, Serialize};

use crate::{
    fetch::download_small,
    stage::{Context, Stage},
    stages::routing::{link_or_copy, prepare_source, run, source_path, write_request},
    transit_zones,
};

/// The folder this stage writes, in the work folder and in each release.
pub const TRANSIT_FOLDER: &str = "transit";
/// Where the timetables are kept between syncs.
const FEEDS_FOLDER: &str = "transit-feeds";
/// What the stage was asked for, so a change reruns it.
const REQUEST_FILE: &str = "transit-request.json";
/// The record, in the folder this stage writes, of the time zones MOTIS has wrong.
pub const ZONES_FILE: &str = "zones.json";
/// Where a downloaded source extract is kept between syncs.
const SOURCE_FOLDER: &str = "transit-source";
/// The largest timetable accepted.
const FEED_BYTES: usize = 1 << 30;

/// What the `transit` stage builds.
#[derive(Debug, Clone, Serialize)]
pub struct TransitPlan {
    /// The `motis` program: a full path, or a name found on `PATH`.
    pub motis: String,
    /// Where MOTIS listens, such as `127.0.0.1:8097`.
    pub listen: String,
    /// GTFS timetables by name, each an `https://` address or a file.
    pub feeds: BTreeMap<String, String>,
    /// The extract MOTIS routes walks and transfers on, a `.osm.pbf` file or `https://` address.
    /// Empty uses the sync's extract.
    pub source: String,
}

/// The time zones MOTIS has other rules for than the system, as [`ZONES_FILE`] records them.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct ZoneReport {
    /// Zones named by a fixed-offset stand-in in the timetables MOTIS was given.
    pub corrected: BTreeMap<String, String>,
    /// Zones that have no stand-in, so trips there may be an hour out.
    pub uncorrected: BTreeSet<String>,
}

/// Checks MOTIS's rules for the zones the timetables in `folder` name, and rewrites those
/// timetables where it has them wrong.
fn correct_zones(
    motis: &Path,
    folder: &Path,
    feeds: &BTreeMap<String, String>,
    work: &Path,
) -> anyhow::Result<ZoneReport> {
    let mut named = BTreeMap::new();
    for name in feeds.keys() {
        let file = folder.join(format!("{name}.zip"));
        match transit_zones::feed_zones(&file) {
            Ok(zones) => {
                named.insert(file, zones);
            }
            Err(error) => tracing::warn!(
                feed = name.as_str(),
                error = format!("{error:#}"),
                "couldn't read a timetable's time zones"
            ),
        }
    }
    let zones: BTreeSet<String> = named.values().flatten().cloned().collect();
    // The day MOTIS takes as TODAY.
    let today = jiff::Timestamp::now()
        .to_zoned_datetime(jiff::tz::TimeZone::UTC)
        .date();
    let mut report = ZoneReport::default();
    for zone in transit_zones::wrong_in_motis(motis, &zones, today, work)? {
        match transit_zones::stand_in(&zone, today) {
            Some(stand_in) => {
                tracing::warn!(
                    zone = zone.as_str(),
                    stand_in = stand_in.as_str(),
                    "MOTIS has old time zone rules; correcting the timetables it gets"
                );
                report.corrected.insert(zone, stand_in);
            }
            None => {
                tracing::warn!(
                    zone = zone.as_str(),
                    "MOTIS has old time zone rules that can't be corrected; trips there may be an hour out"
                );
                report.uncorrected.insert(zone);
            }
        }
    }
    for (file, zones) in named {
        if zones.iter().any(|zone| report.corrected.contains_key(zone)) {
            // Written aside and moved over, since the file in place may be linked to the download.
            let part = file.with_extension("zip.rewrite");
            transit_zones::rewrite_feed(&file, &part, &report.corrected)
                .with_context(|| format!("rewriting {}", file.display()))?;
            fs::rename(&part, &file)?;
        }
    }
    Ok(report)
}

/// Builds MOTIS's data.
#[derive(Debug, Clone)]
pub struct Transit {
    plan: TransitPlan,
}

impl Transit {
    /// A stage for these settings.
    pub fn new(plan: TransitPlan) -> Self {
        Self { plan }
    }

    fn feed_file(context: &Context, name: &str) -> PathBuf {
        context.work_file(FEEDS_FOLDER).join(format!("{name}.zip"))
    }
}

/// Whether a timetable's name can be a file name and a MOTIS dataset name.
pub fn plain_feed_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

/// MOTIS's settings for these timetables.
pub fn motis_config(listen: &str, feeds: &BTreeMap<String, String>) -> String {
    let (host, port) = listen.rsplit_once(':').unwrap_or(("127.0.0.1", listen));
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let mut config = format!(
        "server:\n  host: {host}\n  port: {port}\nosm: osm.pbf\nstreet_routing: true\ngeocoding: true\nreverse_geocoding: true\n"
    );
    if !feeds.is_empty() {
        config.push_str(
            "timetable:\n  first_day: TODAY\n  num_days: 90\n  with_shapes: true\n  datasets:\n",
        );
        for name in feeds.keys() {
            let _ = write!(config, "    {name}:\n      path: {name}.zip\n");
        }
    }
    config
}

impl Stage for Transit {
    fn name(&self) -> &'static str {
        "transit"
    }

    fn version(&self) -> u32 {
        2
    }

    fn prepare(&self, context: &Context) -> anyhow::Result<()> {
        write_request(context, REQUEST_FILE, &self.plan)?;
        prepare_source(context, &self.plan.source, SOURCE_FOLDER)?;
        fs::create_dir_all(context.work_file(FEEDS_FOLDER))?;
        for (name, source) in &self.plan.feeds {
            if !plain_feed_name(name) {
                bail!("data.transit.feeds: {name} must be letters, digits, - and _ only");
            }
            let target = Self::feed_file(context, name);
            let fresh = if source.starts_with("https://") {
                download_small(source, FEED_BYTES)
            } else {
                fs::read(source).with_context(|| format!("reading {source}"))
            };
            match fresh {
                // Written only when it changed, so an unchanged timetable doesn't rerun the stage.
                Ok(bytes) => {
                    if fs::read(&target).ok().as_deref() != Some(bytes.as_slice()) {
                        let part = target.with_extension("zip.part");
                        fs::write(&part, &bytes)?;
                        fs::rename(&part, &target)?;
                    }
                }
                Err(error) if target.is_file() => {
                    tracing::warn!(
                        feed = name.as_str(),
                        error = format!("{error:#}"),
                        "couldn't download a timetable; keeping the earlier one"
                    );
                }
                Err(error) => {
                    return Err(error.context(format!("downloading the {name} timetable")));
                }
            }
        }
        Ok(())
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        let mut inputs = vec![
            source_path(context, &self.plan.source, SOURCE_FOLDER),
            context.work_file(REQUEST_FILE),
        ];
        inputs.extend(
            self.plan
                .feeds
                .keys()
                .map(|name| Self::feed_file(context, name)),
        );
        inputs
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(TRANSIT_FOLDER)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let folder = context.work_file(TRANSIT_FOLDER);
        let part = context.work_file("transit.part");
        let _ = fs::remove_dir_all(&part);
        fs::create_dir_all(&part).with_context(|| format!("creating {}", part.display()))?;
        link_or_copy(
            &source_path(context, &self.plan.source, SOURCE_FOLDER),
            &part.join("osm.pbf"),
        )?;
        for name in self.plan.feeds.keys() {
            link_or_copy(
                &Self::feed_file(context, name),
                &part.join(format!("{name}.zip")),
            )?;
        }
        if !self.plan.feeds.is_empty() {
            // A MOTIS that can't be asked still imports the timetables as they are.
            match correct_zones(
                motis_program(&self.plan.motis),
                &part,
                &self.plan.feeds,
                &context.work_file("transit-zones"),
            ) {
                Ok(report) => fs::write(part.join(ZONES_FILE), serde_json::to_vec(&report)?)?,
                Err(error) => tracing::warn!(
                    error = format!("{error:#}"),
                    "couldn't check MOTIS's time zone rules"
                ),
            }
        }
        fs::write(
            part.join("config.yml"),
            motis_config(&self.plan.listen, &self.plan.feeds),
        )?;
        run(
            Command::new(motis_program(&self.plan.motis))
                .arg("import")
                .current_dir(&part),
            "motis import",
        )?;
        if !part.join("data").is_dir() {
            bail!("motis import made no data folder");
        }
        let _ = fs::remove_dir_all(&folder);
        fs::rename(&part, &folder)
            .with_context(|| format!("moving MOTIS's data into {}", folder.display()))?;
        tracing::info!(timetables = self.plan.feeds.len(), "built MOTIS's data");
        Ok(())
    }
}

/// The program to run: a full path as it is, or a name for `PATH`.
fn motis_program(motis: &str) -> &Path {
    Path::new(if motis.is_empty() { "motis" } else { motis })
}
