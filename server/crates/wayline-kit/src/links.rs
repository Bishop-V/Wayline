//! What one module may ask of another. Modules never depend on each other, so these traits live
//! here, one module implements them and the server hands them to the module that asks.

use std::{fmt::Debug, future::Future, pin::Pin};

use wayline_model::{Departure, DeparturesResponse, ServiceAlert};

use crate::ApiProblem;

/// Where departure boards get their service alerts. The `live` module implements it.
pub trait AlertSource: Debug + Send + Sync {
    /// The alerts in force for a board: those about one of the stops asked for, or about one of
    /// its departures. Never waits for a feed.
    fn alerts_for(&self, stop_ids: &[String], departures: &[Departure]) -> Vec<ServiceAlert>;
}

/// The answer to [`BoardSource::board`].
pub type BoardFuture<'a> =
    Pin<Box<dyn Future<Output = Result<DeparturesResponse, ApiProblem>> + Send + 'a>>;

/// Where the live connection gets departure boards. The `transit` module implements it.
pub trait BoardSource: Debug + Send + Sync {
    /// The board of some feed stop IDs, as `GET /transit/departures` answers it.
    fn board(&self, stop_ids: Vec<String>) -> BoardFuture<'_>;
}
