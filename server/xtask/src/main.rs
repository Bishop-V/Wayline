//! `cargo xtask <command>`: the workspace's own tool.
//!
//! Commands:
//! - `check`: everything CI runs on the server: formatting, lints, tests and crate boundaries.
//! - `boundaries`: only the crate boundary check.
//!
//! The other commands in docs/backend/agent-workflow.md arrive with the steps that need them.

#![allow(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "a command-line tool"
)]

mod boundaries;

use std::{
    path::{Path, PathBuf},
    process::{Command, ExitCode},
};

fn main() -> ExitCode {
    let command = std::env::args().nth(1);
    let result = match command.as_deref() {
        Some("check") => check(),
        Some("boundaries") => boundaries::check(&workspace_root()),
        _ => {
            eprintln!("usage: cargo xtask <check|boundaries>");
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
    run(&root, "tests", &["test", "--workspace", "--locked"])?;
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
