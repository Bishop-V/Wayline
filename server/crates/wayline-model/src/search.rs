use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::{Provider, Source};

/// What a search result stands for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum ResultType {
    /// A place: a shop, a park, a station.
    Place,
    /// An administrative area or settlement: a country, a state, a city, a neighbourhood.
    Area,
    /// An address.
    Address,
}

/// Where a search result was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "lowercase")]
pub enum FoundIn {
    /// This server's own search index, built from its map data.
    Index,
    /// The worldwide geocoder this server asks for places outside its own data. These results
    /// can't be opened as places on this server.
    Worldwide,
}

/// A courier or post whose parcels or letters a place handles.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Courier {
    /// Its name, such as `FedEx`.
    pub name: String,
    /// True when parcels can be sent with it from there. Missing otherwise.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub drop_off: bool,
    /// True when its parcels can be collected there. Missing otherwise.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pickup: bool,
}

/// A short quote from a review of a place that matched words of the search query.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ReviewSnippet {
    /// Excerpt from a matching review, trimmed at word boundaries with `…` when shortened.
    pub text: String,
    /// Number of indexed reviews for this place that mention the matched term(s).
    pub mentions: u32,
}

/// One search result.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct SearchResult {
    /// The result's id, such as `osm:node:123`.
    pub id: String,
    /// What it stands for.
    #[serde(rename = "type")]
    pub result_type: ResultType,
    /// The name to show.
    pub name: String,
    /// The kind of place, as an OpenStreetMap value such as `cafe` or `park`. Missing for
    /// addresses, and for areas from this server's index.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// Latitude in degrees.
    pub lat: f64,
    /// Longitude in degrees.
    pub lon: f64,
    /// The areas it's in, smallest first, for a second line such as `Berlin, Germany`.
    pub areas: Vec<String>,
    /// The couriers and posts it handles parcels or letters for, which its name may not say.
    /// Missing when there are none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub couriers: Vec<Courier>,
    /// A short quote from a review of this place that matched words of the search query.
    /// Missing when the place matched by its own name, kind or area alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review_snippet: Option<ReviewSnippet>,
    /// Where it was found.
    pub found_in: FoundIn,
    /// True for a house number OpenStreetMap doesn't have, worked out from the houses beside
    /// it: the house should be about here. Missing otherwise.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub estimated: bool,
}

/// The answer to `GET /api/wayline/v1/search` and `GET /api/wayline/v1/search/suggest`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct SearchResults {
    /// The server that answered.
    pub source: Source,
    /// The results, best first.
    pub results: Vec<SearchResult>,
    /// Whose data the results come from, to credit beside them.
    pub attribution: Vec<Provider>,
    /// Set when the query was read as what to look for and an area to look in: the results are
    /// from inside it, and none means nothing there is called that.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub area: Option<SearchArea>,
}

/// An area a search named, such as the city in "coffee oslo".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct SearchArea {
    /// The area's name.
    pub name: String,
    /// The rest of the query: what was looked for there.
    pub what: String,
    /// Latitude of its centre.
    pub lat: f64,
    /// Longitude of its centre.
    pub lon: f64,
    /// The box searched, as west, south, east and north.
    pub bbox: [f64; 4],
}

/// The answer to `GET /api/wayline/v1/reverse`: what is at a point.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Reverse {
    /// The server that answered.
    pub source: Source,
    /// The nearest address, if one is close enough.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<Nearby>,
    /// The nearest place, if one is close enough.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<Nearby>,
    /// The areas the nearest address or place is in, smallest first. Empty when nothing is
    /// close enough or the point is outside this server's data.
    pub areas: Vec<String>,
    /// False when this server has no search data to answer from, so an empty answer says
    /// nothing about the point.
    pub covered: bool,
    /// Whose data the answer comes from, to credit beside it.
    pub attribution: Vec<Provider>,
}

/// A result near a point, with how far it is.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, ToSchema)]
pub struct Nearby {
    /// The result.
    #[serde(flatten)]
    pub result: SearchResult,
    /// How far it is from the point, in metres.
    pub distance_m: f64,
}

/// One category the apps show as a chip under the search box.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SearchCategory {
    /// The id to pass to `/search` as `category`: `food`, `coffee`.
    pub id: String,
    /// The chip's words, in English.
    pub title: String,
    /// The chip's icon, by its name in the Lucide icon set: `utensils`, `coffee`.
    pub icon: String,
    /// The kinds of place it covers, as OpenStreetMap values: `restaurant`, `fast_food`.
    pub kinds: Vec<String>,
}

/// The answer to `GET /api/wayline/v1/search/categories`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SearchCategories {
    /// The server that answered.
    pub source: Source,
    /// The categories, in the order to show them.
    pub categories: Vec<SearchCategory>,
}
