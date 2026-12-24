//! Shared plumbing for the Wayline server's modules.
//!
//! This crate is layer 1: it depends only on `wayline-model`, and modules depend on it instead
//! of on each other. It holds the `Module` trait, the settings file, the rate limiter, request
//! metrics, the shared outbound HTTP client and a cache for its answers, the privacy wrapper and the visitor's address. See
//! `README.md` beside this file.

mod areas;
mod cache;
mod coverage;
pub mod http;
mod links;
mod metrics;
mod module;
mod private;
mod problem;
mod rate_limit;
mod redirect;
mod settings;
mod visitor;

pub use areas::{Area, all_areas, find_area};
pub use cache::{Cache, FAILURE_MEMORY, Flight, Flights};
pub use coverage::covers;
pub use http::{
    USER_AGENT, Upstream, UpstreamError, UpstreamOutcome, UpstreamRequest, UpstreamResponse,
    UpstreamSettings,
};
pub use links::{AlertSource, BoardFuture, BoardSource};
pub use metrics::{Metrics, StatusClass};
pub use module::{BackgroundTask, Module, Readiness, Release, Shared};
pub use private::Private;
pub use problem::{ApiProblem, PROBLEM_CONTENT_TYPE};
pub use rate_limit::{Decision, RateLimiter};
pub use settings::{
    BasemapSettings, CorsSettings, DataSettings, IdentitySettings, MainRoadsSettings,
    ModuleSection, PackSettings, RateLimitSettings, RoutingDataSettings, ServerSettings, Settings,
    SettingsError, TransitDataSettings, UpdateSettings, Validate, WebSettings, check_rings,
};
pub use visitor::Visitor;
