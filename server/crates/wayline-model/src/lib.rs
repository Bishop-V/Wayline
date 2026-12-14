//! Request, response and error types of the Wayline API.
//!
//! This crate is layer 0: it depends on nothing else in the workspace, so every other crate
//! and every generated client can share these types. See `README.md` beside this file.

mod problem;

pub use problem::Problem;
