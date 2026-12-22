//! The `routing` stage: Valhalla's road graph for street routes and travel time areas, built
//! with Valhalla's own programs from `PATH`, from the extract or a wider one of its own.
//!
//! It writes `routing/tiles.tar`, the graph in one file, and `routing/valhalla.json`, the
//! settings `valhalla_service` runs with. The settings name the graph through the data folder's
//! `current` link, so a service started as `valhalla_service <folder>/current/routing/valhalla.json`
//! reads whichever release is current after a restart. `wayline data sync` restarts it when
//! `data.restart` names its unit.
//!
//! Given a graph that was built elsewhere, it builds nothing: it writes only the settings, naming
//! that graph where it is, so a large graph is served without hours of building.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{Context as _, bail};
use serde::Serialize;
use serde_json::Value;

use crate::{
    fetch::download_cached,
    stage::{Context, Stage, write_atomically},
    sync::CURRENT_LINK,
};

/// The graph, in the work folder and in each release.
pub const ROUTING_TILES_FILE: &str = "routing/tiles.tar";
/// Valhalla's settings, in the work folder and in each release.
pub const ROUTING_CONFIG_FILE: &str = "routing/valhalla.json";
/// What the stage was asked for, so a change reruns it.
const REQUEST_FILE: &str = "routing-request.json";

/// Where a downloaded source extract is kept between syncs.
const SOURCE_FOLDER: &str = "routing-source";

/// What the `routing` stage builds.
#[derive(Debug, Clone, Default, Serialize)]
pub struct RoutingPlan {
    /// Where `valhalla_service` listens, such as `127.0.0.1:8002`.
    pub listen: String,
    /// The extract to build from, a `.osm.pbf` file or `https://` address. Empty builds from the
    /// sync's extract.
    pub source: String,
    /// A graph built elsewhere, a tile extract (`.tar`) or a tile folder, to serve as it is
    /// instead of building one. Empty builds the graph.
    pub graph: String,
}

/// What the request file records: the plan, and for a graph built elsewhere its size and change
/// time, so replacing it reruns the stage.
#[derive(Serialize)]
struct Request<'a> {
    plan: &'a RoutingPlan,
    graph: Option<(u64, u128)>,
}

/// Builds Valhalla's graph.
#[derive(Debug, Clone)]
pub struct Routing {
    plan: RoutingPlan,
}

impl Routing {
    /// A stage for these settings.
    pub fn new(plan: RoutingPlan) -> Self {
        Self { plan }
    }
}

impl Stage for Routing {
    fn name(&self) -> &'static str {
        "routing"
    }

    fn version(&self) -> u32 {
        1
    }

    fn prepare(&self, context: &Context) -> anyhow::Result<()> {
        let graph = if self.plan.graph.is_empty() {
            prepare_source(context, &self.plan.source, SOURCE_FOLDER)?;
            None
        } else {
            let meta = fs::metadata(&self.plan.graph)
                .with_context(|| format!("data.routing.graph: reading {}", self.plan.graph))?;
            let changed = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |since| since.as_nanos());
            Some((meta.len(), changed))
        };
        write_request(
            context,
            REQUEST_FILE,
            &Request {
                plan: &self.plan,
                graph,
            },
        )
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        if self.plan.graph.is_empty() {
            vec![
                source_path(context, &self.plan.source, SOURCE_FOLDER),
                context.work_file(REQUEST_FILE),
            ]
        } else {
            vec![context.work_file(REQUEST_FILE)]
        }
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        if self.plan.graph.is_empty() {
            vec![
                context.work_file(ROUTING_TILES_FILE),
                context.work_file(ROUTING_CONFIG_FILE),
            ]
        } else {
            vec![context.work_file(ROUTING_CONFIG_FILE)]
        }
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn tools(&self) -> &'static [&'static str] {
        if self.plan.graph.is_empty() {
            &[
                "valhalla_build_config",
                "valhalla_build_tiles",
                "valhalla_build_extract",
            ]
        } else {
            &["valhalla_build_config"]
        }
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let folder = context.work_file("routing");
        let part = context.work_file("routing.part");
        let _ = fs::remove_dir_all(&part);
        fs::create_dir_all(&part).with_context(|| format!("creating {}", part.display()))?;
        if !self.plan.graph.is_empty() {
            return self.serve_existing(&part, &folder);
        }
        let source = source_path(context, &self.plan.source, SOURCE_FOLDER);
        let build_config = part.join("build.json");
        let tiles = part.join("tiles");
        let extract = part.join("tiles.tar");
        let output = Command::new("valhalla_build_config")
            .arg("--mjolnir-tile-dir")
            .arg(&tiles)
            .arg("--mjolnir-tile-extract")
            .arg(&extract)
            .arg("--httpd-service-listen")
            .arg(format!("tcp://{}", self.plan.listen))
            .output()
            .context("running valhalla_build_config")?;
        if !output.status.success() {
            bail!(
                "valhalla_build_config failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        fs::write(&build_config, &output.stdout)?;
        run(
            Command::new("valhalla_build_tiles")
                .arg("-c")
                .arg(&build_config)
                .arg(&source),
            "valhalla_build_tiles",
        )?;
        run(
            Command::new("valhalla_build_extract")
                .arg("-c")
                .arg(&build_config)
                .arg("-v"),
            "valhalla_build_extract",
        )?;
        if !extract.is_file() {
            bail!("valhalla_build_extract made no {}", extract.display());
        }

        // The service reads the graph through `current`, so a restart picks up a new release.
        let current = context.work.parent().map_or_else(
            || PathBuf::from(CURRENT_LINK),
            |folder| folder.join(CURRENT_LINK),
        );
        let config = serve_config(&output.stdout, &current)?;
        write_atomically(&part.join("valhalla.json"), |path| {
            fs::write(path, serde_json::to_vec_pretty(&config)?)?;
            Ok(())
        })?;
        fs::remove_dir_all(&tiles).ok();
        fs::remove_file(&build_config).ok();

        let _ = fs::remove_dir_all(&folder);
        fs::rename(&part, &folder)
            .with_context(|| format!("moving the graph into {}", folder.display()))?;
        tracing::info!(
            bytes = fs::metadata(folder.join("tiles.tar")).map_or(0, |meta| meta.len()),
            "built Valhalla's graph"
        );
        Ok(())
    }
}

impl Routing {
    /// Writes only the settings, naming the graph built elsewhere where it is.
    fn serve_existing(&self, part: &Path, folder: &Path) -> anyhow::Result<()> {
        let graph = Path::new(&self.plan.graph);
        let (extract, tiles) = if graph.is_dir() {
            (graph.join("tiles.tar"), graph.to_path_buf())
        } else if graph.is_file() {
            // Valhalla reads the extract and needs no tile folder; this one is only a name.
            let tiles = graph
                .parent()
                .map_or_else(|| PathBuf::from("tiles"), |dir| dir.join("tiles"));
            (graph.to_path_buf(), tiles)
        } else {
            bail!(
                "data.routing.graph: {} is neither a tile extract nor a tile folder",
                graph.display()
            );
        };
        let output = Command::new("valhalla_build_config")
            .arg("--httpd-service-listen")
            .arg(format!("tcp://{}", self.plan.listen))
            .output()
            .context("running valhalla_build_config")?;
        if !output.status.success() {
            bail!(
                "valhalla_build_config failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        let config = existing_config(&output.stdout, &extract, &tiles)?;
        fs::write(
            part.join("valhalla.json"),
            serde_json::to_vec_pretty(&config)?,
        )?;
        let _ = fs::remove_dir_all(folder);
        fs::rename(part, folder)
            .with_context(|| format!("moving the settings into {}", folder.display()))?;
        tracing::info!(graph = %graph.display(), "serving a graph built elsewhere");
        Ok(())
    }
}

/// The settings `valhalla_service` runs with for a graph built elsewhere: `valhalla_build_config`'s,
/// naming that graph's tile extract and tile folder.
pub fn existing_config(built: &[u8], extract: &Path, tiles: &Path) -> anyhow::Result<Value> {
    let mut config: Value =
        serde_json::from_slice(built).context("reading valhalla_build_config's settings")?;
    if !config["mjolnir"].is_object() {
        bail!("valhalla_build_config's settings have no mjolnir section");
    }
    config["mjolnir"]["tile_extract"] = Value::String(extract.display().to_string());
    config["mjolnir"]["tile_dir"] = Value::String(tiles.display().to_string());
    Ok(config)
}

/// Downloads a source extract given as an `https://` address, again only when it changed.
pub(crate) fn prepare_source(context: &Context, source: &str, folder: &str) -> anyhow::Result<()> {
    if source.starts_with("https://") {
        download_cached(
            source,
            &context.work_file(folder),
            "extract.osm.pbf",
            "source.json",
        )?;
    }
    Ok(())
}

/// The extract a stage reads: its own source, downloaded or on this machine, or the sync's.
pub(crate) fn source_path(context: &Context, source: &str, folder: &str) -> PathBuf {
    if source.is_empty() {
        context.extract.clone()
    } else if source.starts_with("https://") {
        context.work_file(folder).join("extract.osm.pbf")
    } else {
        PathBuf::from(source)
    }
}

/// The settings `valhalla_service` runs with: `valhalla_build_config`'s, with the graph read
/// through `current`.
pub fn serve_config(built: &[u8], current: &Path) -> anyhow::Result<Value> {
    let mut config: Value =
        serde_json::from_slice(built).context("reading valhalla_build_config's settings")?;
    if !config["mjolnir"].is_object() {
        bail!("valhalla_build_config's settings have no mjolnir section");
    }
    config["mjolnir"]["tile_extract"] =
        Value::String(current.join(ROUTING_TILES_FILE).display().to_string());
    config["mjolnir"]["tile_dir"] =
        Value::String(current.join("routing/tiles").display().to_string());
    Ok(config)
}

/// Writes a stage's request file when it changes, so its hash changes only then.
pub(crate) fn write_request(
    context: &Context,
    name: &str,
    request: &impl Serialize,
) -> anyhow::Result<()> {
    let path = context.work_file(name);
    let text = serde_json::to_vec_pretty(request)?;
    if fs::read(&path).ok().as_deref() != Some(text.as_slice()) {
        fs::create_dir_all(&context.work)?;
        write_atomically(&path, |part| {
            fs::write(part, &text)?;
            Ok(())
        })?;
    }
    Ok(())
}

/// Runs a program, failing with its name when it fails.
pub(crate) fn run(command: &mut Command, name: &str) -> anyhow::Result<()> {
    let status = command
        .status()
        .with_context(|| format!("running {name}"))?;
    if !status.success() {
        bail!("{name} failed ({status})");
    }
    Ok(())
}

/// Hard-links a file, or copies it when it can't be linked.
pub(crate) fn link_or_copy(source: &Path, target: &Path) -> anyhow::Result<()> {
    if fs::hard_link(source, target).is_err() {
        fs::copy(source, target)
            .with_context(|| format!("copying {} to {}", source.display(), target.display()))?;
    }
    Ok(())
}
