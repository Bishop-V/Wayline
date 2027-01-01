//! The `wayline` command as a script runs it.

use std::process::{Command, Output};

/// Runs `wayline` on a settings file with these words in it.
fn run(settings: &str, words: &[&str]) -> Output {
    let file = std::env::temp_dir().join(format!(
        "wayline-cli-{}-{}.toml",
        std::process::id(),
        words.join("-")
    ));
    std::fs::write(&file, settings).expect("settings file");
    let output = Command::new(env!("CARGO_BIN_EXE_wayline"))
        .args(words)
        .arg("--config")
        .arg(&file)
        .output()
        .expect("wayline runs");
    std::fs::remove_file(file).expect("remove settings file");
    output
}

/// Settings that don't load: a file that isn't TOML, and one with a setting that doesn't exist.
const BROKEN: [&str; 2] = ["[server\n", "no_such_setting = true\n"];

#[test]
fn check_json_says_why_settings_do_not_load() {
    for settings in BROKEN {
        let output = run(settings, &["check", "--json"]);
        assert_eq!(output.status.code(), Some(2));
        let out: serde_json::Value = serde_json::from_slice(&output.stdout).expect("JSON");
        assert_eq!(out["valid"], false);
        assert!(!out["error"].as_str().expect("error").is_empty());
    }
}

#[test]
fn check_quiet_prints_nothing_when_settings_do_not_load() {
    for settings in BROKEN {
        let output = run(settings, &["check", "--quiet"]);
        assert_eq!(output.status.code(), Some(2));
        assert_eq!(String::from_utf8_lossy(&output.stdout), "");
        assert_eq!(String::from_utf8_lossy(&output.stderr), "");
    }
}

#[test]
fn doctor_json_reports_settings_that_do_not_load_as_a_problem() {
    for settings in BROKEN {
        let output = run(settings, &["doctor", "--json"]);
        assert_eq!(output.status.code(), Some(2));
        let out: serde_json::Value = serde_json::from_slice(&output.stdout).expect("JSON");
        assert_eq!(out["ok"], false);
        assert_eq!(out["findings"][0]["level"], "problem");
    }
}
