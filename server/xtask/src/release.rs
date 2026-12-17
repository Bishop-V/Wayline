//! `cargo xtask release <version>` prepares a release, and `cargo xtask release-notes <version>`
//! prints its notes. docs/backend/releases.md describes the whole process.
//!
//! `release` sets the workspace version in `Cargo.toml` and `Cargo.lock` and turns the
//! changelog's "Unreleased" section into a dated section for the new version. `release-notes`
//! checks that a tag's version matches `Cargo.toml` and prints that version's changelog section,
//! which the release workflow uses as the release's notes.

use semver::Version;
use std::{
    path::Path,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

/// The changelog, in the `server/` folder.
const CHANGELOG: &str = "CHANGELOG.md";
/// The heading of the section that collects changes until the next release.
const UNRELEASED: &str = "## Unreleased";

/// A release version: `MAJOR.MINOR.PATCH`, with an optional pre-release suffix such as `-rc.1`.
fn parse_version(text: &str) -> Result<Version, String> {
    let text = text.strip_prefix('v').unwrap_or(text);
    match Version::parse(text) {
        Ok(version) if version.build.is_empty() => Ok(version),
        _ => Err(format!(
            "{text:?} isn't a version like 1.2.3 or 1.2.3-rc.1 (no build part after a +)"
        )),
    }
}

/// `cargo xtask release <version>`.
pub(crate) fn prepare(root: &Path, args: &[String]) -> Result<(), String> {
    let [wanted] = args else {
        return Err("usage: cargo xtask release <version>, such as 0.2.0".to_owned());
    };
    let wanted = parse_version(wanted)?;

    let manifest_path = root.join("Cargo.toml");
    let manifest = read(&manifest_path)?;
    let current = parse_version(&workspace_version(&manifest)?)?;
    let changelog_path = root.join(CHANGELOG);
    let changelog = read(&changelog_path)?;

    if section(&changelog, &wanted).is_some() {
        return Err(format!("{CHANGELOG} already has a section for {wanted}"));
    }
    // The current version may be released as it is, the first time: until a release is made, the
    // workspace carries the version the first release will have.
    if wanted < current {
        return Err(format!(
            "{wanted} is older than the current version, {current}"
        ));
    }

    let changelog = date_unreleased(&changelog, &wanted, &today())?;
    let manifest = set_workspace_version(&manifest, &wanted)?;
    write(&manifest_path, &manifest)?;
    write(&changelog_path, &changelog)?;

    // Carry the new version into Cargo.lock without moving any other dependency.
    let status = Command::new(crate::cargo())
        .args(["update", "--workspace", "--offline"])
        .current_dir(root)
        .status()
        .map_err(|error| format!("couldn't run cargo: {error}"))?;
    if !status.success() {
        return Err("cargo update --workspace failed".to_owned());
    }

    println!("Prepared wayline {wanted}: server/Cargo.toml, server/Cargo.lock and {CHANGELOG}.");
    println!("Next: open a pull request with this change. Once it's merged, tag the merge commit:");
    println!("  git tag -a v{wanted} -m \"wayline {wanted}\"");
    println!("  git push origin v{wanted}");
    Ok(())
}

/// `cargo xtask release-notes <version>`: checks the version and prints its changelog section.
pub(crate) fn notes(root: &Path, args: &[String]) -> Result<(), String> {
    let [wanted] = args else {
        return Err("usage: cargo xtask release-notes <version>".to_owned());
    };
    let wanted = parse_version(wanted)?;
    let manifest = read(&root.join("Cargo.toml"))?;
    let current = parse_version(&workspace_version(&manifest)?)?;
    if wanted != current {
        return Err(format!(
            "the tag says {wanted} but server/Cargo.toml says {current}; run `cargo xtask release {wanted}` first"
        ));
    }
    let changelog = read(&root.join(CHANGELOG))?;
    let body = section(&changelog, &wanted).ok_or_else(|| {
        format!("{CHANGELOG} has no section for {wanted}; run `cargo xtask release {wanted}` first")
    })?;
    print!("{body}");
    Ok(())
}

fn read(path: &Path) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|error| format!("can't read {}: {error}", path.display()))
}

fn write(path: &Path, text: &str) -> Result<(), String> {
    std::fs::write(path, text).map_err(|error| format!("can't write {}: {error}", path.display()))
}

/// The `version` line inside `[workspace.package]`, as (line index, value).
fn version_line(manifest: &str) -> Result<(usize, String), String> {
    let mut in_package = false;
    for (index, line) in manifest.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_package = trimmed == "[workspace.package]";
            continue;
        }
        if in_package
            && let Some(rest) = trimmed.strip_prefix("version")
            && let Some(value) = rest.trim_start().strip_prefix('=')
        {
            let value = value.trim();
            if let Some(value) = value.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
                return Ok((index, value.to_owned()));
            }
        }
    }
    Err("server/Cargo.toml has no version under [workspace.package]".to_owned())
}

fn workspace_version(manifest: &str) -> Result<String, String> {
    version_line(manifest).map(|(_, value)| value)
}

fn set_workspace_version(manifest: &str, version: &Version) -> Result<String, String> {
    let (index, _) = version_line(manifest)?;
    let mut out: Vec<String> = manifest.lines().map(str::to_owned).collect();
    if let Some(line) = out.get_mut(index) {
        *line = format!("version = \"{version}\"");
    }
    let mut text = out.join("\n");
    if manifest.ends_with('\n') {
        text.push('\n');
    }
    Ok(text)
}

/// Whether a line is the heading of `version`'s section, such as `## 0.2.0 - 2027-01-08`.
fn is_heading_for(line: &str, version: &Version) -> bool {
    line.strip_prefix("## ")
        .and_then(|rest| rest.split_whitespace().next())
        .is_some_and(|word| word == version.to_string())
}

/// The text of `version`'s section, without its heading, trimmed of blank lines at both ends.
fn section(changelog: &str, version: &Version) -> Option<String> {
    let mut lines = changelog.lines();
    lines.find(|line| is_heading_for(line, version))?;
    let body: Vec<&str> = lines.take_while(|line| !line.starts_with("## ")).collect();
    Some(trimmed_block(&body))
}

fn trimmed_block(lines: &[&str]) -> String {
    let start = lines.iter().position(|line| !line.trim().is_empty());
    let end = lines.iter().rposition(|line| !line.trim().is_empty());
    match (start, end) {
        (Some(start), Some(end)) => {
            let mut text = lines[start..=end].join("\n");
            text.push('\n');
            text
        }
        _ => String::new(),
    }
}

/// Moves what is under "Unreleased" into a new section for `version`, dated `date`, and leaves
/// an empty "Unreleased" above it.
fn date_unreleased(changelog: &str, version: &Version, date: &str) -> Result<String, String> {
    let lines: Vec<&str> = changelog.lines().collect();
    let start = lines
        .iter()
        .position(|line| line.trim_end() == UNRELEASED)
        .ok_or_else(|| format!("{CHANGELOG} has no \"{UNRELEASED}\" heading"))?;
    let end = lines
        .iter()
        .skip(start + 1)
        .position(|line| line.starts_with("## "))
        .map_or(lines.len(), |offset| start + 1 + offset);
    let body = trimmed_block(&lines[start + 1..end]);
    if body.is_empty() {
        return Err(format!(
            "nothing is listed under \"{UNRELEASED}\" in {CHANGELOG}, so there is nothing to release"
        ));
    }

    let mut out: Vec<String> = lines[..=start]
        .iter()
        .map(|line| (*line).to_owned())
        .collect();
    out.push(String::new());
    out.push(format!("## {version} - {date}"));
    out.push(String::new());
    out.extend(body.lines().map(str::to_owned));
    if end < lines.len() {
        out.push(String::new());
        out.extend(lines[end..].iter().map(|line| (*line).to_owned()));
    }
    let mut text = out.join("\n");
    text.push('\n');
    Ok(text)
}

/// Today's date in UTC, as `YYYY-MM-DD`.
fn today() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs());
    let days = i64::try_from(seconds / 86_400).unwrap_or(0);
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}")
}

/// The calendar date `days` after 1970-01-01, from Howard Hinnant's `civil_from_days`.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    (
        year,
        u32::try_from(month).unwrap_or(1),
        u32::try_from(day).unwrap_or(1),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(text: &str) -> Version {
        parse_version(text).expect("a valid version")
    }

    #[test]
    fn parses_release_versions() {
        assert_eq!(v("0.2.0").to_string(), "0.2.0");
        assert_eq!(v("v1.10.3-rc.1").to_string(), "1.10.3-rc.1");
        assert!(v("0.2.0-rc.2") < v("0.2.0-rc.10"));
        assert!(v("0.2.0-rc.1") < v("0.2.0"));
        for bad in [
            "1.2",
            "1.2.3.4",
            "01.2.3",
            "1.2.x",
            "1.2.3-",
            "1.2.3+build.1",
            "",
        ] {
            assert!(parse_version(bad).is_err(), "{bad} should be refused");
        }
    }

    const MANIFEST: &str = "[workspace]\nmembers = [\"crates/*\"]\n\n[workspace.package]\nversion = \"0.1.0\"\nedition = \"2024\"\n\n[workspace.dependencies]\nfoo = { version = \"1\" }\n";

    #[test]
    fn reads_and_sets_the_workspace_version() {
        assert_eq!(workspace_version(MANIFEST).as_deref(), Ok("0.1.0"));
        let updated = set_workspace_version(MANIFEST, &v("0.2.0")).expect("updated");
        assert_eq!(workspace_version(&updated).as_deref(), Ok("0.2.0"));
        assert!(updated.contains("foo = { version = \"1\" }"));
        assert!(updated.ends_with('\n'));
    }

    const CHANGES: &str = "# Changelog\n\nIntro.\n\n## Unreleased\n\n### Added\n\n- New thing.\n\n## 0.1.0 - 2026-12-01\n\n### Fixed\n\n- Old fix.\n";

    #[test]
    fn dates_the_unreleased_section() {
        let dated = date_unreleased(CHANGES, &v("0.2.0"), "2027-01-08").expect("dated");
        assert_eq!(
            dated,
            "# Changelog\n\nIntro.\n\n## Unreleased\n\n## 0.2.0 - 2027-01-08\n\n### Added\n\n- New thing.\n\n## 0.1.0 - 2026-12-01\n\n### Fixed\n\n- Old fix.\n"
        );
        assert_eq!(
            section(&dated, &v("0.2.0")).as_deref(),
            Some("### Added\n\n- New thing.\n")
        );
        assert_eq!(
            section(&dated, &v("0.1.0")).as_deref(),
            Some("### Fixed\n\n- Old fix.\n")
        );
        assert_eq!(section(&dated, &v("0.3.0")), None);
    }

    #[test]
    fn refuses_an_empty_unreleased_section() {
        let dated = date_unreleased(CHANGES, &v("0.2.0"), "2027-01-08").expect("dated");
        assert!(date_unreleased(&dated, &v("0.3.0"), "2027-02-01").is_err());
    }

    #[test]
    fn finds_the_date() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20_803), (2026, 12, 16));
        assert_eq!(civil_from_days(11_016), (2000, 2, 29));
    }

    #[test]
    fn the_changelog_has_an_unreleased_section() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let changelog = read(&root.join(CHANGELOG)).expect("the changelog");
        assert!(changelog.lines().any(|line| line.trim_end() == UNRELEASED));
    }
}
