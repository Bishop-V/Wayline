//! Structured logs. One JSON line per event, on standard output for systemd's journal.
//!
//! The request log line holds the request id, method, route template, status and duration,
//! and nothing a visitor sent. `WAYLINE_LOG` sets the level (default `info`); levels below
//! `info` are for local development only.

use tracing::Subscriber;
use tracing_subscriber::{EnvFilter, fmt::MakeWriter};

/// The log subscriber, writing JSON lines to `writer`.
pub fn subscriber<W>(writer: W) -> impl Subscriber + Send + Sync + 'static
where
    W: for<'writer> MakeWriter<'writer> + Send + Sync + 'static,
{
    let filter = EnvFilter::try_from_env("WAYLINE_LOG").unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt()
        .json()
        .with_current_span(false)
        .with_span_list(false)
        .with_env_filter(filter)
        .with_writer(writer)
        .finish()
}
