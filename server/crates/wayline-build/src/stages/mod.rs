//! The build's stages, in the order they run.

mod addresses;
mod admin_areas;
mod place_store;
mod places;

pub use addresses::{ADDRESSES_FILE, Addresses};
pub use admin_areas::{AREAS_FILE, AdminAreas};
pub use place_store::{PLACE_STORE_FILE, PLACE_STORE_SCHEMA_VERSION, PlaceStore};
pub use places::{PLACES_FILE, Places};

use crate::stage::Stage;

/// Every stage, in order.
pub fn all() -> Vec<&'static dyn Stage> {
    vec![&Places, &AdminAreas, &Addresses, &PlaceStore]
}
