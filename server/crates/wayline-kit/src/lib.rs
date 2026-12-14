//! Shared plumbing for the Wayline server's modules.
//!
//! This crate is layer 1. It will hold the `Module` trait, configuration loading, the shared
//! HTTP client, caches, rate limiting and telemetry. For now it holds the privacy wrapper that
//! everything else builds on. See `README.md` beside this file.

mod private;

pub use private::Private;
