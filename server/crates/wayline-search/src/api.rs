//! The v1 endpoints: `GET /search`, `GET /search/suggest` and `GET /reverse`.
//!
//! Searches read this server's own index first. `/search` asks the worldwide geocoder when the
//! index finds nothing, so places outside this server's data are still found, and for a town or
//! station called what was typed when nothing in the index is.
//! `/search/suggest` runs on every key press, so it reads the index alone: sending each key
//! press to a shared geocoder that allows one request a second would turn most of them away.
//! `/reverse` reads the index alone too, so a visitor's exact position never leaves the server.

use std::{collections::HashMap, sync::Arc, time::Duration};

use axum::{
    Json,
    body::Bytes,
    extract::{Query as QueryString, State},
    http::{HeaderValue, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use wayline_kit::ApiProblem;
use wayline_model::{
    FoundIn, Nearby, Problem, ProblemKind, Provider, ResultType, Reverse, SearchArea,
    SearchCategories, SearchCategory, SearchResult, SearchResults,
};

use crate::{
    ESTIMATED_ID, Hit, Query, Record, Search, SearchIndex, area, categories, is_street, map,
    normalise, photon,
};

/// The longest query accepted, in characters, as for the old geocoder path.
const LONGEST_QUERY: usize = 200;
/// Results a search returns when it doesn't ask, and the most it may ask for.
const SEARCH_LIMIT: (usize, usize) = (10, 20);
/// The same for suggestions, which a client shows under the search box as someone types.
const SUGGEST_LIMIT: (usize, usize) = (5, 10);
/// How close an address or a place must be to a point to count as being there, in metres.
const ADDRESS_WITHIN_M: f64 = 60.0;
const PLACE_WITHIN_M: f64 = 40.0;
/// How long answers from the index may be kept by browsers and caches, in seconds. The index
/// changes only with a new data release.
const INDEX_MAX_AGE: u32 = 300;
/// The category list changes only with a new server version.
const CATEGORIES_MAX_AGE: u32 = 86_400;
/// The same for answers from the worldwide geocoder, which the server keeps for hours itself.
const WORLDWIDE_MAX_AGE: u32 = 3_600;
/// How long an answer that found nothing anywhere may be kept, in seconds.
const NOTHING_FOUND_MAX_AGE: u32 = 60;

pub(crate) fn openstreetmap() -> Provider {
    Provider {
        name: "OpenStreetMap contributors".to_owned(),
        url: "https://www.openstreetmap.org/copyright".to_owned(),
        licence: "ODbL-1.0".to_owned(),
    }
}

fn photon_provider() -> Provider {
    Provider {
        name: "Photon by komoot".to_owned(),
        url: "https://photon.komoot.io".to_owned(),
        licence: "ODbL-1.0".to_owned(),
    }
}

fn mangrove_provider() -> Provider {
    Provider {
        name: "Mangrove".to_owned(),
        url: "https://mangrove.reviews".to_owned(),
        licence: "CC-BY-4.0".to_owned(),
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct SearchQuery {
    q: Option<String>,
    category: Option<String>,
    lat: Option<String>,
    lon: Option<String>,
    limit: Option<String>,
}

/// A query's text with its spaces tidied, or an invalid-request problem.
fn text(q: Option<&str>) -> Result<String, ApiProblem> {
    let text = q
        .unwrap_or_default()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() || text.chars().count() > LONGEST_QUERY {
        return Err(invalid(format!(
            "`q` must be 1 to {LONGEST_QUERY} characters"
        )));
    }
    Ok(text)
}

/// The position to prefer results near: both `lat` and `lon`, or neither.
fn near(lat: Option<&str>, lon: Option<&str>) -> Result<Option<[f64; 2]>, ApiProblem> {
    match (blank_to_none(lat), blank_to_none(lon)) {
        (None, None) => Ok(None),
        (lat, lon) => Ok(Some([
            coordinate("lon", lon, 180.0)?,
            coordinate("lat", lat, 90.0)?,
        ])),
    }
}

fn blank_to_none(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|text| !text.is_empty())
}

fn coordinate(name: &str, value: Option<&str>, max: f64) -> Result<f64, ApiProblem> {
    value
        .and_then(|text| text.parse::<f64>().ok())
        .filter(|number| number.is_finite() && number.abs() <= max)
        .ok_or_else(|| invalid(format!("`{name}` must be a number from -{max} to {max}")))
}

fn limit(value: Option<&str>, (default, most): (usize, usize)) -> Result<usize, ApiProblem> {
    match blank_to_none(value) {
        None => Ok(default),
        Some(text) => text
            .parse::<usize>()
            .ok()
            .filter(|limit| (1..=most).contains(limit))
            .ok_or_else(|| invalid(format!("`limit` must be a whole number from 1 to {most}"))),
    }
}

fn invalid(detail: String) -> ApiProblem {
    ApiProblem(Problem::of(ProblemKind::InvalidRequest).with_detail(detail))
}

fn from_index(hit: Hit) -> SearchResult {
    let result_type = match hit.record {
        Record::Place => ResultType::Place,
        Record::Area => ResultType::Area,
        Record::Address => ResultType::Address,
    };
    SearchResult {
        estimated: hit.id.starts_with(ESTIMATED_ID),
        id: hit.id,
        result_type,
        name: hit.name,
        // The index's kind for areas is only a word to search by, not an OpenStreetMap value.
        kind: if result_type == ResultType::Place {
            hit.kind
        } else {
            None
        },
        lat: hit.point[1],
        lon: hit.point[0],
        areas: hit.areas,
        couriers: hit.couriers,
        review_snippet: hit.review_snippet,
        found_in: FoundIn::Index,
    }
}

/// Runs an index lookup away from the async threads, since tantivy reads from disk.
async fn on_index<T: Send + 'static>(
    index: &Arc<SearchIndex>,
    lookup: impl FnOnce(&SearchIndex) -> anyhow::Result<T> + Send + 'static,
) -> Result<T, ApiProblem> {
    let index = Arc::clone(index);
    tokio::task::spawn_blocking(move || lookup(&index))
        .await
        .map_err(|_| ApiProblem::from(ProblemKind::Internal))?
        .map_err(|error| {
            tracing::error!(%error, "the search index failed");
            ApiProblem::from(ProblemKind::Internal)
        })
}

fn cached(max_age: u32, body: impl IntoResponse) -> Response {
    (
        [(
            header::CACHE_CONTROL,
            HeaderValue::from_str(&format!("public, max-age={max_age}"))
                .unwrap_or(HeaderValue::from_static("no-store")),
        )],
        body,
    )
        .into_response()
}

/// Search by name or kind of place
///
/// Places, areas and addresses whose names match every word of `q`, best first. With `lat`
/// and `lon`, nearer results rank higher. When `q` names a kind of place ("coffee", "gas
/// stations near me") or `category` is given, the results are places of that kind, nearest
/// and most important first, and `q` with a `category` narrows them by name. Results come
/// from this server's own data; when a search by name finds nothing there, the server asks a
/// worldwide geocoder, and those results say `worldwide` in `found_in`. When its data only has places that share a word
/// with `q`, a town, region, country or station called that is added from the geocoder. A query that nothing is
/// called, but that names an area ("fedex leeds", "ramen in Kyoto"), is searched for inside
/// that area, and `area` says so. Neither the query nor
/// the position is written to the logs.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/search",
    tag = "search",
    params(
        ("q" = Option<String>, Query, description = "What to look for, 1 to 200 characters. Needed unless `category` is given"),
        ("category" = Option<String>, Query, description = "A category id from `/search/categories`: only places of its kinds"),
        ("lat" = Option<f64>, Query, description = "Latitude to prefer results near, with `lon`"),
        ("lon" = Option<f64>, Query, description = "Longitude to prefer results near, with `lat`"),
        ("limit" = Option<u32>, Query, description = "Most results, 1 to 20; 10 when missing"),
    ),
    responses(
        (status = 200, description = "The results, best first", body = SearchResults),
        (status = 400, description = "A missing query, an unknown category or an invalid parameter", body = wayline_model::Problem, content_type = "application/problem+json"),
        (status = 503, description = "This server had nothing and the worldwide geocoder couldn't be asked", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn search(
    State(search): State<Arc<Search>>,
    QueryString(query): QueryString<SearchQuery>,
) -> Result<Response, ApiProblem> {
    let near = near(query.lat.as_deref(), query.lon.as_deref())?;
    let limit = limit(query.limit.as_deref(), SEARCH_LIMIT)?;
    let (text, kinds) = match blank_to_none(query.category.as_deref()) {
        Some(id) => {
            let category = categories::category(id).ok_or_else(|| {
                invalid("`category` must be an id from /search/categories".to_owned())
            })?;
            let text = match blank_to_none(query.q.as_deref()) {
                Some(q) => self::text(Some(q))?,
                None => String::new(),
            };
            let kinds = category.kinds.iter().map(|&kind| kind.to_owned()).collect();
            (text, kinds)
        }
        None => {
            let text = self::text(query.q.as_deref())?;
            match categories::kinds_meant(&text) {
                Some(kinds) => (String::new(), kinds),
                None => (text, Vec::new()),
            }
        }
    };
    let by_kind = !kinds.is_empty();
    let mapped = match near {
        Some(near) => {
            map::search(
                &search,
                &text,
                &kinds,
                near,
                limit,
                map::SEARCH_TILES,
                false,
            )
            .await
        }
        None => Vec::new(),
    };
    let mut results = Vec::new();
    let index = search.index().await;
    if let Some(index) = &index {
        let index_query = Query {
            text: text.clone(),
            near,
            limit,
            prefix: false,
            kinds,
        };
        results = on_index(index, move |index| index.search(&index_query))
            .await?
            .into_iter()
            .map(from_index)
            .collect();
    }
    let mut attribution = vec![openstreetmap()];
    let mut max_age = INDEX_MAX_AGE;
    let in_index = !results.is_empty();
    if let Some(near) = near {
        results = map::beside(results, mapped.clone(), near, limit);
    }
    let mut area = None;
    // A place from here may only share a word with what was typed, such as a shop with a
    // country's name in its own, so then the geocoder is asked for what is called that.
    let wanted = normalise(&text);
    // A station is often mapped without the word, and then the geocoder, asked with it, only
    // lists what is named after the station, as this server's own map does.
    let station = without_station(&text)
        .filter(|_| !results.is_empty())
        .filter(|_| {
            !results
                .iter()
                .any(|result| result.kind.as_deref() == Some("station"))
        });
    if (in_index || station.is_some())
        && !by_kind
        // A number makes it likely an address, which stays here.
        && !text.chars().any(|c| c.is_numeric())
        && !results
            .iter()
            .any(|result| normalise(&result.name) == wanted)
        && let Some(photon) = &search.photon
    {
        let beyond = Beyond {
            search: &search,
            photon,
            index: index.as_ref(),
            near,
            limit,
        };
        match namesakes(&beyond, &text, station).await? {
            Some(mut found) => {
                found.retain(|other| results.iter().all(|result| result.id != other.id));
                // What is here keeps at least one place in the answer.
                found.truncate(MOST_NAMESAKES.min(limit.saturating_sub(1)));
                if !found.is_empty() {
                    found.append(&mut results);
                    found.truncate(limit);
                    results = found;
                    attribution.push(photon_provider());
                }
            }
            None => max_age = NOTHING_FOUND_MAX_AGE,
        }
    }
    // The worldwide geocoder only finds names, so a search by kind stays with the index.
    if !in_index
        && station.is_none()
        && !by_kind
        && let Some(photon) = &search.photon
    {
        let beyond = Beyond {
            search: &search,
            photon,
            index: index.as_ref(),
            near,
            limit,
        };
        // Something on the map called all of it is what was meant: the text isn't split then.
        let found = if mapped.is_empty() {
            beyond.search(&text).await?
        } else {
            beyond.whole(&text).await?
        };
        match found {
            Ok(found) => {
                results = if found.area.is_some() {
                    found.results
                } else {
                    map::with_worldwide(results, found.results, &text, limit)
                };
                area = found.area;
                attribution.push(photon_provider());
                max_age = if results.is_empty() {
                    NOTHING_FOUND_MAX_AGE
                } else {
                    WORLDWIDE_MAX_AGE
                };
            }
            // What the map has still answers.
            Err(_) if !results.is_empty() => max_age = NOTHING_FOUND_MAX_AGE,
            Err(response) => return Ok(response),
        }
    }
    if results.iter().any(|result| result.review_snippet.is_some()) {
        attribution.push(mangrove_provider());
    }
    let answer = SearchResults {
        source: search.source.clone(),
        results,
        attribution,
        area,
    };
    Ok(cached(max_age, Json(answer)))
}

/// How long a search that already has places from here waits for the geocoder.
const NAMESAKE_WAIT: Duration = Duration::from_secs(3);

/// The most places added to a search that already has some from here.
const MOST_NAMESAKES: usize = 3;

/// The name a search for a station is about: "Central" of "Central station".
fn without_station(text: &str) -> Option<&str> {
    let (name, last) = text.rsplit_once(' ')?;
    last.eq_ignore_ascii_case("station").then_some(name)
}

/// The geocoder's places that are what was typed, when nothing here is
/// ([`photon::namesakes`]). With `station`, the name of the station typed, it is asked for that
/// name among stations only. `None` when it couldn't be asked: it has other searches waiting, is
/// down or is slow, and what is here still answers.
async fn namesakes(
    beyond: &Beyond<'_>,
    text: &str,
    station: Option<&str>,
) -> Result<Option<Vec<SearchResult>>, ApiProblem> {
    if !beyond.photon.spare_turn() {
        return Ok(None);
    }
    let mut query = beyond.query(station.unwrap_or(text), beyond.near)?;
    if station.is_some() {
        query.push(("osm_tag", "railway:station".to_owned()));
    }
    let Ok(body) = tokio::time::timeout(NAMESAKE_WAIT, beyond.send(&query)).await else {
        return Ok(None);
    };
    Ok(body
        .ok()
        .map(|body| photon::namesakes(&body, text, normalise)))
}

/// What a search found once this server's index had nothing for its words.
struct Found {
    results: Vec<SearchResult>,
    area: Option<SearchArea>,
}

/// The search beyond the index: the worldwide geocoder, and the reading of a query as what and
/// where. It asks the geocoder at most twice, one more than a search by name alone.
struct Beyond<'a> {
    search: &'a Search,
    photon: &'a photon::Photon,
    index: Option<&'a Arc<SearchIndex>>,
    near: Option<[f64; 2]>,
    limit: usize,
}

impl Beyond<'_> {
    /// The inner error is the response to give when the geocoder can't be asked.
    async fn search(&self, text: &str) -> Result<Result<Found, Response>, ApiProblem> {
        // "X in Y" says which words are the area, so look that up rather than the whole text.
        if let Some(split) = area::separated(text) {
            let mut area = self.indexed_area(&split).await?;
            if area.is_none() {
                let body = match self.ask(&split.place, self.near).await? {
                    Ok(body) => body,
                    Err(response) => return Ok(Err(response)),
                };
                area = geocoded_area(&photon::areas(&body), &split);
            }
            if let Some(area) = area {
                return self.inside(area).await;
            }
            return Ok(match self.ask(text, self.near).await? {
                Ok(body) => Ok(Found {
                    results: photon::results(&body),
                    area: None,
                }),
                Err(response) => Err(response),
            });
        }
        let body = match self.ask(text, self.near).await? {
            Ok(body) => body,
            Err(response) => return Ok(Err(response)),
        };
        let whole = Found {
            results: photon::results(&body),
            area: None,
        };
        if area::named(&whole.results, text) {
            return Ok(Ok(whole));
        }
        let areas = photon::areas(&body);
        for split in area::unseparated(text) {
            let area = match geocoded_area(&areas, &split) {
                Some(area) => Some(area),
                None => self.indexed_area(&split).await?,
            };
            if let Some(area) = area {
                // If the second look can't be made, the first answer is better than none.
                return Ok(Ok(self.inside(area).await?.unwrap_or(whole)));
            }
        }
        Ok(Ok(whole))
    }

    /// The whole text as typed, asked of the geocoder.
    async fn whole(&self, text: &str) -> Result<Result<Found, Response>, ApiProblem> {
        Ok(self.ask(text, self.near).await?.map(|body| Found {
            results: photon::results(&body),
            area: None,
        }))
    }

    /// The area in this server's own data with the split's place as its name.
    async fn indexed_area(&self, split: &area::Split) -> Result<Option<SearchArea>, ApiProblem> {
        let Some(index) = self.index else {
            return Ok(None);
        };
        let query = Query {
            text: split.place.clone(),
            near: self.near,
            limit: SEARCH_LIMIT.1,
            prefix: false,
            kinds: Vec::new(),
        };
        let hits = on_index(index, move |index| index.search(&query)).await?;
        let wanted = normalise(&split.place);
        Ok(hits
            .into_iter()
            .find(|hit| hit.record == Record::Area && normalise(&hit.name) == wanted)
            .map(|hit| area::search_area(&split.what, &hit.name, hit.point, None)))
    }

    /// What is called `what` inside the area. A kind of place comes from the index, as a search
    /// by kind does; a name is asked of the geocoder. Either way the map's places there join
    /// them.
    async fn inside(&self, area: SearchArea) -> Result<Result<Found, Response>, ApiProblem> {
        let centre = [area.lon, area.lat];
        let kinds = categories::kinds_meant(&area.what);
        let words = if kinds.is_some() {
            ""
        } else {
            area.what.as_str()
        };
        let mapped = map::within(
            self.search,
            words,
            kinds.as_deref().unwrap_or_default(),
            area.bbox,
            centre,
            self.limit,
            map::SEARCH_TILES,
            false,
        )
        .await;
        let results = if let Some(kinds) = kinds {
            let mut results = Vec::new();
            if let Some(index) = self.index {
                let query = Query {
                    text: String::new(),
                    near: Some(centre),
                    limit: SEARCH_LIMIT.1,
                    prefix: false,
                    kinds,
                };
                results = on_index(index, move |index| index.search(&query))
                    .await?
                    .into_iter()
                    .map(from_index)
                    .filter(|result| area::within(&area, result.lon, result.lat))
                    .take(self.limit)
                    .collect();
            }
            map::beside(results, mapped, centre, self.limit)
        } else {
            let mut query = self.query(&area.what, Some(centre))?;
            let [west, south, east, north] = area.bbox;
            query.push(("bbox", format!("{west:.4},{south:.4},{east:.4},{north:.4}")));
            match self.send(&query).await {
                Ok(body) => {
                    let found = photon::results(&body)
                        .into_iter()
                        .filter(|result| area::answers(result, &area.what))
                        .collect();
                    map::with_worldwide(mapped, found, &area.what, self.limit)
                }
                Err(_) if !mapped.is_empty() => mapped,
                Err(response) => return Ok(Err(response)),
            }
        };
        Ok(Ok(Found {
            results,
            area: Some(area),
        }))
    }

    fn query(
        &self,
        text: &str,
        near: Option<[f64; 2]>,
    ) -> Result<Vec<(&'static str, String)>, ApiProblem> {
        let mut params = HashMap::from([
            ("q".to_owned(), text.to_owned()),
            ("limit".to_owned(), self.limit.min(10).to_string()),
        ]);
        if let Some([lon, lat]) = near {
            params.insert("lat".to_owned(), lat.to_string());
            params.insert("lon".to_owned(), lon.to_string());
        }
        photon::upstream_query(&params).ok_or(ApiProblem::from(ProblemKind::InvalidRequest))
    }

    async fn send(&self, query: &[(&'static str, String)]) -> Result<Bytes, Response> {
        self.photon.search(query).await.map_err(|_| {
            let mut problem = ApiProblem(
                Problem::of(ProblemKind::UpstreamUnavailable)
                    .with_detail("The worldwide geocoder is busy or unavailable."),
            )
            .into_response();
            problem
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("2"));
            problem
        })
    }

    async fn ask(
        &self,
        text: &str,
        near: Option<[f64; 2]>,
    ) -> Result<Result<Bytes, Response>, ApiProblem> {
        let query = self.query(text, near)?;
        Ok(self.send(&query).await)
    }
}

/// The first area in a geocoder answer with the split's place as its name.
fn geocoded_area(areas: &[photon::Area], split: &area::Split) -> Option<SearchArea> {
    let wanted = normalise(&split.place);
    areas
        .iter()
        .find(|found| normalise(&found.name) == wanted)
        .map(|found| area::search_area(&split.what, &found.name, found.point, found.extent))
}

/// Suggestions while typing
///
/// Like `/search`, but the last word may be cut short ("berl" finds Berlin), and only this
/// server's own data is read, so it stays fast enough to ask on every key press.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/search/suggest",
    tag = "search",
    params(
        ("q" = String, Query, description = "What has been typed so far, 1 to 200 characters"),
        ("lat" = Option<f64>, Query, description = "Latitude to prefer results near, with `lon`"),
        ("lon" = Option<f64>, Query, description = "Longitude to prefer results near, with `lat`"),
        ("limit" = Option<u32>, Query, description = "Most suggestions, 1 to 10; 5 when missing"),
    ),
    responses(
        (status = 200, description = "The suggestions, best first", body = SearchResults),
        (status = 400, description = "A missing query or an invalid parameter", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn suggest(
    State(search): State<Arc<Search>>,
    QueryString(query): QueryString<SearchQuery>,
) -> Result<Response, ApiProblem> {
    let text = text(query.q.as_deref())?;
    let near = near(query.lat.as_deref(), query.lon.as_deref())?;
    let limit = limit(query.limit.as_deref(), SUGGEST_LIMIT)?;
    let mut results = Vec::new();
    if let Some(index) = search.index().await {
        // A single letter at the end would match the start of nearly every word, so it only
        // counts as a whole word.
        let prefix = text
            .split_whitespace()
            .last()
            .is_some_and(|word| word.chars().count() >= 2);
        let index_query = Query {
            text: text.clone(),
            near,
            limit,
            prefix,
            kinds: Vec::new(),
        };
        results = on_index(&index, move |index| index.search(&index_query))
            .await?
            .into_iter()
            .map(from_index)
            .collect();
    }
    if let Some(near) = near {
        let found = map::search(&search, &text, &[], near, limit, map::SUGGEST_TILES, true).await;
        results = map::beside(results, found, near, limit);
    }
    let mut attribution = vec![openstreetmap()];
    if results.iter().any(|result| result.review_snippet.is_some()) {
        attribution.push(mangrove_provider());
    }
    let answer = SearchResults {
        source: search.source.clone(),
        results,
        attribution,
        area: None,
    };
    Ok(cached(INDEX_MAX_AGE, Json(answer)))
}

/// The category chips
///
/// The categories the apps show as chips under the search box, in order, so every app shows
/// the same ones. Pass a category's `id` to `/search` as `category`.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/search/categories",
    tag = "search",
    responses(
        (status = 200, description = "The categories, in the order to show them", body = SearchCategories),
    ),
)]
pub(crate) async fn search_categories(State(search): State<Arc<Search>>) -> Response {
    let answer = SearchCategories {
        source: search.source.clone(),
        categories: categories::CATEGORIES
            .iter()
            .map(|category| SearchCategory {
                id: category.id.to_owned(),
                title: category.title.to_owned(),
                icon: category.icon.to_owned(),
                kinds: category.kinds.iter().map(|&kind| kind.to_owned()).collect(),
            })
            .collect(),
    };
    cached(CATEGORIES_MAX_AGE, Json(answer))
}

#[derive(Debug, Deserialize)]
pub(crate) struct ReverseQuery {
    lat: Option<String>,
    lon: Option<String>,
}

/// The address to give for a point: one that OpenStreetMap has, unless a worked-out one is less
/// than half as far.
fn nearest_address(index: &SearchIndex, point: [f64; 2]) -> anyhow::Result<Option<(Hit, f64)>> {
    let apparent = |(hit, distance): &(Hit, f64)| {
        if hit.id.starts_with(ESTIMATED_ID) {
            distance * 2.0
        } else {
            *distance
        }
    };
    Ok(index
        .nearest(point, ADDRESS_WITHIN_M, &[Record::Address], 5)?
        .into_iter()
        .min_by(|a, b| apparent(a).total_cmp(&apparent(b))))
}

/// The nearest place that isn't a street, which is no more at its middle than anywhere on it.
fn nearest_place(index: &SearchIndex, point: [f64; 2]) -> anyhow::Result<Option<(Hit, f64)>> {
    let near = index.nearest(point, PLACE_WITHIN_M, &[Record::Place], 10)?;
    let street = |hit: &Hit| hit.kind.as_deref().is_some_and(is_street);
    Ok(near.into_iter().find(|(hit, _)| !street(hit)))
}

/// What is at a point
///
/// The nearest address within 60 metres, the nearest place within 40 metres, and the areas
/// they are in, from this server's own data. An address that OpenStreetMap has is preferred to
/// one worked out from its neighbours (`estimated`), unless it is more than twice as far. `covered` is false when this server has no
/// search data, so an empty answer says nothing about the point.
#[utoipa::path(
    get,
    path = "/api/wayline/v1/reverse",
    tag = "search",
    params(
        ("lat" = f64, Query, description = "Latitude in degrees, -90 to 90"),
        ("lon" = f64, Query, description = "Longitude in degrees, -180 to 180"),
    ),
    responses(
        (status = 200, description = "What is at the point", body = Reverse),
        (status = 400, description = "A missing or invalid position", body = wayline_model::Problem, content_type = "application/problem+json"),
    ),
)]
pub(crate) async fn reverse(
    State(search): State<Arc<Search>>,
    QueryString(query): QueryString<ReverseQuery>,
) -> Result<Response, ApiProblem> {
    let lat = coordinate("lat", blank_to_none(query.lat.as_deref()), 90.0)?;
    let lon = coordinate("lon", blank_to_none(query.lon.as_deref()), 180.0)?;
    let (mut address, mut place) = (None, None);
    let index = search.index().await;
    if let Some(index) = &index {
        let point = [lon, lat];
        let (addresses, places) = on_index(index, move |index| {
            Ok((nearest_address(index, point)?, nearest_place(index, point)?))
        })
        .await?;
        let nearby = |(hit, distance_m): (Hit, f64)| Nearby {
            result: from_index(hit),
            distance_m: (distance_m * 10.0).round() / 10.0,
        };
        address = addresses.map(nearby);
        place = places.map(nearby);
    }
    let areas = address
        .as_ref()
        .or(place.as_ref())
        .map(|nearby| nearby.result.areas.clone())
        .unwrap_or_default();
    let answer = Reverse {
        source: search.source.clone(),
        address,
        place,
        areas,
        covered: index.is_some(),
        attribution: vec![openstreetmap()],
    };
    Ok(cached(INDEX_MAX_AGE, Json(answer)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_position_needs_both_halves() {
        assert_eq!(near(None, None).ok(), Some(None));
        assert_eq!(near(Some(" "), Some("")).ok(), Some(None));
        assert_eq!(
            near(Some("52.5"), Some("13.4")).ok(),
            Some(Some([13.4, 52.5]))
        );
        assert!(near(Some("52.5"), None).is_err());
        assert!(near(Some("95"), Some("13.4")).is_err());
    }

    #[test]
    fn limits_stay_in_range() {
        assert_eq!(limit(None, SEARCH_LIMIT).ok(), Some(10));
        assert_eq!(limit(Some("20"), SEARCH_LIMIT).ok(), Some(20));
        assert!(limit(Some("21"), SEARCH_LIMIT).is_err());
        assert!(limit(Some("0"), SUGGEST_LIMIT).is_err());
        assert!(limit(Some("three"), SUGGEST_LIMIT).is_err());
    }

    #[test]
    fn queries_are_tidied() {
        assert_eq!(
            text(Some("  cafe   morgen ")).ok().as_deref(),
            Some("cafe morgen")
        );
        assert!(text(Some("   ")).is_err());
        assert!(text(None).is_err());
        assert!(text(Some(&"a".repeat(201))).is_err());
    }
}
