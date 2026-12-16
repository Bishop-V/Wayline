//! Stages and the runner that skips a stage whose inputs and version haven't changed.
//!
//! Every stage names the files it reads and writes, and a version that changes whenever what
//! it writes would change. Before running a stage, the runner hashes its inputs. If the hashes
//! and version match the last successful run, and every output is still there, the stage is
//! skipped. Adding a data source means adding a stage, not editing the others.

use std::{
    collections::BTreeMap,
    fs,
    io::Read as _,
    path::{Path, PathBuf},
    time::Instant,
};

use anyhow::Context as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

/// Where a build reads and writes.
#[derive(Debug, Clone)]
pub struct Context {
    /// The OpenStreetMap extract, as a `.osm.pbf` file.
    pub extract: PathBuf,
    /// The folder every stage writes into.
    pub work: PathBuf,
}

impl Context {
    /// A file in the work folder.
    pub fn work_file(&self, name: &str) -> PathBuf {
        self.work.join(name)
    }
}

/// One step of the build.
pub trait Stage {
    /// The stage's name, as `--stage` takes it.
    fn name(&self) -> &'static str;
    /// Bumped whenever the stage's output would change for the same inputs.
    fn version(&self) -> u32;
    /// The files the stage reads.
    fn inputs(&self, context: &Context) -> Vec<PathBuf>;
    /// The files the stage writes.
    fn outputs(&self, context: &Context) -> Vec<PathBuf>;
    /// Does the work. A stage writes each output under a temporary name and renames it when
    /// done, so a stopped build never leaves a half-written file that looks finished.
    fn run(&self, context: &Context) -> anyhow::Result<()>;
}

/// What happened to a stage.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// It ran.
    Ran,
    /// Its inputs, version and outputs were unchanged, so it didn't run.
    Skipped,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct State {
    stages: BTreeMap<String, Record>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Record {
    version: u32,
    inputs: BTreeMap<String, String>,
}

const STATE_FILE: &str = "stages.json";

/// Runs the stages in order, skipping those that are up to date unless `force` is set.
pub fn run_all(
    stages: &[&dyn Stage],
    context: &Context,
    force: bool,
) -> anyhow::Result<Vec<(&'static str, Outcome)>> {
    fs::create_dir_all(&context.work)
        .with_context(|| format!("creating {}", context.work.display()))?;
    let state_path = context.work_file(STATE_FILE);
    let mut state: State = match fs::read(&state_path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(_) => State::default(),
    };

    let mut outcomes = Vec::new();
    for stage in stages {
        let mut inputs = BTreeMap::new();
        for input in stage.inputs(context) {
            let digest = hash_file(&input)
                .with_context(|| format!("{}: reading {}", stage.name(), input.display()))?;
            inputs.insert(input.display().to_string(), digest);
        }
        let record = Record {
            version: stage.version(),
            inputs,
        };
        let outputs_exist = stage.outputs(context).iter().all(|output| output.exists());
        if !force && outputs_exist && state.stages.get(stage.name()) == Some(&record) {
            tracing::info!(stage = stage.name(), "up to date");
            outcomes.push((stage.name(), Outcome::Skipped));
            continue;
        }

        let started = Instant::now();
        tracing::info!(stage = stage.name(), "running");
        // Forget the old record first, so a failed run is never taken as finished.
        state.stages.remove(stage.name());
        write_state(&state_path, &state)?;
        stage
            .run(context)
            .with_context(|| format!("stage {}", stage.name()))?;
        state.stages.insert(stage.name().to_owned(), record);
        write_state(&state_path, &state)?;
        tracing::info!(
            stage = stage.name(),
            seconds = started.elapsed().as_secs_f64(),
            "finished"
        );
        outcomes.push((stage.name(), Outcome::Ran));
    }
    Ok(outcomes)
}

fn write_state(path: &Path, state: &State) -> anyhow::Result<()> {
    let part = path.with_extension("json.part");
    fs::write(&part, serde_json::to_vec_pretty(state)?)?;
    fs::rename(&part, path)?;
    Ok(())
}

/// The SHA-256 of a file's contents, in lower-case hex.
pub fn hash_file(path: &Path) -> anyhow::Result<String> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 1 << 20];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

/// Writes a file under a temporary name, then renames it into place.
pub fn write_atomically(
    path: &Path,
    write: impl FnOnce(&Path) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    let mut part = path.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    let _ = fs::remove_file(&part);
    write(&part)?;
    fs::rename(&part, path).with_context(|| format!("moving {} into place", path.display()))?;
    Ok(())
}
