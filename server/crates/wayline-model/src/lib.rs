//! Request, response and error types of the Wayline API.
//!
//! This crate is layer 0: it depends on nothing else in the workspace, so every other crate
//! and every generated client can share these types. See `README.md` beside this file.

mod accounts;
mod context;
mod live;
mod meta;
mod packs;
mod places;
mod problem;
mod routing;
mod search;
mod server;
mod transit;

pub use accounts::{
    Account, AccountDevice, AccountDevices, AccountOsm, AccountPicture, AccountState,
    AddReviewKeyRequest, ChangePasswordRequest, DeleteAccountRequest, OsmSignInRequest,
    OsmSignInResponse, PictureSource, RegisterAccountRequest, ReviewJwk, ReviewKey, ReviewKeys,
    ReviewerPicture, ReviewerPictures, ReviewerPicturesRequest, SetCredentialsRequest,
    SetPictureRequest, SignInRequest, SyncChange, SyncChangeInput, SyncChanges, SyncChangesRequest,
    SyncKey, SyncKeyHolder, SyncKeyReturn, SyncPasskey, SyncPrivacy,
};
pub use context::{AirQuality, AirReading, Provider, Weather, WikimediaToken};
pub use live::{
    ActivePeriod, AlertScope, AlertsResponse, LiveFeed, LiveMessage, LiveRequest, LiveVehicle,
    ServiceAlert, VehiclesInView, VehiclesResponse,
};
pub use meta::{Limits, Meta, NotReady, ReadyReport};
pub use packs::{
    CoverageArea, CoverageAreas, FeatureCollectionType, FeatureType, PackManifest, PackPart,
    PackPartKind, PackSummary, Packs,
};
pub use places::{
    AreaDetails, AreaName, Contact, OpenState, OpenStatus, PlaceDetails, PlacePhoto, PlacePhotos,
    PlaceReview, PlaceReviews, PlaceSummary, PlacesInArea, RatingSummary, StarCount,
};
pub use problem::{PROBLEM_TYPE_BASE, Problem, ProblemKind};
pub use routing::{
    DistanceUnits, IsochroneRequest, Isochrones, NavigationRoutes, Route, RouteAvoid, RouteLeg,
    RoutePreference, RouteRequest, RouteStep, Routes, StreetMode,
};
pub use search::{
    Courier, FoundIn, Nearby, ResultType, Reverse, ReviewSnippet, SearchArea, SearchCategories,
    SearchCategory, SearchResult, SearchResults,
};
pub use server::{
    Access, Coverage, CoverageType, FloorRange, Privacy, ServerDocument, ServerKind, Source,
    is_server_id,
};
pub use transit::{
    Departure, DeparturePlatform, DeparturesResponse, TransitLine, TransitLineColors,
    TransitLineGroup, TransitMode, TransitSource, TransitStopMatch, TransitStopResponse,
    TransitStopSearchResponse, TransitTiming, TransitTripResponse, Trip, TripLeg, TripPreference,
    TripRequest, TripStep, TripStop, TripsResponse,
};
