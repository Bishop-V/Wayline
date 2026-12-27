//! `cargo xtask <command>`: the workspace's own tool.
//!
//! Commands:
//! - `check`: everything CI runs on the server: formatting, lints, tests and crate boundaries.
//! - `boundaries`: only the crate boundary check.
//! - `spec`: rewrites `server/openapi.json` from the server's route and type annotations.
//! - `new-module <name>`: creates a module crate from the template and registers it.
//! - `new-endpoint <module> <method> <path>`: adds a handler, its route and a test stub.
//! - `release <version>`: sets the version and dates the changelog for a release.
//! - `release-notes <version>`: checks a tag's version and prints its changelog section.
//! - `bench [--places N]`: times search, places in view and place pages on made-up data; see
//!   docs/backend/benchmarks.md.
//! - `compare search`: asks the server's search and the web app's own ranking the same things and
//!   prints where they put a different place first. Needs Node and `npm ci`.
//!
//! The other commands in docs/backend/agent-workflow.md arrive with the steps that need them.

#![allow(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "a command-line tool"
)]

mod boundaries;
mod generate;
mod release;

use std::{
    io::Write as _,
    path::{Path, PathBuf},
    process::{Command, ExitCode, Stdio},
};

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (command, rest) = args.split_first().map_or((None, &[][..]), |(first, rest)| {
        (Some(first.as_str()), rest)
    });
    let result = match command {
        Some("check") => check(),
        Some("boundaries") => boundaries::check(&workspace_root()),
        Some("spec") => spec(),
        Some("new-module") => generate::new_module(&workspace_root(), rest),
        Some("new-endpoint") => generate::new_endpoint(&workspace_root(), rest),
        Some("release") => release::prepare(&workspace_root(), rest),
        Some("release-notes") => release::notes(&workspace_root(), rest),
        Some("bench") => bench(rest),
        Some("compare") => compare(rest),
        _ => {
            eprintln!(
                "usage: cargo xtask <check|boundaries|spec|new-module <name>|new-endpoint <module> <method> <path>|release <version>|release-notes <version>|bench [--places N]|compare search>"
            );
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("xtask: {message}");
            ExitCode::FAILURE
        }
    }
}

/// Runs the benchmark in a release build. It's run by hand, not by CI, because its times depend
/// on the machine.
fn bench(rest: &[String]) -> Result<(), String> {
    let status = Command::new(env!("CARGO"))
        .current_dir(workspace_root())
        .args([
            "run",
            "--release",
            "--locked",
            "-p",
            "wayline-build",
            "--example",
            "bench",
            "--",
        ])
        .args(rest)
        .status()
        .map_err(|error| format!("running the benchmark: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("the benchmark failed ({status})"))
    }
}

/// Compares a new endpoint with the path it replaces.
fn compare(rest: &[String]) -> Result<(), String> {
    if rest != ["search"] {
        return Err("only `compare search` exists so far".to_owned());
    }
    let root = workspace_root();
    let server = Command::new(cargo())
        .current_dir(&root)
        .args([
            "run",
            "--quiet",
            "--locked",
            "-p",
            "wayline-build",
            "--example",
            "compare_search",
        ])
        .stderr(Stdio::inherit())
        .output()
        .map_err(|error| format!("can't run cargo: {error}"))?;
    if !server.status.success() {
        return Err("asking the server's search failed".to_owned());
    }
    let mut web = Command::new("node")
        .current_dir(root.parent().unwrap_or(&root))
        .arg("scripts/compare-search.mjs")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|error| format!("can't run node: {error}"))?;
    // Dropped after writing, which tells the script that this was all.
    web.stdin
        .take()
        .ok_or("the script has no input")?
        .write_all(&server.stdout)
        .map_err(|error| format!("handing the server's answers over: {error}"))?;
    let status = web
        .wait()
        .map_err(|error| format!("waiting for the script: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("asking the web app's ranking failed (is `npm ci` done?)".to_owned())
    }
}

/// Writes the server's OpenAPI description to `server/openapi.json`.
fn spec() -> Result<(), String> {
    let root = workspace_root();
    let output = Command::new(env!("CARGO"))
        .current_dir(&root)
        .args([
            "run",
            "--quiet",
            "--locked",
            "-p",
            "wayline-server",
            "--bin",
            "wayline",
            "--",
            "spec",
        ])
        .output()
        .map_err(|error| format!("can't run cargo: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "wayline spec failed:\n{}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let path = root.join("openapi.json");
    std::fs::write(&path, &output.stdout)
        .map_err(|error| format!("can't write {}: {error}", path.display()))?;
    println!("wrote {}", path.display());
    Ok(())
}

/// Runs every check CI runs, stopping at the first that fails.
fn check() -> Result<(), String> {
    let root = workspace_root();
    run(&root, "formatting", &["fmt", "--all", "--check"])?;
    run(
        &root,
        "lints",
        &[
            "clippy",
            "--workspace",
            "--all-targets",
            "--locked",
            "--",
            "-D",
            "warnings",
        ],
    )?;
    // Quiet, so the names of hundreds of passing tests don't bury a failure.
    run(
        &root,
        "tests",
        &["test", "--workspace", "--locked", "--", "--quiet"],
    )?;
    println!("== crate boundaries");
    boundaries::check(&root)?;
    println!("All checks passed.");
    Ok(())
}

/// Runs one cargo command in the workspace and fails with a short message if it fails.
fn run(root: &Path, name: &str, args: &[&str]) -> Result<(), String> {
    println!("== {name}: cargo {}", args.join(" "));
    let status = Command::new(cargo())
        .args(args)
        .current_dir(root)
        .status()
        .map_err(|error| format!("couldn't run cargo: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{name} failed"))
    }
}

fn cargo() -> String {
    std::env::var("CARGO").unwrap_or_else(|_| String::from("cargo"))
}

/// The `server/` folder: the parent of this crate's folder.
fn workspace_root() -> PathBuf {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    manifest_dir
        .parent()
        .map_or(manifest_dir.clone(), Path::to_path_buf)
}
