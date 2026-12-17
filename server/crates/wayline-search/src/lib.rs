//! Wayline's place search. For now this is the search index: the data build writes it with
//! [`IndexWriter`] and the server reads it with [`SearchIndex`]. The `/search` endpoints and
//! the Photon fallback for places outside the index come next, as the `search` module.
//!
//! Layer 2. See `README.md` beside this file and `docs/backend/data.md`.

mod index;

pub use index::{
    Entry, Hit, INDEX_SCHEMA_VERSION, IndexWriter, Query, Record, SearchIndex, normalise,
};
