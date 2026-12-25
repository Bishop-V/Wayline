//! The parts of GTFS-Realtime this module reads, written out from the specification's
//! `gtfs-realtime.proto` so that building needs no `protoc`. Fields that aren't here are skipped
//! when a feed is decoded.

use prost::Message;

/// A whole feed.
#[derive(Clone, PartialEq, Message)]
pub struct FeedMessage {
    /// When and how the feed was made.
    #[prost(message, optional, tag = "1")]
    pub header: Option<FeedHeader>,
    /// What it reports.
    #[prost(message, repeated, tag = "2")]
    pub entity: Vec<FeedEntity>,
}

/// The feed's header.
#[derive(Clone, PartialEq, Message)]
pub struct FeedHeader {
    /// The version of the specification it follows.
    #[prost(string, tag = "1")]
    pub gtfs_realtime_version: String,
    /// When the feed was made, in Unix seconds.
    #[prost(uint64, optional, tag = "3")]
    pub timestamp: Option<u64>,
}

/// One report: a vehicle or an alert.
#[derive(Clone, PartialEq, Message)]
pub struct FeedEntity {
    /// Unique in the feed.
    #[prost(string, tag = "1")]
    pub id: String,
    /// The report is withdrawn.
    #[prost(bool, optional, tag = "2")]
    pub is_deleted: Option<bool>,
    /// Where a vehicle is.
    #[prost(message, optional, tag = "4")]
    pub vehicle: Option<VehiclePosition>,
    /// A notice for riders.
    #[prost(message, optional, tag = "5")]
    pub alert: Option<Alert>,
}

/// Where a vehicle is and what it is doing.
#[derive(Clone, PartialEq, Message)]
pub struct VehiclePosition {
    /// The trip it is on.
    #[prost(message, optional, tag = "1")]
    pub trip: Option<TripDescriptor>,
    /// Where it is.
    #[prost(message, optional, tag = "2")]
    pub position: Option<Position>,
    /// When the position was measured, in Unix seconds.
    #[prost(uint64, optional, tag = "5")]
    pub timestamp: Option<u64>,
}

/// A position in WGS 84.
#[derive(Clone, PartialEq, Message)]
pub struct Position {
    /// Degrees north.
    #[prost(float, tag = "1")]
    pub latitude: f32,
    /// Degrees east.
    #[prost(float, tag = "2")]
    pub longitude: f32,
    /// Degrees clockwise from north.
    #[prost(float, optional, tag = "3")]
    pub bearing: Option<f32>,
}

/// Which trip, route or direction.
#[derive(Clone, PartialEq, Message)]
pub struct TripDescriptor {
    /// `trip_id` in the timetable.
    #[prost(string, optional, tag = "1")]
    pub trip_id: Option<String>,
    /// When the trip was scheduled to start, `HH:MM:SS`, past 24 after midnight.
    #[prost(string, optional, tag = "2")]
    pub start_time: Option<String>,
    /// The service day it belongs to, `YYYYMMDD`.
    #[prost(string, optional, tag = "3")]
    pub start_date: Option<String>,
    /// `route_id` in the timetable.
    #[prost(string, optional, tag = "5")]
    pub route_id: Option<String>,
    /// `direction_id` in the timetable.
    #[prost(uint32, optional, tag = "6")]
    pub direction_id: Option<u32>,
}

/// A notice for riders.
#[derive(Clone, PartialEq, Message)]
pub struct Alert {
    /// When it is in force.
    #[prost(message, repeated, tag = "1")]
    pub active_period: Vec<TimeRange>,
    /// What it is about.
    #[prost(message, repeated, tag = "5")]
    pub informed_entity: Vec<EntitySelector>,
    /// The headline.
    #[prost(message, optional, tag = "10")]
    pub header_text: Option<TranslatedString>,
    /// The whole text.
    #[prost(message, optional, tag = "11")]
    pub description_text: Option<TranslatedString>,
}

/// A stretch of time in Unix seconds. A missing end is open.
#[derive(Clone, PartialEq, Message)]
pub struct TimeRange {
    /// The first second.
    #[prost(uint64, optional, tag = "1")]
    pub start: Option<u64>,
    /// The second it is over.
    #[prost(uint64, optional, tag = "2")]
    pub end: Option<u64>,
}

/// What an alert is about. Every field that is set must match.
#[derive(Clone, PartialEq, Message)]
pub struct EntitySelector {
    /// `route_id` in the timetable.
    #[prost(string, optional, tag = "2")]
    pub route_id: Option<String>,
    /// `route_type` in the timetable.
    #[prost(int32, optional, tag = "3")]
    pub route_type: Option<i32>,
    /// A trip.
    #[prost(message, optional, tag = "4")]
    pub trip: Option<TripDescriptor>,
    /// `stop_id` in the timetable.
    #[prost(string, optional, tag = "5")]
    pub stop_id: Option<String>,
    /// `direction_id` in the timetable.
    #[prost(uint32, optional, tag = "6")]
    pub direction_id: Option<u32>,
}

/// The same text in one or more languages.
#[derive(Clone, PartialEq, Message)]
pub struct TranslatedString {
    /// One per language.
    #[prost(message, repeated, tag = "1")]
    pub translation: Vec<Translation>,
}

/// A text in one language.
#[derive(Clone, PartialEq, Message)]
pub struct Translation {
    /// The text.
    #[prost(string, tag = "1")]
    pub text: String,
    /// A BCP 47 language code.
    #[prost(string, optional, tag = "2")]
    pub language: Option<String>,
}
