use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::{Coverage, Provider, Source};

/// An area a place or another area is in, named so a client can show it without asking again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AreaName {
    /// The area's id, such as `osm:relation:62422`, for `GET /areas/{id}`.
    pub id: String,
    /// Its name.
    pub name: String,
    /// Its OpenStreetMap `admin_level`: 2 for a country, higher numbers for smaller areas.
    pub level: i64,
}

/// How to reach a place, as its map data gives it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Contact {
    /// Its web site.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub website: Option<String>,
    /// Its phone numbers, as written in the map data.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub phones: Vec<String>,
    /// Its email address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
}

/// Whether a place is open.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum OpenStatus {
    /// Open.
    Open,
    /// Closed.
    Closed,
    /// The hours say it may be open, such as "by appointment" or "call ahead".
    Unknown,
}

/// Whether a place is open at one moment, and until when.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct OpenState {
    /// Open, closed or unknown.
    pub status: OpenStatus,
    /// When that changes, as a time with the place's own offset such as
    /// `2026-12-17T09:00:00+00:00`. Missing when it doesn't change in the next week.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changes_at: Option<String>,
    /// The note the hours give for this time, such as `by appointment`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
}

/// The answer to `GET /api/wayline/v1/places/{id}`: one place from this server's data.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct PlaceDetails {
    /// The server that answered.
    pub source: Source,
    /// The place's id, such as `osm:node:123`.
    pub id: String,
    /// The name to show: the English name where there is one, otherwise the local name.
    pub name: String,
    /// Every other name it goes by, such as a short name or its name in the local language.
    pub other_names: Vec<String>,
    /// What it is, as an OpenStreetMap value such as `cafe`, `park` or `university`.
    pub kind: String,
    /// Latitude of its label point, in degrees.
    pub lat: f64,
    /// Longitude of its label point, in degrees.
    pub lon: f64,
    /// Its address on one line, when the map data has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    /// The areas it is in, smallest first: a neighbourhood or city, then its region and
    /// country.
    pub areas: Vec<AreaName>,
    /// How to reach it.
    pub contact: Contact,
    /// Its opening hours in the OpenStreetMap `opening_hours` format, read in the place's own
    /// time zone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opening_hours: Option<String>,
    /// The place's IANA time zone, such as `Europe/Lisbon`, which its opening hours are read in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
    /// Whether it is open at the time asked about (now, unless the request gives `at`), worked
    /// out from `opening_hours` in the place's own time zone. Missing when it has no hours, or
    /// hours this server can't read. Public holidays aren't counted yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open: Option<OpenState>,
    /// Whether a wheelchair user can get in: `yes`, `limited` or `no`, as the map data says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wheelchair: Option<String>,
    /// The food it serves, such as `pizza` or `vietnamese`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cuisine: Vec<String>,
    /// The religion, for a place of worship.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub religion: Option<String>,
    /// The newest date someone confirmed the place in person, such as `2026-05-02`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_date: Option<String>,
    /// The day the place was last edited in the map data.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_edited: Option<String>,
    /// Its Wikidata item, such as `Q64`, for photos and a summary.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wikidata: Option<String>,
    /// Every OpenStreetMap tag, for details this answer doesn't name yet.
    pub tags: BTreeMap<String, String>,
    /// Whose data this is, to credit beside it.
    pub attribution: Vec<Provider>,
}

/// The answer to `GET /api/wayline/v1/areas/{id}`: a country, region, city or neighbourhood.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct AreaDetails {
    /// The server that answered.
    pub source: Source,
    /// The area's id, such as `osm:relation:62422`.
    pub id: String,
    /// Its name.
    pub name: String,
    /// Every other name it goes by.
    pub other_names: Vec<String>,
    /// Its OpenStreetMap `admin_level`: 2 for a country, higher numbers for smaller areas.
    pub level: i64,
    /// Latitude of its label point, in degrees.
    pub lat: f64,
    /// Longitude of its label point, in degrees.
    pub lon: f64,
    /// Its Wikidata item, such as `Q64`, for photos and quick facts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wikidata: Option<String>,
    /// The larger areas it is in, smallest first.
    pub parents: Vec<AreaName>,
    /// Its outline, left out when the request asks for `outline=false`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<Coverage>,
    /// Whose data this is, to credit beside it.
    pub attribution: Vec<Provider>,
}

/// A photo of a place, hosted by Wikimedia Commons. Show `author` and `license` beside it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PlacePhoto {
    /// The image, about 960 pixels wide, on Wikimedia's own image host. Load it without a
    /// referrer.
    pub url: String,
    /// The photo's page on Wikimedia Commons, which has the full image and its details.
    pub page: String,
    /// Who to credit, as plain text. Missing only for public-domain photos that name no one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    /// The licence's short name, such as `CC BY-SA 4.0`, `CC0` or `Public domain`.
    pub license: String,
    /// The licence's page on creativecommons.org, when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_url: Option<String>,
    /// When it was taken, as `YYYY`, `YYYY-MM` or `YYYY-MM-DD`, when Commons knows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub taken: Option<String>,
}

/// The answer to `GET /api/wayline/v1/places/{id}/photos`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PlacePhotos {
    /// The server that answered.
    pub source: Source,
    /// The place's id.
    pub id: String,
    /// Its photos, its main image first. Empty when none were found, or when the place has no
    /// Wikidata item or Commons link to find them by.
    pub photos: Vec<PlacePhoto>,
    /// Where the list came from.
    pub attribution: Vec<Provider>,
}

/// One review of a place, from Mangrove's open reviews.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PlaceReview {
    /// The review's signature, which identifies it on Mangrove.
    pub signature: String,
    /// The rating from 0 to 100, when it has one. Stars are `rating / 20`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rating: Option<u8>,
    /// What the reviewer wrote.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opinion: Option<String>,
    /// The name the reviewer gave.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
    /// When it was written, as an RFC 3339 time in UTC.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issued: Option<String>,
    /// Its licence, as an SPDX id such as `CC-BY-4.0`.
    pub license: String,
    /// The review on Mangrove's site.
    pub url: String,
    /// The reviewer's public key, which names the reviewer on Mangrove (a review's `kid`): PEM
    /// on one line. Every review a reviewer signs carries the same one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kid: Option<String>,
}

/// How many reviews gave one number of stars.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct StarCount {
    /// From 1 to 5.
    pub stars: u8,
    /// Reviews that gave it.
    pub count: u32,
    /// Their share of the rated reviews, from 0 to 1.
    pub share: f64,
}

/// The ratings of a place, summed up.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct RatingSummary {
    /// The average in stars, from 0 to 5 to one decimal place. Missing with no ratings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub average: Option<f64>,
    /// Reviews with a rating.
    pub count: u32,
    /// The count for each number of stars, 5 first.
    pub stars: Vec<StarCount>,
}

/// The answer to `GET /api/wayline/v1/places/{id}/reviews`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct PlaceReviews {
    /// The server that answered.
    pub source: Source,
    /// The place's id.
    pub id: String,
    /// Its ratings, summed up.
    pub summary: RatingSummary,
    /// Its reviews, newest first.
    pub reviews: Vec<PlaceReview>,
    /// Where to write a review of it on Mangrove's site.
    pub write_url: String,
    /// Where the reviews came from.
    pub attribution: Vec<Provider>,
}

/// A place in a list of places, with what a map or a list needs to show and filter it. The
/// full page is at `GET /api/wayline/v1/places/{id}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct PlaceSummary {
    /// The place's id, such as `osm:node:123`.
    pub id: String,
    /// The name to show.
    pub name: String,
    /// What it is, as an OpenStreetMap value such as `cafe`.
    pub kind: String,
    /// Where to show it.
    pub lat: f64,
    /// Where to show it.
    pub lon: f64,
    /// Its opening hours as the map data writes them, such as `Mo-Fr 08:00-19:00`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opening_hours: Option<String>,
    /// The food or drink it serves, such as `coffee_shop`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cuisine: Vec<String>,
    /// Its Wikidata item, such as `Q1000`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wikidata: Option<String>,
}

/// The answer to `GET /api/wayline/v1/places`: the places in an area, nearest its middle first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct PlacesInArea {
    /// The server that answered.
    pub source: Source,
    /// The places, nearest the middle of the area first.
    pub places: Vec<PlaceSummary>,
    /// Whether the area holds more places than the list, farther from its middle.
    pub more: bool,
    /// Whether the area was too wide to read all of from the map, so that its outer parts may
    /// hold places the list doesn't. Missing when the whole area was read.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub partial: bool,
    /// Who made the data.
    pub attribution: Vec<Provider>,
}
