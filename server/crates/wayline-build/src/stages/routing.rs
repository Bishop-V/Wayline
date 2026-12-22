//! The `routing` stage: Valhalla's road graph for street routes and travel time areas, built
//! from the extract with Valhalla's own programs from `PATH`.
//!
//! It writes `routing/tiles.tar`, the graph in one file, and `routing/valhalla.json`, the
//! settings `valhalla_service` runs with. The settings name the graph through the data folder's
//! `current` link, so a service started as `valhalla_service <folder>/current/routing/valhalla.json`
//! reads whichever release is current after a restart. `wayline data sync` restarts it when
//! `data.restart` names its unit.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use anyhow::{Context as _, bail};
use serde::Serialize;
use serde_json::Value;

use crate::{
    stage::{Context, Stage, write_atomically},
    sync::CURRENT_LINK,
};

/// The graph, in the work folder and in each release.
pub const ROUTING_TILES_FILE: &str = "routing/tiles.tar";
/// Valhalla's settings, in the work folder and in each release.
pub const ROUTING_CONFIG_FILE: &str = "routing/valhalla.json";
/// What the stage was asked for, so a change reruns it.
const REQUEST_FILE: &str = "routing-request.json";

/// What the `routing` stage builds.
#[derive(Debug, Clone, Serialize)]
pub struct RoutingPlan {
    /// Where `valhalla_service` listens, such as `127.0.0.1:8002`.
    pub listen: String,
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
        write_request(context, REQUEST_FILE, &self.plan)
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.extract.clone(), context.work_file(REQUEST_FILE)]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![
            context.work_file(ROUTING_TILES_FILE),
            context.work_file(ROUTING_CONFIG_FILE),
        ]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn tools(&self) -> &'static [&'static str] {
        &[
            "valhalla_build_config",
            "valhalla_build_tiles",
            "valhalla_build_extract",
        ]
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let folder = context.work_file("routing");
        let part = context.work_file("routing.part");
        let _ = fs::remove_dir_all(&part);
        fs::create_dir_all(&part).with_context(|| format!("creating {}", part.display()))?;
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
                .arg(&context.extract),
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
