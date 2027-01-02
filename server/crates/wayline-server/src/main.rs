//! The `wayline` command: sets up, checks and runs a Wayline server.
//!
//! `wayline init` writes a settings file, `wayline check` checks it, `wayline data sync` builds
//! the data the server reads, `wayline doctor` says what to fix before a server goes public, and
//! `wayline serve` (the default) starts it. Run `wayline --help` for the rest.

mod cli;

use std::{
    future::IntoFuture,
    net::SocketAddr,
    path::{Path, PathBuf},
    process::ExitCode,
    sync::Arc,
};

use clap::{CommandFactory, Parser, Subcommand};
use tokio::{net::TcpListener, sync::watch, task::JoinSet};
use wayline_kit::{Metrics, Release, Settings, Shared};
use wayline_server::{App, ClientIds, build_modules, logging, metrics_router, router, with_site};

use crate::cli::{areas, data, doctor, init, say, show, update};

/// Sets up, checks and runs a Wayline server.
#[derive(Debug, Parser)]
#[command(name = "wayline", version, about, styles = cli::ui::clap_styles())]
struct Args {
    /// The settings file. Without it, `./wayline.toml` is used if it exists, then
    /// `/etc/wayline/wayline.toml`, and otherwise every setting is at its default.
    #[arg(
        long,
        short,
        global = true,
        env = "WAYLINE_CONFIG",
        value_name = "PATH"
    )]
    config: Option<PathBuf>,

    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Writes a settings file for a new server, asking for anything not given as an option.
    #[command(
        after_help = "Examples:\n  wayline init\n  wayline init --yes --data-folder /var/lib/wayline/data"
    )]
    Init(Box<init::InitArgs>),
    /// Checks the settings file and stops.
    #[command(
        after_help = "Exit codes: 0 valid, 2 not valid.\n\nExamples:\n  wayline check\n  wayline check --quiet --config /etc/wayline/wayline.toml   # for systemd ExecStartPre"
    )]
    Check(CheckArgs),
    /// Builds the data the server reads, from the `[data]` settings.
    #[command(subcommand)]
    Data(DataCommand),
    /// Checks the settings and the running server, and says what to fix before going public.
    #[command(
        after_help = "Exit codes: 0 no problems (warnings too, unless --strict), 1 a problem, or a warning with --strict, 2 the settings file does not load.\n\nExamples:\n  wayline doctor\n  wayline doctor --json | jq '.findings[] | select(.level != \"ok\")'"
    )]
    Doctor(doctor::DoctorArgs),
    /// Prints a completion script for a shell, such as `wayline completions bash`.
    #[command(
        after_help = "Examples:\n  wayline completions bash | sudo tee /etc/bash_completion.d/wayline\n  wayline completions zsh > ~/.zfunc/_wayline"
    )]
    Completions {
        /// The shell to write completions for.
        shell: clap_complete::Shell,
    },
    /// Says which settings file is in use.
    #[command(subcommand)]
    Config(ConfigCommand),
    /// Starts the server, with the built web app too when `[web]` names it. This is what
    /// `wayline` does with no command.
    Serve,
    /// Prints the API's OpenAPI description.
    Spec,
    #[command(after_help = "Examples:\n  wayline update --check\n  wayline update --to 0.3.0")]
    /// Installs the latest release (or `--to` a version) into `update.folder`, restarts the
    /// server, and puts the last release back if the new one doesn't come up.
    Update(cli::install::UpdateArgs),
    /// Prints the program's version and the API version it serves.
    Version(VersionArgs),
}

#[derive(Debug, Subcommand)]
enum ConfigCommand {
    /// Prints the settings file in use and why: `--config`, `WAYLINE_CONFIG`, `./wayline.toml`,
    /// `/etc/wayline/wayline.toml`, or none (every setting at its default).
    Path,
}

#[derive(Debug, clap::Args)]
struct CheckArgs {
    /// Print nothing and answer with the exit code only.
    #[arg(long, short, conflicts_with = "json")]
    quiet: bool,
    /// Print the result as JSON.
    #[arg(long)]
    json: bool,
}

#[derive(Debug, Subcommand)]
enum DataCommand {
    #[command(after_help = "Examples:\n  wayline data sync\n  wayline data sync --force")]
    /// Gets the map extract, rebuilds what changed into a new release folder, and points the
    /// data folder's `current` at it in one step. Runs in the foreground and never serves.
    Sync(data::SyncArgs),
    /// Validates and packs a finished release folder for publishing, writing `release.json` last.
    Export(data::ExportArgs),
    /// Lists and chooses the areas sync builds, by name.
    #[command(subcommand)]
    Areas(areas::AreasCommand),
}

#[derive(Debug, clap::Args)]
struct VersionArgs {
    /// Also ask GitHub whether a newer release is out. Sends one request and nothing about this
    /// server.
    #[arg(long)]
    check: bool,
    /// Print the versions (and the `--check` answer) as JSON.
    #[arg(long)]
    json: bool,
}

/// The file in the current folder that is used when no settings file is named.
const DEFAULT_CONFIG: &str = "wayline.toml";

/// The settings file a server installed on the host keeps, used when no other is found.
const SYSTEM_CONFIG: &str = "/etc/wayline/wayline.toml";

/// Which settings file to read: the one named, else `./wayline.toml` if it exists, else
/// `/etc/wayline/wayline.toml` if it exists, else none.
fn settings_path(named: Option<PathBuf>) -> Option<PathBuf> {
    named.or_else(|| {
        [PathBuf::from(DEFAULT_CONFIG), PathBuf::from(SYSTEM_CONFIG)]
            .into_iter()
            .find(|path| path.is_file())
    })
}

/// Prints which settings file is in use, and why.
fn config_path(named: Option<PathBuf>) -> ExitCode {
    let why = if named.is_some() {
        if std::env::var_os("WAYLINE_CONFIG").is_some() {
            "named by --config or WAYLINE_CONFIG"
        } else {
            "named by --config"
        }
    } else {
        "found by looking in ./wayline.toml, then /etc/wayline/wayline.toml"
    };
    match settings_path(named) {
        Some(path) => show(&format!("{}\n({why})\n", path.display())),
        None => show("none\n(no settings file found, so every setting is at its default)\n"),
    }
    ExitCode::SUCCESS
}

fn load_settings(path: Option<&PathBuf>) -> Result<Settings, String> {
    match path {
        Some(path) => Settings::from_path(path).map_err(|error| error.to_string()),
        None => Ok(Settings::default()),
    }
}

#[tokio::main]
async fn main() -> ExitCode {
    let args = Args::parse();
    let command = args.command.unwrap_or(Command::Serve);
    if let Command::Init(init_args) = &command {
        return init::run(init_args);
    }
    match command {
        Command::Spec => {
            show(&wayline_server::openapi_json());
            return ExitCode::SUCCESS;
        }
        Command::Completions { shell } => {
            let mut command = Args::command();
            clap_complete::generate(shell, &mut command, "wayline", &mut std::io::stdout());
            return ExitCode::SUCCESS;
        }
        Command::Config(ConfigCommand::Path) => {
            return config_path(args.config);
        }
        Command::Version(version) => {
            if version.json {
                let mut out = serde_json::json!({
                    "version": env!("CARGO_PKG_VERSION"),
                    "api": wayline_server::API_VERSION,
                });
                if version.check {
                    let found = update::check(update::releases_url().as_deref()).await;
                    out["update"] = serde_json::Value::String(found.message());
                }
                show(&format!("{out}\n"));
                return ExitCode::SUCCESS;
            }
            show(&format!(
                "wayline {}\nAPI {}\n",
                env!("CARGO_PKG_VERSION"),
                wayline_server::API_VERSION
            ));
            if version.check {
                let spinner = cli::ui::Spinner::start("Checking for newer release");
                let found = update::check(update::releases_url().as_deref()).await;
                spinner.clear();
                show(&format!("{}\n", found.message()));
            }
            return ExitCode::SUCCESS;
        }
        _ => {}
    }

    let path = settings_path(args.config);
    // Before the settings are loaded, so a list that stops them loading can be mended.
    if let Command::Data(DataCommand::Areas(command)) = &command {
        return areas::run(path.as_deref(), command);
    }
    let mut settings = match load_settings(path.as_ref()) {
        Ok(settings) => settings,
        Err(message) => return not_loaded(&command, path.as_deref(), &message),
    };

    data::coverage_from_areas(&mut settings);

    match command {
        Command::Check(check) => {
            let quiet = check.quiet || check.json;
            let spinner = (!quiet).then(|| cli::ui::Spinner::start("Checking settings"));
            let result = build_modules(&mut settings, &Shared::new(), true).await;
            if check.json {
                let error = result.as_ref().err().map(ToString::to_string);
                show_check(path.as_deref(), error.as_deref());
            }
            match result {
                Ok(_) => {
                    let message = match &path {
                        Some(path) => format!("{} is valid", path.display()),
                        None => "no settings file, and the defaults are valid".to_owned(),
                    };
                    if let Some(spinner) = spinner {
                        spinner.finish_ok(message, None);
                    }
                    ExitCode::SUCCESS
                }
                Err(error) => {
                    if let Some(spinner) = spinner {
                        spinner.finish_err("Settings check failed", Some(&error.to_string()));
                    }
                    ExitCode::from(2)
                }
            }
        }
        Command::Doctor(doctor_args) => doctor::run(settings, path.as_deref(), &doctor_args).await,
        Command::Data(DataCommand::Sync(sync)) => {
            data::run(&settings.data, &settings.update.service, &sync)
        }
        Command::Data(DataCommand::Export(export)) => data::run_export(&settings.data, &export),
        Command::Update(update) => {
            ExitCode::from(cli::install::run(&settings, path.as_deref(), &update).await)
        }
        _ => serve(settings, path).await,
    }
}

/// `check --json`'s answer.
fn show_check(file: Option<&Path>, error: Option<&str>) {
    let file = file.map(|path| path.display().to_string());
    let out = match error {
        None => serde_json::json!({"valid": true, "file": file}),
        Some(error) => serde_json::json!({"valid": false, "file": file, "error": error}),
    };
    show(&format!("{out}\n"));
}

/// Says that the settings didn't load, in the form the command was asked for.
fn not_loaded(command: &Command, path: Option<&Path>, message: &str) -> ExitCode {
    match command {
        Command::Check(check) if check.json => show_check(path, Some(message)),
        Command::Check(check) if check.quiet => {}
        Command::Doctor(args) if args.json() => doctor::show_not_loaded(message),
        _ => say(message),
    }
    ExitCode::from(2)
}

async fn serve(mut settings: Settings, path: Option<PathBuf>) -> ExitCode {
    if tracing::subscriber::set_global_default(logging::subscriber(std::io::stdout)).is_err() {
        say("logging was already set up");
    }
    // The default panic message can hold values from a request, so only the place is logged.
    std::panic::set_hook(Box::new(|info| {
        let place = info
            .location()
            .map(|location| format!("{}:{}", location.file(), location.line()));
        tracing::error!(place = ?place, "panicked");
    }));
    match &path {
        Some(path) => tracing::info!(settings = %path.display(), "read settings"),
        None => tracing::info!("no settings file, so every setting is at its default"),
    }

    let client_ids = ClientIds::from_settings(&settings);
    let shared = Shared::new();
    let modules = match build_modules(&mut settings, &shared, false).await {
        Ok(modules) => modules,
        Err(error) => {
            // With its causes, which say which file or setting to look at.
            tracing::error!(error = %format_args!("{error:#}"), "can't start the modules");
            return ExitCode::FAILURE;
        }
    };
    match run(settings, modules, &client_ids).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!(error = %error, "stopped");
            ExitCode::FAILURE
        }
    }
}

async fn run(
    settings: Settings,
    modules: wayline_server::Modules,
    client_ids: &ClientIds,
) -> anyhow::Result<()> {
    let server = settings.server;
    let data_folder = PathBuf::from(&settings.data.folder);
    let tasks = modules.take_tasks();
    let metrics = Arc::new(Metrics::default());
    let app = Arc::new(App::new(server.clone(), modules, Arc::clone(&metrics)));
    let names = app.modules().names();
    let mut active_release = match current_data_release(&data_folder) {
        Ok(release) => release.map(|release| release.id),
        Err(error) => {
            tracing::warn!(%error, "couldn't identify the current data release");
            None
        }
    };
    let routes = if settings.web.root.is_empty() {
        router(Arc::clone(&app))
    } else {
        tracing::info!(base_path = %settings.web.base_path, "serving the web app");
        let data = (!settings.data.folder.is_empty())
            .then(|| std::path::PathBuf::from(&settings.data.folder));
        with_site(
            router(Arc::clone(&app)),
            &settings.web,
            data.as_deref(),
            client_ids,
        )?
    };

    let api = TcpListener::bind(server.listen)
        .await
        .map_err(|error| anyhow::anyhow!("can't listen on {}: {error}", server.listen))?;
    let metrics_listener = TcpListener::bind(server.metrics_listen)
        .await
        .map_err(|error| anyhow::anyhow!("can't listen on {}: {error}", server.metrics_listen))?;

    let mut background = JoinSet::new();
    for task in tasks {
        tracing::info!(task = task.name, "starting background task");
        background.spawn(task.run);
    }

    let (stop, stopped) = watch::channel(false);
    let (reload, mut reloads) = watch::channel(0_u64);
    tokio::spawn(async move {
        signal_loop(stop, reload).await;
    });
    let reload_app = Arc::clone(&app);
    tokio::spawn(async move {
        while reloads.changed().await.is_ok() {
            let release = match current_data_release(&data_folder) {
                Ok(Some(release)) => release,
                Ok(None) => {
                    tracing::warn!("can't reload data: there is no current release");
                    continue;
                }
                Err(error) => {
                    tracing::error!(%error, "couldn't read the current data release");
                    continue;
                }
            };
            if active_release.as_deref() == Some(&release.id) {
                tracing::info!(release = release.id, "data is already current");
                continue;
            }
            match reload_app.modules().on_release(&release).await {
                Ok(()) => {
                    tracing::info!(release = release.id, "loaded the current data release");
                    active_release = Some(release.id);
                }
                Err(error) => {
                    tracing::error!(%error, release = release.id, "couldn't load the current data release");
                }
            }
        }
    });

    tracing::info!(
        listen = %server.listen,
        metrics_listen = %server.metrics_listen,
        modules = ?names,
        "listening"
    );
    // Answers go out as soon as they're written: without this, a file's headers and its body
    // can wait for the visitor's acknowledgement (Nagle's algorithm), adding about 40 ms.
    let api = axum::serve::ListenerExt::tap_io(api, |connection: &mut tokio::net::TcpStream| {
        if let Err(error) = connection.set_nodelay(true) {
            tracing::debug!(%error, "couldn't switch off Nagle's algorithm on a connection");
        }
    });
    let api_server = axum::serve(
        api,
        routes.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(wait_for_stop(stopped.clone()))
    .into_future();
    let metrics_server = axum::serve(metrics_listener, metrics_router(metrics))
        .with_graceful_shutdown(wait_for_stop(stopped))
        .into_future();
    let (api_result, metrics_result) = tokio::join!(api_server, metrics_server);
    background.abort_all();
    api_result?;
    metrics_result?;
    tracing::info!("stopped cleanly");
    Ok(())
}

async fn wait_for_stop(mut stopped: watch::Receiver<bool>) {
    let _ = stopped.wait_for(|stop| *stop).await;
}

fn current_data_release(folder: &Path) -> anyhow::Result<Option<Release>> {
    if folder.as_os_str().is_empty() {
        return Ok(None);
    }
    let current = folder.join(wayline_build::sync::CURRENT_LINK);
    let path = match std::fs::canonicalize(&current) {
        Ok(path) => path,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let releases = std::fs::canonicalize(folder.join(wayline_build::sync::RELEASES_FOLDER))?;
    anyhow::ensure!(
        path.starts_with(&releases),
        "the current data link doesn't point into the releases folder"
    );
    let manifest = wayline_build::sync::read_manifest(&path)?;
    let id = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| anyhow::anyhow!("the current release has no valid name"))?;
    anyhow::ensure!(
        manifest.id == id,
        "the current data release's manifest doesn't match its folder"
    );
    Ok(Some(Release {
        id: manifest.id,
        path,
    }))
}

/// Keeps serving on SIGHUP and reloads the published data; Ctrl-C and SIGTERM stop cleanly.
async fn signal_loop(stop: watch::Sender<bool>, reload: watch::Sender<u64>) {
    #[cfg(unix)]
    let mut hangup = match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::hangup()) {
        Ok(signal) => Some(signal),
        Err(error) => {
            tracing::error!(%error, "couldn't listen for SIGHUP");
            None
        }
    };
    #[cfg(unix)]
    let mut terminate =
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(signal) => Some(signal),
            Err(error) => {
                tracing::error!(%error, "couldn't listen for SIGTERM");
                None
            }
        };

    loop {
        #[cfg(unix)]
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                let _ = stop.send(true);
                return;
            }
            _ = receive_unix_signal(&mut terminate) => {
                let _ = stop.send(true);
                return;
            }
            _ = receive_unix_signal(&mut hangup) => {
                tracing::info!("received SIGHUP; reloading the current data release");
                reload.send_modify(|generation| *generation = generation.wrapping_add(1));
            }
        }
        #[cfg(not(unix))]
        {
            let _ = tokio::signal::ctrl_c().await;
            let _ = stop.send(true);
            return;
        }
    }
}

#[cfg(unix)]
async fn receive_unix_signal(signal: &mut Option<tokio::signal::unix::Signal>) {
    match signal {
        Some(signal) => {
            let _ = signal.recv().await;
        }
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use clap::{CommandFactory, Parser};

    use super::{Args, Command, current_data_release};

    #[test]
    fn the_command_line_is_well_formed() {
        Args::command().debug_assert();
    }

    #[test]
    fn no_command_means_serve() {
        let args = Args::try_parse_from(["wayline"]).expect("valid arguments");
        assert!(args.command.is_none());
        assert!(args.config.is_none());
    }

    #[test]
    fn takes_the_settings_file_before_or_after_the_command() {
        for list in [
            ["wayline", "--config", "a.toml", "check"],
            ["wayline", "check", "--config", "a.toml"],
        ] {
            let args = Args::try_parse_from(list).expect("valid arguments");
            assert_eq!(args.config.as_deref(), Some("a.toml".as_ref()));
            assert!(matches!(args.command, Some(Command::Check(_))));
        }
    }

    #[test]
    fn data_sync_takes_force() {
        let args =
            Args::try_parse_from(["wayline", "data", "sync", "--force"]).expect("valid arguments");
        assert!(matches!(
            args.command,
            Some(Command::Data(super::DataCommand::Sync(
                super::data::SyncArgs {
                    force: true,
                    no_reload: false,
                }
            )))
        ));
        assert!(Args::try_parse_from(["wayline", "data"]).is_err());
    }

    #[test]
    fn init_takes_data_and_web_settings() {
        let args = Args::try_parse_from([
            "wayline",
            "init",
            "--yes",
            "--data-folder",
            "/var/lib/wayline/data",
            "--extract",
            "https://example.org/region.osm.pbf",
            "--web-root",
            "dist",
            "--web-base-path",
            "/maps/",
        ])
        .expect("valid arguments");
        assert!(matches!(args.command, Some(Command::Init(_))));
    }

    #[test]
    fn refuses_unknown_arguments() {
        assert!(Args::try_parse_from(["wayline", "--listen", "127.0.0.1:1"]).is_err());
        assert!(Args::try_parse_from(["wayline", "--config"]).is_err());
        assert!(Args::try_parse_from(["wayline", "launch"]).is_err());
    }

    #[test]
    fn scripting_options_parse() {
        for words in [
            &["wayline", "completions", "bash"][..],
            &["wayline", "config", "path"],
            &["wayline", "doctor", "--json", "--strict"],
            &["wayline", "check", "--quiet"],
            &["wayline", "check", "--json"],
            &["wayline", "version", "--json", "--check"],
        ] {
            assert!(Args::try_parse_from(words).is_ok(), "{words:?}");
        }
        assert!(Args::try_parse_from(["wayline", "check", "--quiet", "--json"]).is_err());
        assert!(Args::try_parse_from(["wayline", "completions", "nope"]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn finds_only_a_valid_current_release() {
        let folder = std::env::temp_dir().join(format!(
            "wayline-current-release-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("time after epoch")
                .as_nanos()
        ));
        let release = folder.join("releases").join("release-one");
        std::fs::create_dir_all(&release).expect("release folder");
        std::fs::write(
            release.join(wayline_build::sync::MANIFEST_FILE),
            serde_json::to_vec(&wayline_build::sync::Manifest {
                format: wayline_build::sync::RELEASE_FORMAT_VERSION,
                id: "release-one".to_owned(),
                created: "2026-12-20T00:00:00Z".to_owned(),
                builder: "wayline test".to_owned(),
                fingerprint: "test".to_owned(),
                stages: Vec::new(),
                sources: Vec::new(),
                files: Vec::new(),
            })
            .expect("manifest JSON"),
        )
        .expect("manifest");
        std::os::unix::fs::symlink("releases/release-one", folder.join("current"))
            .expect("current link");

        assert_eq!(
            current_data_release(&folder)
                .expect("valid release")
                .expect("release")
                .id,
            "release-one"
        );

        std::fs::remove_dir_all(folder).expect("remove test folder");
    }
}
