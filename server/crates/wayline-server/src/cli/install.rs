//! `wayline update`: installs a newer release of the program, and of the web app built for this
//! server's basemap, then restarts the server and puts the last release back if the new one
//! doesn't come up.
//!
//! It runs only when someone runs it, usually as root. Everything it downloads comes over HTTPS
//! from the release on GitHub, and each archive must match both the release's `SHA256SUMS` and
//! the SHA-256 GitHub records for the file. The new program must say it is the version asked for
//! and accept the current settings before it is used.
//!
//! Releases go in `update.folder`: `releases/<version>/wayline`, `releases/<version>/web/` and a
//! `VERSION` file, with `current` pointing at the one in use. The server runs as
//! `<folder>/current/wayline` and serves `<folder>/current/web`, so switching `current` and
//! restarting is the whole update, and switching it back is the whole way back.
//!
//! A program Nix installed is Nix's to update, so there it only says how.

use std::{
    collections::HashMap,
    fs,
    io::Read as _,
    net::SocketAddr,
    path::{Component, Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};

use anyhow::{Context as _, anyhow, bail};
use semver::Version;
use serde::Deserialize;
use sha2::{Digest as _, Sha256};
use wayline_kit::Settings;

use super::doctor::local_address;

/// This program's version.
const RUNNING: &str = env!("CARGO_PKG_VERSION");
/// The largest archive accepted.
const ARCHIVE_BYTES: usize = 512 << 20;
/// The largest answer from GitHub's API or `SHA256SUMS`.
const SMALL_BYTES: usize = 4 << 20;
/// How long the restarted server has to say it is ready.
const READY_WITHIN: Duration = Duration::from_secs(180);

/// Options for `wayline update`.
#[derive(Debug, clap::Args)]
pub(crate) struct UpdateArgs {
    /// Install this version instead of the latest release, such as `0.3.0`. An installed version,
    /// such as the one before, is switched to without downloading it again.
    #[arg(long, value_name = "VERSION")]
    to: Option<String>,
    /// Only say whether a newer release is out.
    #[arg(long)]
    check: bool,
    /// Install and switch, but don't restart the service; restart it yourself.
    #[arg(long)]
    no_restart: bool,
}

/// One file of a release, as GitHub's API lists it.
#[derive(Debug, Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
    /// `sha256:<hex>`, recorded by GitHub when the file was uploaded.
    #[serde(default)]
    digest: Option<String>,
}

/// A release, as GitHub's API gives it.
#[derive(Debug, Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    assets: Vec<Asset>,
}

/// Where the installed releases are, and what `current` points at.
struct Folder {
    root: PathBuf,
}

impl Folder {
    fn releases(&self) -> PathBuf {
        self.root.join("releases")
    }

    fn release(&self, version: &Version) -> PathBuf {
        self.releases().join(version.to_string())
    }

    fn current_link(&self) -> PathBuf {
        self.root.join("current")
    }

    /// The version `current` points at, from its `VERSION` file.
    fn current(&self) -> Option<Version> {
        let text = fs::read_to_string(self.current_link().join("VERSION")).ok()?;
        Version::parse(text.trim()).ok()
    }

    /// The installed versions, newest first.
    fn installed(&self) -> Vec<Version> {
        let mut versions: Vec<Version> = fs::read_dir(self.releases())
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| Version::parse(entry.file_name().to_str()?).ok())
            .filter(|version| self.release(version).join("wayline").is_file())
            .collect();
        versions.sort_by(|a, b| b.cmp(a));
        versions
    }

    /// What `current` points at now, such as `releases/0.3.0`, or the folder a NixOS host
    /// started it with.
    fn current_target(&self) -> Option<PathBuf> {
        fs::read_link(self.current_link()).ok()
    }

    /// Points `current` at an installed release in one step.
    fn switch(&self, version: &Version) -> anyhow::Result<()> {
        self.point_at(&Path::new("releases").join(version.to_string()))
    }

    /// Points `current` at `target` in one step.
    fn point_at(&self, target: &Path) -> anyhow::Result<()> {
        let link = self.current_link();
        let next = self.root.join(".current.next");
        let _ = fs::remove_file(&next);
        std::os::unix::fs::symlink(target, &next)
            .with_context(|| format!("making a link in {}", self.root.display()))?;
        fs::rename(&next, &link).with_context(|| format!("switching {}", link.display()))?;
        Ok(())
    }
}

/// Runs `wayline update`.
pub(crate) async fn run(settings: &Settings, config: Option<&Path>, args: &UpdateArgs) -> u8 {
    if let Some(message) = installed_by_nix(std::env::current_exe().ok().as_deref()) {
        super::say(&message);
        return 1;
    }
    super::ui::header("update", args.to.as_deref());
    match update(settings, config, args, super::update::releases_base()).await {
        Ok(message) => {
            super::ui::ok(&message);
            0
        }
        Err(error) => {
            super::ui::err(&format!("{error:#}"));
            1
        }
    }
}

/// What to say instead of updating when Nix installed this program: Nix owns what is in the store,
/// so a new version comes from the system's own configuration, and `wayline update` leaves it be.
fn installed_by_nix(program: Option<&Path>) -> Option<String> {
    program?.starts_with("/nix/store").then(|| {
        "this wayline was installed by Nix, so `wayline update` changes nothing here. To move to a \
         newer release, update the flake input that provides Wayline (for example \
         `nix flake update wayline`) and rebuild the system (`nixos-rebuild switch`). \
         `wayline data sync` still refreshes the map data."
            .to_owned()
    })
}

async fn update(
    settings: &Settings,
    config: Option<&Path>,
    args: &UpdateArgs,
    base: Option<String>,
) -> anyhow::Result<String> {
    let update = &settings.update;
    if update.folder.is_empty() {
        bail!("update.folder is empty, so there is nowhere to install releases");
    }
    let folder = Folder {
        root: PathBuf::from(&update.folder),
    };
    let installed_now = folder.current();
    let wanted = match &args.to {
        Some(text) => Some(
            Version::parse(text.trim_start_matches('v'))
                .map_err(|_| anyhow!("--to {text} isn't a version such as 0.3.0"))?,
        ),
        None => None,
    };

    // Going back to a release that is still installed needs nothing from GitHub.
    let target = match &wanted {
        Some(version) if folder.installed().contains(version) => version.clone(),
        _ => {
            let base = base
                .clone()
                .ok_or_else(|| anyhow!("releases come from GitHub, and this program's repository isn't there; set WAYLINE_RELEASES_URL"))?;
            let release = find_release(&base, wanted.as_ref()).await?;
            let version = Version::parse(release.tag_name.trim_start_matches('v'))
                .map_err(|_| anyhow!("the release's tag, {}, isn't a version", release.tag_name))?;
            let newest = installed_now.clone().unwrap_or_else(running);
            if args.check {
                return Ok(if version > newest {
                    format!(
                        "wayline {version} is out, and {newest} is installed; run `wayline update` to install it"
                    )
                } else {
                    format!("wayline {newest} is installed, and the latest release is {version}")
                });
            }
            if wanted.is_none() && version <= newest && folder.installed().contains(&newest) {
                return Ok(format!(
                    "wayline {newest} is installed, and the latest release is {version}; nothing to do"
                ));
            }
            if !folder.installed().contains(&version) {
                install(&folder, &base, &release, &version, &update.web).await?;
            }
            version
        }
    };
    if args.check {
        return Ok(format!("wayline {target} is installed"));
    }

    let program = folder.release(&target).join("wayline");
    let check_spinner =
        super::ui::Spinner::start(format!("Checking wayline {target} with current settings"));
    if let Err(error) = check_program(&program, &target, config) {
        check_spinner.finish_err("New version rejected settings", None);
        return Err(error);
    }
    check_spinner.finish_ok(format!("Verified wayline {target}"), None);
    let before = installed_now;
    let before_target = folder.current_target();
    if before.as_ref() == Some(&target) {
        return Ok(format!("wayline {target} is already the current release"));
    }
    folder.switch(&target)?;
    super::ui::ok(&format!("Switched current -> releases/{target}"));
    if update.service.is_empty() || args.no_restart {
        prune(&folder, &target, before.as_ref(), update.keep);
        return Ok(format!(
            "installed wayline {target} as {}; restart the server to use it",
            folder.current_link().display()
        ));
    }

    let address = local_address(settings.server.listen);
    let restart_spinner = super::ui::Spinner::start(format!("Restarting {}", update.service));
    let restarted = restart(&update.service).and_then(|()| {
        restart_spinner.set_label("Waiting for server to become ready");
        wait_ready_with_spinner(address, &restart_spinner)
    });
    match restarted {
        Ok(()) => {
            restart_spinner.finish_ok(format!("wayline {target} is ready"), None);
            prune(&folder, &target, before.as_ref(), update.keep);
            Ok(format!(
                "wayline {target} is running and ready{}",
                before
                    .filter(|before| folder.installed().contains(before))
                    .map_or(String::new(), |before| format!(
                        "; `wayline update --to {before}` goes back"
                    ))
            ))
        }
        Err(error) => {
            restart_spinner.finish_err(format!("wayline {target} didn't come up"), None);
            let (Some(before), Some(before_target)) = (before, before_target) else {
                return Err(error.context(format!(
                    "wayline {target} didn't come up, and no earlier release is installed to put back"
                )));
            };
            let rollback_spinner =
                super::ui::Spinner::start(format!("Rolling back to wayline {before}"));
            folder.point_at(&before_target)?;
            let back = restart(&update.service)
                .and_then(|()| wait_ready_with_spinner(address, &rollback_spinner));
            match &back {
                Ok(()) => rollback_spinner
                    .finish_warn(format!("Rolled back to wayline {before}"), Some("ready")),
                Err(_) => rollback_spinner
                    .finish_err(format!("Rollback to wayline {before} failed"), None),
            }
            Err(anyhow!(
                "wayline {target} didn't come up ({error:#}), so {before} is back{}",
                match back {
                    Ok(()) => " and ready".to_owned(),
                    Err(error) => format!(", but it isn't ready either: {error:#}"),
                }
            ))
        }
    }
}

fn running() -> Version {
    Version::parse(RUNNING).unwrap_or_else(|_| Version::new(0, 0, 0))
}

/// The latest release that isn't a draft or a pre-release, or the one tagged with `version`.
async fn find_release(base: &str, version: Option<&Version>) -> anyhow::Result<Release> {
    let (url, label) = match version {
        Some(version) => (
            format!("{base}/tags/v{version}"),
            format!("Looking up release v{version}"),
        ),
        None => (
            format!("{base}/latest"),
            "Checking for latest release".to_owned(),
        ),
    };
    let spinner = super::ui::Spinner::start(label);
    let bytes = match download(&url, SMALL_BYTES, None).await {
        Ok(bytes) => bytes,
        Err(error) => {
            spinner.finish_err("Couldn't reach releases", None);
            return Err(error);
        }
    };
    let release: Release =
        serde_json::from_slice(&bytes).context("reading GitHub's answer about the release")?;
    if release.draft || (version.is_none() && release.prerelease) {
        spinner.finish_err("Release not published", Some(&release.tag_name));
        bail!("{} isn't a published release", release.tag_name);
    }
    spinner.finish_ok("Found release", Some(&release.tag_name));
    Ok(release)
}

/// Downloads, checks and unpacks a release into `releases/<version>`.
async fn install(
    folder: &Folder,
    base: &str,
    release: &Release,
    version: &Version,
    web: &str,
) -> anyhow::Result<()> {
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x86_64",
        "aarch64" => "aarch64",
        other => bail!("releases are built for x86_64 and aarch64 Linux, not {other}"),
    };
    let asset = |name: &str| {
        release
            .assets
            .iter()
            .find(|asset| asset.name == name)
            .ok_or_else(|| anyhow!("the {} release has no {name}", release.tag_name))
    };
    let sums = asset("SHA256SUMS")?;
    let sums = parse_sums(&String::from_utf8_lossy(
        &download_asset(base, sums, SMALL_BYTES).await?,
    ));
    let program_name = format!("wayline-{version}-{arch}-linux");
    let mut archives = vec![(format!("{program_name}.tar.gz"), program_name, false)];
    if !web.is_empty() {
        let name = format!("wayline-web-{version}-{web}");
        archives.push((format!("{name}.tar.gz"), name, true));
    }

    fs::create_dir_all(folder.releases())
        .with_context(|| format!("making {}", folder.releases().display()))?;
    let part = folder.releases().join(format!(".{version}.part"));
    let _ = fs::remove_dir_all(&part);
    fs::create_dir_all(&part).with_context(|| format!("making {}", part.display()))?;
    for (file, top, is_web) in &archives {
        let found = asset(file)?;
        let bytes = download_asset(base, found, ARCHIVE_BYTES).await?;
        let unpack_spinner = super::ui::Spinner::start(format!("Verifying and unpacking {file}"));
        let digest = hex(&Sha256::digest(&bytes));
        let listed = match sums.get(file.as_str()) {
            Some(listed) => listed,
            None => {
                unpack_spinner.finish_err(format!("{file} missing from SHA256SUMS"), None);
                bail!("SHA256SUMS doesn't list {file}");
            }
        };
        if &digest != listed {
            unpack_spinner.finish_err(format!("{file} checksum mismatch"), None);
            bail!("{file} doesn't match SHA256SUMS, so it wasn't installed");
        }
        if let Some(recorded) = &found.digest
            && recorded.strip_prefix("sha256:") != Some(digest.as_str())
        {
            unpack_spinner.finish_err(format!("{file} digest mismatch"), None);
            bail!(
                "{file} doesn't match the SHA-256 GitHub recorded for it, so it wasn't installed"
            );
        }
        let target = if *is_web {
            part.join("web")
        } else {
            part.clone()
        };
        if let Err(error) = unpack(&bytes, top, &target) {
            unpack_spinner.finish_err(format!("Failed to unpack {file}"), None);
            return Err(error).with_context(|| format!("unpacking {file}"));
        }
        unpack_spinner.finish_ok(format!("Verified and unpacked {file}"), None);
    }
    if !part.join("wayline").is_file() {
        bail!("the program archive has no wayline program");
    }
    if !web.is_empty() && !part.join("web/index.html").is_file() {
        bail!("the web app archive has no index.html");
    }
    fs::write(part.join("VERSION"), format!("{version}\n"))?;
    let final_path = folder.release(version);
    let _ = fs::remove_dir_all(&final_path);
    fs::rename(&part, &final_path)
        .with_context(|| format!("moving the release into {}", final_path.display()))?;
    Ok(())
}

/// `name -> sha256` from a `sha256sum` listing.
fn parse_sums(text: &str) -> HashMap<String, String> {
    text.lines()
        .filter_map(|line| {
            let (sum, name) = line.split_once(char::is_whitespace)?;
            let name = name.trim_start().trim_start_matches('*');
            (sum.len() == 64 && sum.bytes().all(|byte| byte.is_ascii_hexdigit()))
                .then(|| (name.to_owned(), sum.to_ascii_lowercase()))
        })
        .collect()
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::new(), |mut text, byte| {
        let _ = write!(text, "{byte:02x}");
        text
    })
}

/// Unpacks the files under `top/` in a `.tar.gz` into `target`. Only plain files and folders
/// are kept; anything that would land outside `target` is refused.
fn unpack(bytes: &[u8], top: &str, target: &Path) -> anyhow::Result<()> {
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(bytes));
    for entry in archive.entries()? {
        let mut entry = entry?;
        let path = entry.path()?.into_owned();
        let mut parts = path.components();
        if parts.next() != Some(Component::Normal(top.as_ref())) {
            bail!("{} is outside {top}/", path.display());
        }
        let inner: PathBuf = parts.collect();
        if inner.as_os_str().is_empty() {
            continue;
        }
        if !inner
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        {
            bail!("{} isn't a plain path", path.display());
        }
        let destination = target.join(&inner);
        match entry.header().entry_type() {
            tar::EntryType::Directory => fs::create_dir_all(&destination)?,
            tar::EntryType::Regular => {
                if let Some(parent) = destination.parent() {
                    fs::create_dir_all(parent)?;
                }
                let mut contents = Vec::new();
                entry.read_to_end(&mut contents)?;
                fs::write(&destination, contents)?;
                let executable = entry.header().mode().unwrap_or(0o644) & 0o111 != 0;
                let mode = if executable { 0o755 } else { 0o644 };
                fs::set_permissions(
                    &destination,
                    std::os::unix::fs::PermissionsExt::from_mode(mode),
                )?;
            }
            other => bail!("{} is a {other:?}, not a file or folder", path.display()),
        }
    }
    Ok(())
}

/// Downloads a release file: over HTTPS, or from the same place as a test's releases address.
async fn download_asset(base: &str, asset: &Asset, limit: usize) -> anyhow::Result<Vec<u8>> {
    let url = &asset.browser_download_url;
    let origin = |text: &str| text.split('/').take(3).collect::<Vec<_>>().join("/");
    if !url.starts_with("https://") && origin(url) != origin(base) {
        bail!("{} would be downloaded without HTTPS", asset.name);
    }
    download(url, limit, Some(&asset.name)).await
}

async fn download(url: &str, limit: usize, label: Option<&str>) -> anyhow::Result<Vec<u8>> {
    let url = url.to_owned();
    let label = label.map(str::to_owned);
    tokio::task::spawn_blocking(move || match label {
        Some(label) => {
            let reporter: std::sync::Arc<dyn wayline_build::progress::Reporter> =
                std::sync::Arc::new(super::ui::BuildReporter::new());
            wayline_build::progress::with_reporter(reporter, || {
                wayline_build::fetch::download_small_progress(&url, limit, &label)
            })
        }
        None => wayline_build::fetch::download_small(&url, limit),
    })
    .await
    .map_err(|error| anyhow!("the download stopped: {error}"))?
}

/// Runs the new program's `version` and `check` with the current settings.
fn check_program(program: &Path, version: &Version, config: Option<&Path>) -> anyhow::Result<()> {
    let output = Command::new(program)
        .arg("version")
        .output()
        .with_context(|| format!("running {}", program.display()))?;
    let said = String::from_utf8_lossy(&output.stdout);
    if !output.status.success() || said.lines().next() != Some(&format!("wayline {version}")) {
        bail!(
            "{} says it is {:?}, not wayline {version}",
            program.display(),
            said.lines().next().unwrap_or_default()
        );
    }
    let mut check = Command::new(program);
    if let Some(config) = config {
        check.arg("--config").arg(config);
    }
    let output = check
        .arg("check")
        .output()
        .with_context(|| format!("running {} check", program.display()))?;
    if !output.status.success() {
        bail!(
            "wayline {version} doesn't accept these settings, so nothing changed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        );
    }
    Ok(())
}

fn restart(service: &str) -> anyhow::Result<()> {
    let status = Command::new("systemctl")
        .arg("restart")
        .arg(service)
        .status()
        .context("running systemctl")?;
    if !status.success() {
        bail!("`systemctl restart {service}` failed");
    }
    Ok(())
}

/// Waits for the server's `/readyz` to answer 200, updating `spinner` with elapsed time.
fn wait_ready_with_spinner(
    address: SocketAddr,
    spinner: &super::ui::Spinner,
) -> anyhow::Result<()> {
    let start = Instant::now();
    let max_secs = READY_WITHIN.as_secs();
    loop {
        if ready(address) {
            return Ok(());
        }
        let elapsed = start.elapsed();
        spinner.set_detail(format!("{}s / {max_secs}s", elapsed.as_secs()));
        if elapsed > READY_WITHIN {
            bail!("it wasn't ready at {address} within {max_secs} seconds");
        }
        std::thread::sleep(Duration::from_secs(2));
    }
}

fn ready(address: SocketAddr) -> bool {
    use std::io::Write as _;
    let Ok(mut stream) = std::net::TcpStream::connect_timeout(&address, Duration::from_secs(2))
    else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let request = format!(
        "GET /readyz HTTP/1.1\r\nHost: {address}\r\nUser-Agent: wayline-update\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut answer = [0_u8; 16];
    let mut read = 0;
    while read < answer.len() {
        match stream.read(&mut answer[read..]) {
            Ok(0) | Err(_) => break,
            Ok(count) => read += count,
        }
    }
    answer[..read].starts_with(b"HTTP/1.1 200")
}

/// Removes installed releases beyond `keep`, newest kept first, never the current one or the
/// one before it.
fn prune(folder: &Folder, current: &Version, before: Option<&Version>, keep: u32) {
    let keep = usize::try_from(keep).unwrap_or(usize::MAX);
    let installed = folder.installed();
    let protected = |version: &Version| version == current || Some(version) == before;
    let mut room = keep.saturating_sub(
        installed
            .iter()
            .filter(|version| protected(version))
            .count(),
    );
    for version in installed {
        if protected(&version) {
            continue;
        }
        if room > 0 {
            room -= 1;
            continue;
        }
        let _ = fs::remove_dir_all(folder.release(&version));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaves_a_program_nix_installed_to_nix() {
        let message = installed_by_nix(Some(Path::new(
            "/nix/store/0123456789abcdfghijklmnpqrsvwxyz-wayline-0.3.0/bin/wayline",
        )))
        .expect("a program in the Nix store is Nix's to update");
        assert!(message.contains("nixos-rebuild switch"), "{message}");
        assert!(installed_by_nix(Some(Path::new("/opt/wayline/releases/0.3.0/wayline"))).is_none());
        assert!(installed_by_nix(Some(Path::new("/usr/local/bin/wayline"))).is_none());
        assert!(installed_by_nix(None).is_none());
    }

    #[test]
    fn reads_sha256sums() {
        let sums = parse_sums(
            "aaaa  short\n0123456789abcdef0123456789abcdef0123456789abcdef0123456789ABCDEF  wayline-1.0.0-x86_64-linux.tar.gz\n",
        );
        assert_eq!(sums.len(), 1);
        assert_eq!(
            sums["wayline-1.0.0-x86_64-linux.tar.gz"],
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
        );
    }

    fn archive(entries: &[(&str, &[u8], u32)]) -> Vec<u8> {
        let mut builder = tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::fast(),
        ));
        for (path, contents, mode) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_size(contents.len() as u64);
            header.set_mode(*mode);
            header.set_entry_type(tar::EntryType::Regular);
            // `set_path` refuses `..`, so write the name directly, as a hostile archive could.
            let name = &mut header.as_old_mut().name;
            name[..path.len()].copy_from_slice(path.as_bytes());
            header.set_cksum();
            builder.append(&header, *contents).expect("an entry");
        }
        builder
            .into_inner()
            .expect("an archive")
            .finish()
            .expect("gzip")
    }

    #[test]
    fn unpacks_only_the_top_folder() {
        let folder = std::env::temp_dir().join(format!("wayline-unpack-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let good = archive(&[
            ("top/wayline", b"program", 0o755),
            ("top/web/index.html", b"<html>", 0o644),
        ]);
        unpack(&good, "top", &folder).expect("it unpacks");
        assert_eq!(
            fs::read(folder.join("wayline")).expect("the program"),
            b"program"
        );
        let mode = fs::metadata(folder.join("wayline")).expect("metadata");
        assert_eq!(
            std::os::unix::fs::PermissionsExt::mode(&mode.permissions()) & 0o777,
            0o755
        );
        assert!(folder.join("web/index.html").is_file());
        let escape = archive(&[("top/../evil", b"x", 0o644)]);
        assert!(unpack(&escape, "top", &folder.join("second")).is_err());
        assert!(!folder.join("evil").exists());
        let other = archive(&[("other/wayline", b"x", 0o755)]);
        assert!(unpack(&other, "top", &folder.join("third")).is_err());
        let _ = fs::remove_dir_all(&folder);
    }

    #[test]
    fn switches_and_keeps_the_last_releases() {
        let root = std::env::temp_dir().join(format!("wayline-releases-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let folder = Folder { root: root.clone() };
        for version in ["0.1.0", "0.2.0", "0.3.0", "0.4.0"] {
            let path = folder.release(&Version::parse(version).expect("a version"));
            fs::create_dir_all(&path).expect("a release folder");
            fs::write(path.join("wayline"), "").expect("a program");
            fs::write(path.join("VERSION"), format!("{version}\n")).expect("a version file");
        }
        let v = |text: &str| Version::parse(text).expect("a version");
        folder.switch(&v("0.3.0")).expect("switched");
        assert_eq!(folder.current(), Some(v("0.3.0")));
        folder.switch(&v("0.4.0")).expect("switched");
        assert_eq!(folder.current(), Some(v("0.4.0")));
        prune(&folder, &v("0.4.0"), Some(&v("0.3.0")), 2);
        assert_eq!(folder.installed(), [v("0.4.0"), v("0.3.0")]);
        let _ = fs::remove_dir_all(&root);
    }

    /// A release on a local server, like GitHub's: its API answer and its files.
    async fn release_server(version: &'static str, broken: bool) -> String {
        use axum::{Router, extract::Path as UrlPath, routing::get};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("a port");
        let address = listener.local_addr().expect("an address");
        let base = format!("http://{address}/releases");
        let arch = std::env::consts::ARCH;
        let script = format!(
            "#!/bin/sh\ncase \"$1\" in version) echo 'wayline {version}'; echo 'API v1';; *) exit 0;; esac\n"
        );
        let program = archive_with_mode(
            &format!("wayline-{version}-{arch}-linux/wayline"),
            script.as_bytes(),
            0o755,
        );
        let web = archive_with_mode(
            &format!("wayline-web-{version}-area/index.html"),
            b"<html>",
            0o644,
        );
        let program_name = format!("wayline-{version}-{arch}-linux.tar.gz");
        let web_name = format!("wayline-web-{version}-area.tar.gz");
        let mut sums = format!(
            "{}  {program_name}\n{}  {web_name}\n",
            hex(&Sha256::digest(&program)),
            hex(&Sha256::digest(&web))
        );
        if broken {
            sums = sums.replacen(&hex(&Sha256::digest(&program)), &"0".repeat(64), 1);
        }
        let files: HashMap<String, Vec<u8>> = HashMap::from([
            (program_name.clone(), program),
            (web_name.clone(), web),
            ("SHA256SUMS".to_owned(), sums.into_bytes()),
        ]);
        let release = serde_json::json!({
            "tag_name": format!("v{version}"),
            "assets": files.keys().map(|name| serde_json::json!({
                "name": name,
                "browser_download_url": format!("http://{address}/files/{name}"),
            })).collect::<Vec<_>>(),
        });
        let app = Router::new()
            .route(
                "/releases/latest",
                get(move || {
                    let release = release.clone();
                    async move { axum::Json(release) }
                }),
            )
            .route(
                "/files/{name}",
                get(move |UrlPath(name): UrlPath<String>| {
                    let body = files.get(&name).cloned().unwrap_or_default();
                    async move { body }
                }),
            );
        tokio::spawn(async move { axum::serve(listener, app).await });
        base
    }

    fn archive_with_mode(path: &str, contents: &[u8], mode: u32) -> Vec<u8> {
        archive(&[(path, contents, mode)])
    }

    fn settings_for(root: &Path) -> Settings {
        let mut settings = Settings::default();
        settings.update.folder = root.display().to_string();
        settings.update.web = "area".to_owned();
        settings.update.service = String::new();
        settings
    }

    fn args() -> UpdateArgs {
        UpdateArgs {
            to: None,
            check: false,
            no_restart: false,
        }
    }

    #[tokio::test]
    async fn installs_the_latest_release_and_its_web_app() {
        let root = std::env::temp_dir().join(format!("wayline-update-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let base = release_server("9.9.9", false).await;
        let settings = settings_for(&root);
        let message = update(&settings, None, &args(), Some(base.clone()))
            .await
            .expect("it installs");
        assert!(message.contains("installed wayline 9.9.9"), "{message}");
        let folder = Folder { root: root.clone() };
        assert_eq!(folder.current(), Version::parse("9.9.9").ok());
        assert!(root.join("current/web/index.html").is_file());
        assert!(root.join("current/wayline").is_file());
        let again = update(&settings, None, &args(), Some(base))
            .await
            .expect("nothing to do");
        assert!(again.contains("nothing to do"), "{again}");
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn refuses_an_archive_that_does_not_match_its_checksum() {
        let root = std::env::temp_dir().join(format!("wayline-update-bad-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let base = release_server("9.9.8", true).await;
        let error = update(&settings_for(&root), None, &args(), Some(base))
            .await
            .expect_err("it refuses");
        assert!(
            format!("{error:#}").contains("doesn't match SHA256SUMS"),
            "{error:#}"
        );
        assert!(!root.join("current").exists());
        assert!(!root.join("releases/9.9.8").exists());
        let _ = fs::remove_dir_all(&root);
    }
}
