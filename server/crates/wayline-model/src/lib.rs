//! Request, response and error types of the Wayline API.
//!
//! This crate is layer 0: it depends on nothing else in the workspace, so every other crate
//! and every generated client can share these types. See `README.md` beside this file.

mod meta;
mod problem;
mod server;

pub use meta::{Limits, Meta, NotReady, ReadyReport};
pub use problem::{PROBLEM_TYPE_BASE, Problem, ProblemKind};
pub use server::{
    Access, Coverage, CoverageType, FloorRange, ModuleOffer, Privacy, ServerDocument, ServerKind,
    Source, is_server_id,
};
