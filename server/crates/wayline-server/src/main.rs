//! `wayline-server [--listen ADDRESS]`
//!
//! Starts the server. Settings from a TOML file replace the `--listen` flag in a later step of
//! the foundation phase.

use std::{net::SocketAddr, process::ExitCode};

use wayline_server::{DEFAULT_LISTEN, router};

#[tokio::main]
async fn main() -> ExitCode {
    let listen = match listen_address(std::env::args().skip(1)) {
        Ok(address) => address,
        Err(message) => {
            #[allow(clippy::print_stderr, reason = "logging isn't set up yet in this step")]
            {
                eprintln!("wayline-server: {message}");
            }
            return ExitCode::from(2);
        }
    };

    let listener = match tokio::net::TcpListener::bind(listen).await {
        Ok(listener) => listener,
        Err(error) => {
            #[allow(clippy::print_stderr, reason = "logging isn't set up yet in this step")]
            {
                eprintln!("wayline-server: can't listen on {listen}: {error}");
            }
            return ExitCode::FAILURE;
        }
    };

    let served = axum::serve(listener, router())
        .with_graceful_shutdown(shutdown_signal())
        .await;
    match served {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            #[allow(clippy::print_stderr, reason = "logging isn't set up yet in this step")]
            {
                eprintln!("wayline-server: stopped: {error}");
            }
            ExitCode::FAILURE
        }
    }
}

/// Reads `--listen ADDRESS` from the arguments, or gives the default.
fn listen_address(mut args: impl Iterator<Item = String>) -> Result<SocketAddr, String> {
    let mut listen = DEFAULT_LISTEN.to_owned();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--listen" => listen = args.next().ok_or("--listen needs an address")?,
            other => return Err(format!("unknown argument {other}")),
        }
    }
    listen
        .parse()
        .map_err(|_| format!("{listen} isn't an address like {DEFAULT_LISTEN}"))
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
    use super::listen_address;

    fn args(list: &[&str]) -> impl Iterator<Item = String> {
        list.iter()
            .map(|arg| (*arg).to_owned())
            .collect::<Vec<_>>()
            .into_iter()
    }

    #[test]
    fn defaults_to_localhost() {
        let address = listen_address(args(&[])).expect("the default parses");
        assert!(address.ip().is_loopback());
    }

    #[test]
    fn takes_the_listen_flag() {
        let address = listen_address(args(&["--listen", "127.0.0.1:9000"])).expect("parses");
        assert_eq!(address.port(), 9000);
    }

    #[test]
    fn refuses_unknown_arguments() {
        assert!(listen_address(args(&["--port", "1"])).is_err());
        assert!(listen_address(args(&["--listen"])).is_err());
        assert!(listen_address(args(&["--listen", "nowhere"])).is_err());
    }
}
