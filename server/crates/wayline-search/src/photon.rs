//! Worldwide name search through a Photon-compatible geocoder, for places outside Wayline's own
//! index. A port of the web app's `scripts/geocoder.mjs`, rule for rule.
//!
//! Photon's public server is shared by everyone and asks for a reasonable number of requests,
//! so calls to it are spaced at least a second apart, answers are kept for six hours, the
//! position passed on is rounded to a tenth of a degree, and nothing of the visitor's (address,
//! cookies, headers) is ever passed on. A self-hosted Photon can take more, so spacing is off
//! by default for any other address.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use axum::{
    body::Bytes,
    http::{
        HeaderValue, StatusCode,
        header::{ACCEPT, CONTENT_TYPE},
    },
};
use serde::Deserialize;
use tokio::sync::OnceCell;
use wayline_kit::Upstream;
use wayline_model::{FoundIn, ResultType, SearchResult};

/// Photon's public server.
pub const PUBLIC_PHOTON: &str = "https://photon.komoot.io/api/";

/// The longest query passed on, in characters.
const LONGEST_QUERY: usize = 200;

/// Why an answer couldn't be given, as the old endpoint said it: by status alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refusal {
    /// Too many searches already waiting for their turn, or the geocoder said so itself.
    Busy,
    /// The geocoder couldn't be reached or gave something that isn't JSON.
    Unavailable,
}

impl Refusal {
    pub(crate) fn status(self) -> StatusCode {
        match self {
            Self::Busy => StatusCode::TOO_MANY_REQUESTS,
            Self::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
        }
    }
}

type Answer = Result<Bytes, Refusal>;

/// The query passed on to the geocoder, in order, or `None` when the request isn't a search.
pub(crate) fn upstream_query(
    params: &HashMap<String, String>,
) -> Option<Vec<(&'static str, String)>> {
    let text = params
        .get("q")?
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() || text.chars().count() > LONGEST_QUERY {
        return None;
    }
    let number = |key: &str, max: f64| {
        params
            .get(key)
            .map(|text| text.trim())
            .filter(|text| !text.is_empty())
            .and_then(|text| text.parse::<f64>().ok())
            .filter(|value| value.is_finite() && value.abs() <= max)
    };
    let mut query = vec![("q", text), ("lang", "en".to_owned())];
    // A tenth of a degree (about 11 km) is plenty to prefer nearby places, and keeps the
    // visitor's exact view private.
    if let (Some(lat), Some(lon)) = (number("lat", 90.0), number("lon", 180.0)) {
        query.push(("lat", format!("{lat:.1}")));
        query.push(("lon", format!("{lon:.1}")));
        if let Some(zoom) = number("zoom", 22.0) {
            // Adding 0.0 turns -0 into 0.
            query.push(("zoom", (zoom.round().clamp(0.0, 18.0) + 0.0).to_string()));
        }
    }
    let limit = number("limit", 50.0).map_or(8.0, |limit| limit.round().clamp(1.0, 10.0));
    query.push(("limit", limit.to_string()));
    Some(query)
}

/// The geocoder, with its cache and its turn-taking.
pub(crate) struct Photon {
    upstream: Upstream,
    url: String,
    spacing: Duration,
    max_waiting: usize,
    keep_for: Duration,
    capacity: usize,
    /// Answers by query, with when they stop being fresh. A search still under way is here
    /// too, so the same search asked twice at once goes to the geocoder once.
    answers: Mutex<HashMap<String, Kept>>,
    next_turn: Mutex<Instant>,
    waiting: AtomicUsize,
}

struct Kept {
    expires: Option<Instant>,
    /// When it was last asked for, so the least recently used answer goes first when full.
    used: Instant,
    answer: Arc<OnceCell<Answer>>,
}

/// Removes a cache entry whose search was dropped before its answer came, so entries that
/// eviction skips (it never removes a search still under way) can't pile up.
struct Unfinished<'a> {
    answers: &'a Mutex<HashMap<String, Kept>>,
    key: &'a str,
    cell: &'a Arc<OnceCell<Answer>>,
}

impl Drop for Unfinished<'_> {
    fn drop(&mut self) {
        if self.cell.initialized() {
            return;
        }
        let mut answers = self.answers.lock().unwrap_or_else(PoisonError::into_inner);
        // Two holders means only the cache and this search: nobody else is waiting on it.
        if let Some(kept) = answers.get(self.key)
            && Arc::ptr_eq(&kept.answer, self.cell)
            && Arc::strong_count(self.cell) <= 2
        {
            answers.remove(self.key);
        }
    }
}

/// How [`Photon`] behaves, from the module's settings.
#[derive(Debug, Clone)]
pub(crate) struct PhotonSettings {
    pub(crate) url: String,
    pub(crate) spacing: Duration,
    pub(crate) max_waiting: usize,
    pub(crate) keep_for: Duration,
    pub(crate) capacity: usize,
}

impl Photon {
    pub(crate) fn new(upstream: Upstream, settings: PhotonSettings) -> Self {
        Self {
            upstream,
            url: settings.url,
            spacing: settings.spacing,
            max_waiting: settings.max_waiting,
            keep_for: settings.keep_for,
            capacity: settings.capacity.max(1),
            answers: Mutex::new(HashMap::new()),
            next_turn: Mutex::new(Instant::now()),
            waiting: AtomicUsize::new(0),
        }
    }

    /// The geocoder's answer, as JSON bytes, from the cache or the geocoder.
    pub(crate) async fn search(&self, query: &[(&'static str, String)]) -> Answer {
        let key = query
            .iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect::<Vec<_>>()
            .join("\u{1f}");
        let cell = {
            let mut answers = self.answers.lock().unwrap_or_else(PoisonError::into_inner);
            let now = Instant::now();
            match answers.get_mut(&key) {
                Some(kept) if kept.expires.is_none_or(|expires| expires > now) => {
                    kept.used = now;
                    Arc::clone(&kept.answer)
                }
                _ => {
                    let cell = Arc::new(OnceCell::new());
                    answers.insert(
                        key.clone(),
                        Kept {
                            expires: None,
                            used: now,
                            answer: Arc::clone(&cell),
                        },
                    );
                    if answers.len() > self.capacity {
                        let oldest = answers
                            .iter()
                            .filter(|(_, kept)| kept.expires.is_some())
                            .min_by_key(|(_, kept)| kept.used)
                            .map(|(key, _)| key.clone());
                        if let Some(oldest) = oldest {
                            answers.remove(&oldest);
                        }
                    }
                    cell
                }
            }
        };
        // If this search is dropped before an answer comes (the visitor left, or a timeout),
        // and nobody else is waiting on it, the unfinished entry goes too.
        let guard = Unfinished {
            answers: &self.answers,
            key: &key,
            cell: &cell,
        };
        let answer = cell
            .get_or_init(|| async { self.ask(query).await })
            .await
            .clone();
        drop(guard);
        let mut answers = self.answers.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(kept) = answers.get_mut(&key)
            && Arc::ptr_eq(&kept.answer, &cell)
        {
            if answer.is_ok() {
                kept.expires.get_or_insert(Instant::now() + self.keep_for);
            } else {
                // A failure is never kept: the next search asks again.
                answers.remove(&key);
            }
        }
        answer
    }

    /// Whether a search could go now without waiting behind another. A search that could do
    /// without the geocoder asks only then, so it never makes one that can't wait longer.
    pub(crate) fn spare_turn(&self) -> bool {
        self.spacing.is_zero()
            || (self.waiting.load(Ordering::SeqCst) == 0
                && *self
                    .next_turn
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    <= Instant::now())
    }

    async fn ask(&self, query: &[(&'static str, String)]) -> Answer {
        self.wait_for_turn().await?;
        let response = self
            .upstream
            .get(&self.url)
            .query(query)
            .header(ACCEPT, HeaderValue::from_static("application/json"))
            .send()
            .await
            .map_err(|_| Refusal::Unavailable)?;
        let is_json = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.contains("json"));
        if response.status() == StatusCode::TOO_MANY_REQUESTS {
            return Err(Refusal::Busy);
        }
        if !response.status().is_success() || !is_json {
            return Err(Refusal::Unavailable);
        }
        Ok(response.body().clone())
    }

    /// Waits until a second (or the set spacing) has passed since the last call's turn. At
    /// most `max_waiting` searches wait at once; more are turned away as busy.
    async fn wait_for_turn(&self) -> Result<(), Refusal> {
        if self.spacing.is_zero() {
            return Ok(());
        }
        let waiting = Waiting::join(&self.waiting);
        if waiting.ahead >= self.max_waiting {
            return Err(Refusal::Busy);
        }
        let turn = {
            let mut next = self
                .next_turn
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let turn = (*next).max(Instant::now());
            *next = turn + self.spacing;
            turn
        };
        tokio::time::sleep_until(turn.into()).await;
        Ok(())
    }
}

/// One search waiting its turn. Leaving the queue is counted even when the visitor gives up
/// and the search is dropped while it waits.
struct Waiting<'a> {
    count: &'a AtomicUsize,
    ahead: usize,
}

impl<'a> Waiting<'a> {
    fn join(count: &'a AtomicUsize) -> Self {
        let ahead = count.fetch_add(1, Ordering::SeqCst);
        Self { count, ahead }
    }
}

impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.count.fetch_sub(1, Ordering::SeqCst);
    }
}

/// The parts of a Photon answer that become search results.
#[derive(Debug, Deserialize)]
struct Answered {
    #[serde(default)]
    features: Vec<Feature>,
}

#[derive(Debug, Deserialize)]
struct Feature {
    geometry: Geometry,
    #[serde(default)]
    properties: Properties,
}

#[derive(Debug, Deserialize)]
struct Geometry {
    coordinates: Vec<f64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Properties {
    osm_type: Option<String>,
    osm_id: Option<u64>,
    osm_key: Option<String>,
    osm_value: Option<String>,
    #[serde(rename = "type")]
    layer: Option<String>,
    name: Option<String>,
    housenumber: Option<String>,
    street: Option<String>,
    locality: Option<String>,
    district: Option<String>,
    city: Option<String>,
    county: Option<String>,
    state: Option<String>,
    country: Option<String>,
    /// West, north, east and south of an area's extent.
    extent: Option<Vec<f64>>,
}

/// A settlement or other area in a Photon answer.
#[derive(Debug)]
pub(crate) struct Area {
    pub(crate) name: String,
    pub(crate) point: [f64; 2],
    /// West, south, east and north, when Photon knows the area's extent.
    pub(crate) extent: Option<[f64; 4]>,
}

/// The areas in a Photon answer, in its order.
pub(crate) fn areas(body: &[u8]) -> Vec<Area> {
    let Ok(answer) = serde_json::from_slice::<Answered>(body) else {
        return Vec::new();
    };
    answer
        .features
        .into_iter()
        .filter_map(|feature| {
            let extent = feature
                .properties
                .extent
                .as_deref()
                .and_then(|extent| match *extent {
                    [a, b, c, d] => Some([a.min(c), b.min(d), a.max(c), b.max(d)]),
                    _ => None,
                })
                // One this wide wraps round the world's edge, and can't be searched as a box.
                .filter(|[west, _, east, _]| east - west < 180.0);
            let found = result(feature)?;
            (found.result_type == ResultType::Area).then_some(Area {
                name: found.name,
                point: [found.lon, found.lat],
                extent,
            })
        })
        .collect()
}

/// Photon's layers that are settlements and administrative areas rather than places.
const AREA_LAYERS: [&str; 7] = [
    "country", "state", "county", "city", "district", "locality", "other",
];

/// The places and areas people call a town, region or country.
const SETTLEMENTS: [&str; 6] = ["country", "state", "county", "city", "town", "village"];

/// The results in a Photon answer that are what was typed: a town, region or country called
/// exactly that, or a station named that with or without the word "station". `words` reduces a
/// name to what is compared.
pub(crate) fn namesakes(
    body: &[u8],
    text: &str,
    words: impl Fn(&str) -> Vec<String>,
) -> Vec<SearchResult> {
    let Ok(answer) = serde_json::from_slice::<Answered>(body) else {
        return Vec::new();
    };
    let wanted = words(text);
    let with_station = words(&format!("{text} station"));
    answer
        .features
        .into_iter()
        .filter_map(|feature| {
            let key = feature.properties.osm_key.as_deref();
            let value = feature.properties.osm_value.as_deref();
            let layer = feature.properties.layer.as_deref();
            let settlement = (key == Some("place")
                && value.is_some_and(|value| SETTLEMENTS.contains(&value)))
                || (key == Some("boundary")
                    && layer.is_some_and(|layer| SETTLEMENTS.contains(&layer)));
            let station = value == Some("station");
            let found = result(feature)?;
            let name = words(&found.name);
            let called = if station {
                name == wanted
                    || name == with_station
                    || words(&format!("{} station", found.name)) == wanted
            } else {
                settlement && name == wanted
            };
            called.then_some(found)
        })
        .collect()
}

/// The search results in a Photon answer. Features with no OpenStreetMap id, no position or
/// nothing to call them are left out; an answer that isn't Photon's shape gives none.
pub(crate) fn results(body: &[u8]) -> Vec<SearchResult> {
    let Ok(answer) = serde_json::from_slice::<Answered>(body) else {
        return Vec::new();
    };
    answer.features.into_iter().filter_map(result).collect()
}

fn result(feature: Feature) -> Option<SearchResult> {
    let properties = feature.properties;
    let element = match properties.osm_type.as_deref()? {
        "N" => "node",
        "W" => "way",
        "R" => "relation",
        _ => return None,
    };
    let id = format!("osm:{element}:{}", properties.osm_id?);
    let [lon, lat] = feature.geometry.coordinates.get(..2)? else {
        return None;
    };
    let (lon, lat) = (*lon, *lat);
    if !(lon.is_finite() && lat.is_finite()) {
        return None;
    }
    let non_empty = |value: &Option<String>| {
        value
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_owned)
    };
    let address = match (
        non_empty(&properties.housenumber),
        non_empty(&properties.street).or_else(|| non_empty(&properties.locality)),
    ) {
        (Some(number), Some(street)) => Some(format!("{number} {street}")),
        _ => None,
    };
    let is_area = properties.osm_key.as_deref() == Some("boundary")
        || properties.osm_key.as_deref() == Some("place")
        || properties
            .layer
            .as_deref()
            .is_some_and(|layer| AREA_LAYERS.contains(&layer));
    let (result_type, name) = match non_empty(&properties.name) {
        Some(name) if is_area => (ResultType::Area, name),
        Some(name) => (ResultType::Place, name),
        None => (ResultType::Address, address?),
    };
    let mut areas: Vec<String> = Vec::new();
    for area in [
        &properties.district,
        &properties.city,
        &properties.county,
        &properties.state,
        &properties.country,
    ] {
        if let Some(area) = non_empty(area)
            && area != name
            && !areas.contains(&area)
        {
            areas.push(area);
        }
    }
    Some(SearchResult {
        id,
        result_type,
        name,
        kind: if result_type == ResultType::Place {
            // A tag such as building=yes is named by its key: "yes" is no kind of place.
            match properties.osm_value.as_deref() {
                Some("yes" | "no") => non_empty(&properties.osm_key),
                _ => non_empty(&properties.osm_value),
            }
        } else {
            None
        },
        lat,
        lon,
        areas,
        couriers: Vec::new(),
        found_in: FoundIn::Worldwide,
        estimated: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn waiting_photon() -> Photon {
        let upstream = wayline_kit::Shared::new()
            .upstream("photon", &wayline_kit::UpstreamSettings::default())
            .expect("an upstream");
        let photon = Photon::new(
            upstream,
            PhotonSettings {
                url: "http://127.0.0.1:9/".to_owned(),
                spacing: Duration::from_secs(60),
                max_waiting: 10,
                keep_for: Duration::from_secs(60),
                capacity: 10,
            },
        );
        // Every search waits a minute for its turn, so none reaches the geocoder.
        *photon
            .next_turn
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Instant::now() + Duration::from_secs(60);
        photon
    }

    fn kept(photon: &Photon) -> usize {
        photon
            .answers
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }

    #[tokio::test]
    async fn a_search_dropped_while_waiting_leaves_nothing_behind() {
        let photon = Arc::new(waiting_photon());
        let query = vec![("q", "riverton".to_owned())];
        let search = {
            let (photon, query) = (Arc::clone(&photon), query.clone());
            tokio::spawn(async move { photon.search(&query).await })
        };
        tokio::task::yield_now().await;
        assert_eq!(kept(&photon), 1, "a search under way is kept");

        // A second visitor asks the same; the first leaves; the second still waits on it.
        let second = {
            let (photon, query) = (Arc::clone(&photon), query.clone());
            tokio::spawn(async move { photon.search(&query).await })
        };
        tokio::task::yield_now().await;
        search.abort();
        let _ = search.await;
        assert_eq!(kept(&photon), 1, "kept while someone still waits on it");

        second.abort();
        let _ = second.await;
        assert_eq!(kept(&photon), 0, "gone once nobody waits on it");
    }

    fn params(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect()
    }

    fn query(pairs: &[(&str, &str)]) -> Option<String> {
        upstream_query(&params(pairs)).map(|query| {
            query
                .iter()
                .map(|(name, value)| format!("{name}={value}"))
                .collect::<Vec<_>>()
                .join("&")
        })
    }

    #[test]
    fn queries_are_tidied_and_positions_rounded() {
        assert_eq!(
            query(&[
                ("q", "  Riverton   Park "),
                ("lat", "10.04"),
                ("lon", "20.04")
            ])
            .as_deref(),
            Some("q=Riverton Park&lang=en&lat=10.0&lon=20.0&limit=8")
        );
        assert_eq!(
            query(&[
                ("q", "x"),
                ("lat", "1"),
                ("lon", "2"),
                ("zoom", "21.6"),
                ("limit", "40")
            ])
            .as_deref(),
            Some("q=x&lang=en&lat=1.0&lon=2.0&zoom=18&limit=10")
        );
        // A position needs both halves, and the zoom only counts with a position.
        assert_eq!(
            query(&[("q", "x"), ("lat", "1"), ("zoom", "5"), ("limit", "0")]).as_deref(),
            Some("q=x&lang=en&limit=1")
        );
        // Out of range or not numbers: left out.
        assert_eq!(
            query(&[("q", "x"), ("lat", "91"), ("lon", "2"), ("limit", "nope")]).as_deref(),
            Some("q=x&lang=en&limit=8")
        );
    }

    #[test]
    fn empty_and_long_queries_are_not_searches() {
        assert_eq!(query(&[]), None);
        assert_eq!(query(&[("q", "   ")]), None);
        assert_eq!(query(&[("q", &"a".repeat(201))]), None);
        assert!(query(&[("q", &"a".repeat(200))]).is_some());
    }

    #[test]
    fn a_zoom_just_below_zero_is_zero() {
        assert_eq!(
            query(&[("q", "x"), ("lat", "1"), ("lon", "2"), ("zoom", "-0.4")]).as_deref(),
            Some("q=x&lang=en&lat=1.0&lon=2.0&zoom=0&limit=8")
        );
    }

    #[test]
    fn answers_become_results() {
        let body = br#"{"type":"FeatureCollection","features":[
            {"geometry":{"type":"Point","coordinates":[13.38,52.51]},
             "properties":{"osm_type":"N","osm_id":42,"osm_key":"amenity","osm_value":"cafe",
                           "type":"house","name":"Cafe Riverton","city":"Riverton","country":"Exampleland"}},
            {"geometry":{"type":"Point","coordinates":[13.4,52.52]},
             "properties":{"osm_type":"R","osm_id":7,"osm_key":"place","osm_value":"city",
                           "type":"city","name":"Riverton","state":"North","country":"Exampleland"}},
            {"geometry":{"type":"Point","coordinates":[13.41,52.53]},
             "properties":{"osm_type":"W","osm_id":9,"osm_key":"building","osm_value":"yes",
                           "type":"house","housenumber":"12","street":"Mill Road","city":"Riverton"}},
            {"geometry":{"type":"Point","coordinates":[13.41,52.53]},
             "properties":{"osm_type":"N","osm_key":"amenity","name":"No id"}},
            {"geometry":{"type":"Point","coordinates":[13.42,52.54]},
             "properties":{"osm_type":"W","osm_id":11,"osm_key":"building","osm_value":"yes",
                           "type":"house","name":"Riverton Freight Hub"}},
            {"geometry":{"type":"Point","coordinates":[13.41]},
             "properties":{"osm_type":"N","osm_id":1,"name":"No position"}}
        ]}"#;
        let results = results(body);
        assert_eq!(results.len(), 4);
        assert_eq!(results[3].kind.as_deref(), Some("building"));
        assert_eq!(results[0].id, "osm:node:42");
        assert_eq!(results[0].result_type, ResultType::Place);
        assert_eq!(results[0].kind.as_deref(), Some("cafe"));
        assert_eq!(results[0].areas, ["Riverton", "Exampleland"]);
        assert_eq!((results[0].lat, results[0].lon), (52.51, 13.38));
        assert_eq!(results[0].found_in, FoundIn::Worldwide);
        assert_eq!(results[1].result_type, ResultType::Area);
        assert_eq!(results[1].kind, None);
        assert_eq!(results[1].areas, ["North", "Exampleland"]);
        assert_eq!(results[2].result_type, ResultType::Address);
        assert_eq!(results[2].name, "12 Mill Road");
        assert_eq!(results[2].id, "osm:way:9");
        assert!(super::results(b"<html>").is_empty());
    }
}
