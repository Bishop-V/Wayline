//! Builds Wayline's data from OpenStreetMap extracts, as a set of stages that each rerun only
//! when their inputs or version change. Runs as its own low-priority job, never inside the
//! server: `wayline data sync` and the `wayline-build` program both run it. See
//! `docs/backend/data.md` and this crate's README.

pub mod address;
pub mod area;
pub mod areas;
pub mod download;
pub mod export;
pub mod fetch;
pub mod geometry;
pub mod house_numbers;
pub mod lookup;
pub mod osm;
pub mod place;
pub mod progress;
pub mod stage;
pub mod stages;
pub mod sync;
pub mod tiles;
pub mod transit_zones;
