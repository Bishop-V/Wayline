//! `wayline-build`: builds Wayline's data from an OpenStreetMap extract.

use std::{path::PathBuf, process::ExitCode};

use clap::Parser;
use tracing_subscriber::EnvFilter;
use wayline_build::{
    stage::{Context, Outcome, Stage, run_all},
    stages,
};

/// Builds Wayline's places and place store from an OpenStreetMap extract.
///
/// Each stage reruns only when its inputs or version changed since its last run, so running
/// the build again after a failure picks up where it stopped.
#[derive(Debug, Parser)]
#[command(name = "wayline-build", version)]
struct Arguments {
    /// The OpenStreetMap extract, a `.osm.pbf` file of any area, up to the whole planet.
    #[arg(long, env = "WAYLINE_BUILD_EXTRACT")]
    extract: PathBuf,
    /// The folder to write into. Stages keep their outputs here between runs.
    #[arg(long, env = "WAYLINE_BUILD_WORK", default_value = ".data/build")]
    work: PathBuf,
    /// Run only these stages, in the build's order. Repeat to name more than one.
    #[arg(long = "stage", value_name = "NAME")]
    stages: Vec<String>,
    /// Run every chosen stage even if it is up to date.
    #[arg(long)]
    force: bool,
}

fn main() -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .with_writer(std::io::stderr)
        .init();
    let arguments = Arguments::parse();
    match build(&arguments) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!("{error:#}");
            ExitCode::FAILURE
        }
    }
}

fn build(arguments: &Arguments) -> anyhow::Result<()> {
    let all = stages::all();
    for name in &arguments.stages {
        if !all.iter().any(|stage| stage.name() == name) {
            let names: Vec<_> = all.iter().map(|stage| stage.name()).collect();
            anyhow::bail!(
                "there is no stage called {name}; the stages are {}",
                names.join(", ")
            );
        }
    }
    let chosen: Vec<&dyn Stage> = all
        .into_iter()
        .filter(|stage| {
            arguments.stages.is_empty() || arguments.stages.iter().any(|name| name == stage.name())
        })
        .collect();
    let context = Context {
        extract: arguments.extract.clone(),
        work: arguments.work.clone(),
    };
    for (name, outcome) in run_all(&chosen, &context, arguments.force)? {
        let what = match outcome {
            Outcome::Ran => "built",
            Outcome::Skipped => "already up to date",
        };
        tracing::info!(stage = name, "{what}");
    }
    Ok(())
}
