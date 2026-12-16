//! `wayline-server [--config PATH] [--check-config] [--print-openapi]`
//!
//! Starts the server with the settings in `PATH` (every setting has a default, so the file
//! may be short or absent). `--check-config` reads and checks the settings, then stops.
//! `--print-openapi` prints the API's OpenAPI description and stops; `cargo xtask spec` uses it.

use std::{future::IntoFuture, net::SocketAddr, path::PathBuf, process::ExitCode, sync::Arc};

use tokio::{net::TcpListener, sync::watch, task::JoinSet};
use wayline_kit::{Metrics, Settings, Shared};
use wayline_server::{App, build_modules, logging, metrics_router, router};

const USAGE: &str = "usage: wayline-server [--config PATH] [--check-config] [--print-openapi]";

#[derive(Debug, Default, PartialEq, Eq)]
struct Args {
    config: Option<PathBuf>,
    check_only: bool,
    print_openapi: bool,
}

fn parse_args(mut args: impl Iterator<Item = String>) -> Result<Args, String> {
    let mut parsed = Args::default();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--config" => {
                parsed.config = Some(args.next().ok_or("--config needs a path")?.into());
            }
            "--check-config" => parsed.check_only = true,
            "--print-openapi" => parsed.print_openapi = true,
            other => return Err(format!("unknown argument {other}")),
        }
    }
    Ok(parsed)
}

#[allow(
    clippy::print_stderr,
    reason = "messages before logging starts, and the answer to --check-config"
)]
fn say(message: &str) {
    eprintln!("wayline-server: {message}");
}

#[allow(clippy::print_stdout, reason = "the answer to --print-openapi")]
fn print_openapi() {
    print!("{}", wayline_server::openapi_json());
}

#[tokio::main]
async fn main() -> ExitCode {
    let args = match parse_args(std::env::args().skip(1)) {
        Ok(args) => args,
        Err(message) => {
            say(&format!("{message}\n{USAGE}"));
            return ExitCode::from(2);
        }
    };
    if args.print_openapi {
        print_openapi();
        return ExitCode::SUCCESS;
    }
    let loaded = match &args.config {
        Some(path) => Settings::from_path(path),
        None => Ok(Settings::default()),
    };
    let mut settings = match loaded {
        Ok(settings) => settings,
        Err(error) => {
            say(&error.to_string());
            return ExitCode::from(2);
        }
    };

    if args.check_only {
        return match build_modules(&mut settings, &Shared::new(), true).await {
            Ok(_) => {
                say("settings are valid");
                ExitCode::SUCCESS
            }
            Err(error) => {
                say(&error.to_string());
                ExitCode::from(2)
            }
        };
    }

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

    let shared = Shared::new();
    let modules = match build_modules(&mut settings, &shared, false).await {
        Ok(modules) => modules,
        Err(error) => {
            tracing::error!(error = %error, "can't start the modules");
            return ExitCode::FAILURE;
        }
    };
    match run(settings, modules).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!(error = %error, "stopped");
            ExitCode::FAILURE
        }
    }
}

async fn run(settings: Settings, modules: wayline_server::Modules) -> anyhow::Result<()> {
    let server = settings.server;
    let tasks = modules.take_tasks();
    let metrics = Arc::new(Metrics::default());
    let app = Arc::new(App::new(server.clone(), modules, Arc::clone(&metrics)));
    let names = app.modules().names();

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
    tokio::spawn(async move {
        shutdown_signal().await;
        let _ = stop.send(true);
    });

    tracing::info!(
        listen = %server.listen,
        metrics_listen = %server.metrics_listen,
        modules = ?names,
        "listening"
    );
    let api_server = axum::serve(
        api,
        router(app).into_make_service_with_connect_info::<SocketAddr>(),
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

/// Finishes open requests and stops on Ctrl-C or SIGTERM (what systemd sends).
async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
}

#[cfg(test)]
mod tests {
    use super::{Args, parse_args};

    fn args(list: &[&str]) -> impl Iterator<Item = String> {
        list.iter()
            .map(|arg| (*arg).to_owned())
            .collect::<Vec<_>>()
            .into_iter()
    }

    #[test]
    fn no_arguments_means_defaults() {
        assert_eq!(parse_args(args(&[])), Ok(Args::default()));
    }

    #[test]
    fn takes_the_config_path_and_check_flag() {
        let parsed = parse_args(args(&["--config", "wayline.toml", "--check-config"]))
            .expect("valid arguments");
        assert_eq!(parsed.config.as_deref(), Some("wayline.toml".as_ref()));
        assert!(parsed.check_only);
        assert!(
            parse_args(args(&["--print-openapi"]))
                .expect("valid")
                .print_openapi
        );
    }

    #[test]
    fn refuses_unknown_arguments() {
        assert!(parse_args(args(&["--listen", "127.0.0.1:1"])).is_err());
        assert!(parse_args(args(&["--config"])).is_err());
    }
}
