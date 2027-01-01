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
/// Stages are shared with the thread a sync runs on, so they hold no unshared state.
pub trait Stage: Send + Sync {
    /// The stage's name, as `--stage` takes it.
    fn name(&self) -> &'static str;
    /// Bumped whenever the stage's output would change for the same inputs.
    fn version(&self) -> u32;
    /// The files the stage reads.
    fn inputs(&self, context: &Context) -> Vec<PathBuf>;
    /// The files the stage writes.
    fn outputs(&self, context: &Context) -> Vec<PathBuf>;
    /// The outputs the server reads, which go into each release. The rest stay in the work
    /// folder for the stages after this one.
    fn release_files(&self, _context: &Context) -> Vec<PathBuf> {
        Vec::new()
    }
    /// Writes anything `inputs` names that comes from settings rather than from another
    /// stage, such as a file recording what to download, before the runner hashes the inputs.
    fn prepare(&self, _context: &Context) -> anyhow::Result<()> {
        Ok(())
    }
    /// Programs the stage runs, such as `osmium`, found on `PATH`. Nothing is downloaded or
    /// installed; a build stops before it starts when one is missing.
    fn tools(&self) -> &'static [&'static str] {
        &[]
    }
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
    /// The last hash of each input, with the size and change time it was taken at, so an
    /// unchanged multi-gigabyte extract isn't read again just to find it unchanged.
    #[serde(default)]
    hashes: BTreeMap<String, Hashed>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Hashed {
    size: u64,
    modified_ns: u128,
    sha256: String,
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
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
            tracing::warn!(%error, "the stage record can't be read, so every stage runs again");
            State::default()
        }),
        Err(_) => State::default(),
    };

    let mut outcomes = Vec::new();
    let mut costs = Vec::new();
    let total = stages.len();
    for (idx, stage) in stages.iter().enumerate() {
        let index = idx + 1;
        stage
            .prepare(context)
            .with_context(|| format!("stage {}", stage.name()))?;
        let mut inputs = BTreeMap::new();
        for input in stage.inputs(context) {
            let digest = cached_hash(&mut state.hashes, &input, stage.name())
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
            crate::progress::emit(crate::progress::Event::StageSkip {
                index,
                total,
                name: stage.name(),
            });
            outcomes.push((stage.name(), Outcome::Skipped));
            continue;
        }

        let started = Instant::now();
        reset_peak_memory();
        tracing::info!(stage = stage.name(), "running");
        crate::progress::emit(crate::progress::Event::StageStart {
            index,
            total,
            name: stage.name(),
        });
        // Forget the old record first, so a failed run is never taken as finished.
        state.stages.remove(stage.name());
        write_state(&state_path, &state)?;
        if let Err(error) = stage.run(context) {
            let seconds = started.elapsed().as_secs_f64();
            crate::progress::emit(crate::progress::Event::StageFail {
                index,
                total,
                name: stage.name(),
                seconds,
            });
            return Err(error).with_context(|| format!("stage {}", stage.name()));
        }
        state.stages.insert(stage.name().to_owned(), record);
        write_state(&state_path, &state)?;
        let seconds = started.elapsed().as_secs_f64();
        let peak_mb = peak_memory().map(|bytes| bytes / (1 << 20));
        tracing::info!(stage = stage.name(), seconds, peak_mb, "finished");
        crate::progress::emit(crate::progress::Event::StageDone {
            index,
            total,
            name: stage.name(),
            seconds,
            peak_mb,
        });
        costs.push((stage.name(), seconds, peak_mb));
        outcomes.push((stage.name(), Outcome::Ran));
    }
    log_costs(&mut costs);
    Ok(outcomes)
}

/// Logs the stages that ran, slowest first, with their time and peak memory, so the costly
/// ones stand out at the end of a sync.
fn log_costs(costs: &mut [(&'static str, f64, Option<u64>)]) {
    if costs.is_empty() {
        return;
    }
    costs.sort_by(|a, b| b.1.total_cmp(&a.1));
    let total: f64 = costs.iter().map(|(_, seconds, _)| seconds).sum();
    let list = costs
        .iter()
        .map(|(name, seconds, peak)| match peak {
            Some(peak) => format!("{name} {seconds:.1} s, {peak} MB"),
            None => format!("{name} {seconds:.1} s"),
        })
        .collect::<Vec<_>>()
        .join("; ");
    tracing::info!(seconds = total, "stages that ran, slowest first: {list}");
}

/// Starts counting this process's peak memory again, where the system allows it (Linux).
/// Programs a stage runs, such as Valhalla's, aren't counted.
fn reset_peak_memory() {
    let _ = fs::write("/proc/self/clear_refs", "5");
}

/// The most memory this process has held since [`reset_peak_memory`], where the system says.
fn peak_memory() -> Option<u64> {
    let status = fs::read_to_string("/proc/self/status").ok()?;
    let line = status.lines().find(|line| line.starts_with("VmHWM:"))?;
    let kilobytes: u64 = line
        .trim_start_matches("VmHWM:")
        .trim()
        .trim_end_matches("kB")
        .trim()
        .parse()
        .ok()?;
    Some(kilobytes * 1024)
}

/// A hash of the last successful run of each stage: their versions and the hashes of their
/// inputs. Two builds with the same fingerprint wrote the same data, so a release needn't be
/// made again. Fails when a stage has no finished run.
pub fn fingerprint(stages: &[&dyn Stage], context: &Context) -> anyhow::Result<String> {
    let state_path = context.work_file(STATE_FILE);
    let state: State = serde_json::from_slice(
        &fs::read(&state_path).with_context(|| format!("reading {}", state_path.display()))?,
    )
    .with_context(|| format!("reading {}", state_path.display()))?;
    let mut hasher = Sha256::new();
    for stage in stages {
        let record = state
            .stages
            .get(stage.name())
            .with_context(|| format!("stage {} hasn't finished", stage.name()))?;
        hasher.update(stage.name().as_bytes());
        hasher.update([0]);
        hasher.update(serde_json::to_vec(record)?);
        hasher.update([0]);
    }
    Ok(hex(&hasher.finalize()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn write_state(path: &Path, state: &State) -> anyhow::Result<()> {
    write_atomically(path, |part| {
        fs::write(part, serde_json::to_vec_pretty(state)?)?;
        Ok(())
    })
}

/// The input's hash, read again only when its size or change time differs from last time.
fn cached_hash(
    hashes: &mut BTreeMap<String, Hashed>,
    path: &Path,
    stage_name: &str,
) -> anyhow::Result<String> {
    let metadata = fs::metadata(path)?;
    let size = metadata.len();
    let modified_ns = metadata
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    let key = path.display().to_string();
    if let Some(known) = hashes.get(&key)
        && known.size == size
        && known.modified_ns == modified_ns
    {
        return Ok(known.sha256.clone());
    }
    let started = Instant::now();
    tracing::info!(file = %path.display(), bytes = size, "hashing");
    crate::progress::emit(crate::progress::Event::StageHash {
        name: stage_name,
        file: &key,
        bytes: size,
    });
    let sha256 = hash_file(path)?;
    tracing::info!(
        file = %path.display(),
        seconds = started.elapsed().as_secs_f64(),
        "hashed"
    );
    hashes.insert(
        key,
        Hashed {
            size,
            modified_ns,
            sha256: sha256.clone(),
        },
    );
    Ok(sha256)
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
    Ok(hex(&hasher.finalize()))
}

/// The SHA-256 of a text, in lower-case hex.
pub(crate) fn hash_text(text: &str) -> String {
    hex(&Sha256::digest(text.as_bytes()))
}

/// Removes a temporary file when dropped unless disarmed after renaming it into place.
pub(crate) struct RemoveFileOnDrop(Option<PathBuf>);

impl RemoveFileOnDrop {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self(Some(path))
    }

    pub(crate) fn disarm(&mut self) {
        self.0 = None;
    }
}

impl Drop for RemoveFileOnDrop {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = fs::remove_file(path);
        }
    }
}

/// Writes a file under a temporary name, flushes it to disk, then renames it into place, so a
/// crash or power loss never leaves a cut-short file under the finished name.
pub fn write_atomically(
    path: &Path,
    write: impl FnOnce(&Path) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    let mut part = path.as_os_str().to_owned();
    part.push(".part");
    let part = PathBuf::from(part);
    let _ = fs::remove_file(&part);
    let mut cleanup = RemoveFileOnDrop::new(part.clone());
    write(&part)?;
    fs::File::open(&part)
        .and_then(|file| file.sync_all())
        .with_context(|| format!("flushing {}", part.display()))?;
    fs::rename(&part, path).with_context(|| format!("moving {} into place", path.display()))?;
    cleanup.disarm();
    // Flush the folder too, so the rename itself survives a power loss.
    if let Some(folder) = path.parent()
        && let Ok(folder) = fs::File::open(folder)
    {
        let _ = folder.sync_all();
    }
    Ok(())
}

/// Writes a folder under a temporary name, then swaps it into place, so a stopped build never
/// leaves a half-written folder under the finished name. The old folder, if any, is removed
/// only once the new one is in place.
pub fn replace_folder(
    path: &Path,
    write: impl FnOnce(&Path) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    let with_suffix = |suffix: &str| {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        PathBuf::from(name)
    };
    let part = with_suffix(".part");
    let old = with_suffix(".old");
    for leftover in [&part, &old] {
        if leftover.exists() {
            fs::remove_dir_all(leftover)
                .with_context(|| format!("removing {}", leftover.display()))?;
        }
    }
    if let Err(error) = write(&part) {
        let _ = fs::remove_dir_all(&part);
        return Err(error);
    }
    if path.exists() {
        fs::rename(path, &old).with_context(|| format!("moving {} aside", path.display()))?;
    }
    fs::rename(&part, path).with_context(|| format!("moving {} into place", path.display()))?;
    if let Some(folder) = path.parent()
        && let Ok(folder) = fs::File::open(folder)
    {
        let _ = folder.sync_all();
    }
    if old.exists() {
        fs::remove_dir_all(&old).with_context(|| format!("removing {}", old.display()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(target_os = "linux")]
    fn measures_peak_memory_since_it_was_reset() {
        reset_peak_memory();
        let before = peak_memory().expect("Linux says");
        // Kept visible to the compiler, which can otherwise leave out a buffer nothing reads.
        let held = std::hint::black_box(vec![1_u8; 64 << 20]);
        let after = peak_memory().expect("Linux says");
        assert!(after >= before + (60 << 20), "{before} then {after}");
        drop(std::hint::black_box(held));
    }

    #[test]
    fn write_atomically_removes_partial_file_on_error() {
        let folder =
            std::env::temp_dir().join(format!("wayline-stage-part-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).expect("temp folder");
        let target = folder.join("output.json");
        let part = folder.join("output.json.part");

        let error = write_atomically(&target, |tmp| {
            fs::write(tmp, b"partial")?;
            anyhow::bail!("boom");
        })
        .expect_err("should fail");
        assert!(error.to_string().contains("boom"));
        assert!(!target.exists());
        assert!(!part.exists());

        let _ = fs::remove_dir_all(&folder);
    }
}
