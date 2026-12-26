//! Error and outcome types for outbound upstream HTTP calls.

use std::fmt;

use wayline_model::ProblemKind;

use crate::{ApiProblem, redirect};

/// Why a call to an upstream failed. Holds no URL, query or body, so it is safe to log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpstreamError {
    /// The breaker is open after repeated failures; the service wasn't called.
    BreakerOpen,
    /// No answer within the timeout.
    Timeout,
    /// The connection failed.
    Connect,
    /// The request couldn't be built or sent, or the answer broke off.
    Request,
    /// The service redirected somewhere this server doesn't go: an address without https, one
    /// that isn't public, or too many in a row.
    Redirect,
    /// The service answered with this non-success status.
    Status(u16),
    /// The answer was larger than `max_body_bytes`.
    TooLarge,
    /// The answer wasn't what the module expected.
    Decode,
}

impl UpstreamError {
    pub(crate) fn from_reqwest(error: reqwest::Error) -> Self {
        if error.is_timeout() {
            Self::Timeout
        } else if redirect::was_not_public(&error) {
            Self::Redirect
        } else if error.is_connect() {
            Self::Connect
        } else {
            Self::Request
        }
    }

    pub(super) fn counts_as_failure(self) -> bool {
        matches!(self, Self::Timeout | Self::Connect | Self::Request)
    }

    pub(super) fn outcome(self) -> UpstreamOutcome {
        match self {
            Self::BreakerOpen => UpstreamOutcome::Rejected,
            Self::Timeout => UpstreamOutcome::Timeout,
            Self::Connect
            | Self::Request
            | Self::Redirect
            | Self::Status(_)
            | Self::TooLarge
            | Self::Decode => UpstreamOutcome::Failure,
        }
    }
}

impl fmt::Display for UpstreamError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BreakerOpen => f.write_str("the upstream failed repeatedly, so it is paused"),
            Self::Timeout => f.write_str("the upstream didn't answer in time"),
            Self::Connect => f.write_str("couldn't connect to the upstream"),
            Self::Request => f.write_str("the upstream request failed"),
            Self::Redirect => {
                f.write_str("the upstream redirected to an address this server doesn't follow")
            }
            Self::Status(status) => write!(f, "the upstream answered with status {status}"),
            Self::TooLarge => f.write_str("the upstream answer was too large"),
            Self::Decode => f.write_str("the upstream answer couldn't be read"),
        }
    }
}

impl std::error::Error for UpstreamError {}

impl From<UpstreamError> for ApiProblem {
    fn from(_: UpstreamError) -> Self {
        Self::from(ProblemKind::UpstreamUnavailable)
    }
}

/// How one call to an upstream ended, as counted in metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum UpstreamOutcome {
    /// An answer that isn't a failure (4xx answers other than 429 included).
    Ok,
    /// A connection error, a 5xx or 429 answer, or an answer too large to accept.
    Failure,
    /// No answer in time.
    Timeout,
    /// Not sent, because the breaker was open.
    Rejected,
}

impl UpstreamOutcome {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Failure => "failure",
            Self::Timeout => "timeout",
            Self::Rejected => "rejected",
        }
    }
}
