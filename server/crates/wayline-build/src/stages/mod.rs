//! The build's stages, in the order they run.

mod addresses;
mod admin_areas;
pub mod area_outlines;
mod area_set;
pub mod basemap;
mod coverage;
pub mod indoor;
pub mod main_roads;
pub mod map_assets;
pub mod map_details;
pub mod micro_details;
pub mod packs;
mod place_overviews;
mod place_reviews;
mod place_store;
mod places;
pub mod rail_lines;
pub mod road_alerts;
pub mod routing;
mod search_index;
pub mod side_streets;
pub mod street_markings;
mod streets;
pub mod transit;

pub use addresses::{ADDRESSES_FILE, Addresses};
pub use admin_areas::{AREAS_FILE, AdminAreas};
pub use area_outlines::{AREA_OUTLINES_FILE, AreaOutlines};
pub use basemap::{BASEMAP_FOLDER, Basemap, BasemapPlan};
pub use coverage::{COVERAGE_FILE, Coverage};
pub use indoor::{INDOOR_FILE, Indoor};
pub use main_roads::{MAIN_ROADS_FILE, MainRoads};
pub use map_assets::{FONTS_FOLDER, MapAssets, SPRITES_FOLDER};
pub use map_details::{MAP_DETAILS_FOLDER, MapDetails};
pub use micro_details::{MICRO_DETAILS_FOLDER, MicroDetails};
pub use packs::{PackPlan, Packs, PacksPlan};
pub use place_overviews::{PLACE_OVERVIEWS_FILE, PlaceOverviews};
pub use place_reviews::{PLACE_REVIEWS_FILE, PlaceReviews};
pub use place_store::{PLACE_STORE_FILE, PLACE_STORE_SCHEMA_VERSION, PlaceStore};
pub use places::{PLACES_FILE, Places};
pub use rail_lines::{OLD_RAIL_LINES_FILE, RAIL_LINES_FILE, RailLines};
pub use road_alerts::{ROAD_ALERTS_FOLDER, RoadAlerts};
pub use routing::{ROUTING_CONFIG_FILE, ROUTING_TILES_FILE, Routing, RoutingPlan};
pub use search_index::{SEARCH_INDEX_FOLDER, SearchIndex};
pub use side_streets::{SIDE_STREETS_FILE, SideStreets};
pub use street_markings::{STREET_MARKINGS_FOLDER, StreetMarkings};
pub use streets::{STREETS_FILE, Street, Streets};
pub use transit::{TRANSIT_FOLDER, Transit, TransitPlan};

use crate::stage::Stage;

/// Every stage, in order.
pub fn all() -> Vec<&'static dyn Stage> {
    vec![
        &Places,
        &AdminAreas,
        &Addresses,
        &Streets,
        &SearchIndex,
        &PlaceStore,
        &MainRoads::FROM_EXTRACT,
        &StreetMarkings,
        &MapDetails,
        &MicroDetails,
        &RoadAlerts,
        &Indoor,
        &RailLines,
        &AreaOutlines,
    ]
}
