use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::ServerDocument;

/// The answer to `GET /api/wayline/v1/meta`: what this server is and what it offers, so a
/// client can adapt to a host that has some modules switched off.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Meta {
    /// The server's version.
    pub server_version: String,
    /// The API versions this server answers, such as `v1`.
    pub api_versions: Vec<String>,
    /// The modules switched on, by name, such as `search`.
    pub modules: Vec<String>,
    /// The data release being served, if any is loaded.
    pub release: Option<String>,
    /// Limits that apply to every visitor.
    pub limits: Limits,
    /// What the server says about itself, the same document as `/.well-known/wayline-server`.
    pub server: ServerDocument,
}

/// Limits a client should stay within.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Limits {
    /// Requests a visitor may make in a minute.
    pub requests_per_minute: u32,
    /// The largest request body accepted, in bytes.
    pub body_limit_bytes: u64,
    /// How long the server works on one request before giving up, in milliseconds.
    pub request_timeout_ms: u64,
}

/// The answer to `GET /readyz`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ReadyReport {
    /// True when every switched-on module is ready.
    pub ready: bool,
    /// The modules that aren't ready, with the reason each gave.
    pub not_ready: Vec<NotReady>,
}

/// One module that isn't ready.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct NotReady {
    /// The module's name.
    pub module: String,
    /// Why, in words. Never holds personal data.
    pub reason: String,
}
