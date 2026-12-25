//! `POST /places/{id}/refresh`: reads one place again from OpenStreetMap after an edit, so it
//! shows straight away instead of after the next data build.
//!
//! The store itself is only ever written by the build. What was read again is kept in memory
//! beside it, and gives way as soon as a newer build has a later edit of the place.

use std::{collections::BTreeMap, net::IpAddr, sync::Arc, time::Duration};

use chrono::Utc;
use serde::Deserialize;
use wayline_kit::{Cache, Decision, RateLimiter, Upstream, UpstreamError, Visitor};

use crate::{
    store::{StoredPlace, StoredSummary},
    tags,
};

/// How long one answer from OpenStreetMap is used again, so a place can't be asked for over
/// and over. Short, as someone may save two edits in a row.
const ASK_AGAIN_AFTER: Duration = Duration::from_secs(3);

/// How long a place that was read again is kept. A data build is expected well within it.
const KEPT_FOR: Duration = Duration::from_secs(14 * 24 * 60 * 60);

/// How many places one visitor may refresh in a minute.
const PER_MINUTE: u32 = 20;

/// How many places known only from the map are read from OpenStreetMap in a minute, by all
/// visitors together. Listing gives anyone hundreds of ids to open, and OpenStreetMap blocks
/// servers that ask for too much.
const LISTED_PER_MINUTE: u32 = 30;

/// A place as OpenStreetMap has it now.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Reread {
    /// The day of its last edit, or for a deleted one, the day that was found out.
    edited: String,
    /// What it is now, or nothing when it was deleted.
    object: Option<Object>,
}

/// What OpenStreetMap says about something that is still there.
#[derive(Debug, Clone, PartialEq)]
struct Object {
    tags: BTreeMap<String, String>,
    /// Longitude and latitude, for a node.
    point: Option<[f64; 2]>,
}

impl Reread {
    fn older_than(&self, stored: Option<&str>) -> bool {
        stored.is_some_and(|day| day > self.edited.as_str())
    }

    /// The stored place with what was read since, or nothing when it is no longer a named place.
    /// The areas it is in and its time zone stay, and so does the middle of a building or park.
    fn apply(&self, place: StoredPlace) -> Option<StoredPlace> {
        if self.older_than(place.last_edited.as_deref()) {
            return Some(place);
        }
        let Object { tags, point } = self.object.as_ref()?;
        let name = tags::display_name(tags)?;
        let kind = tags::place_kind(tags)?;
        let [lon, lat] = point.unwrap_or([place.lon, place.lat]);
        let mut fresh = StoredPlace {
            other_names: tags::aliases(tags, &name),
            address: tags::address(tags),
            religion: tags::religion(tags, &kind),
            check_date: tags::check_date(tags),
            last_edited: Some(self.edited.clone()),
            wikidata: tags::wikidata(tags),
            tags: tags.clone(),
            name,
            kind,
            lat,
            lon,
            ..place
        };
        fresh.read_tags();
        Some(fresh)
    }
}

/// OpenStreetMap, as the module asks it, and the places read again from it.
pub(crate) struct Refreshes {
    upstream: Upstream,
    api: String,
    limiter: RateLimiter,
    listed: RateLimiter,
    asked: Cache<String, Arc<Reread>, UpstreamError>,
    kept: Cache<String, Arc<Reread>>,
}

impl Refreshes {
    pub(crate) fn new(upstream: Upstream, api: &str, cache_entries: usize) -> Self {
        Self {
            upstream,
            api: api.trim_end_matches('/').to_owned(),
            limiter: RateLimiter::new(PER_MINUTE),
            listed: RateLimiter::new(LISTED_PER_MINUTE),
            asked: Cache::new(cache_entries),
            kept: Cache::new(cache_entries),
        }
    }

    /// Counts a visitor's refresh: the seconds to wait when it is one too many.
    pub(crate) fn wait(&self, visitor: &Visitor) -> Option<u64> {
        match self.limiter.check(visitor.0.clone().into_inner()) {
            Decision::Allowed { .. } => None,
            Decision::Limited {
                retry_after_secs, ..
            } => Some(retry_after_secs),
        }
    }

    /// Counts a read of a place known only from the map: false when this minute's are used.
    pub(crate) fn may_read_listed(&self) -> bool {
        let everyone = IpAddr::from([0, 0, 0, 0]);
        matches!(self.listed.check(everyone), Decision::Allowed { .. })
    }

    /// Whether a place was read again and found to be gone.
    pub(crate) fn deleted(&self, id: &str) -> bool {
        self.kept
            .get(&id.to_owned())
            .is_some_and(|(reread, _)| reread.object.is_none())
    }

    /// Whether a place has been read again and is still kept.
    pub(crate) fn has(&self, id: &str) -> bool {
        self.kept.get(&id.to_owned()).is_some()
    }

    /// The stored place, with what was read again since.
    pub(crate) fn current(&self, place: StoredPlace) -> Option<StoredPlace> {
        match self.kept.get(&place.id) {
            Some((reread, _)) => reread.apply(place),
            None => Some(place),
        }
    }

    /// The same for a place in a list.
    pub(crate) fn current_summary(&self, summary: StoredSummary) -> Option<StoredSummary> {
        let Some((reread, _)) = self.kept.get(&summary.id) else {
            return Some(summary);
        };
        if reread.older_than(summary.last_edited.as_deref()) {
            return Some(summary);
        }
        let Object { tags, point } = reread.object.as_ref()?;
        let [lon, lat] = point.unwrap_or([summary.lon, summary.lat]);
        Some(StoredSummary {
            name: tags::display_name(tags)?,
            kind: tags::place_kind(tags)?,
            lat,
            lon,
            opening_hours: crate::store::tag(tags, &["opening_hours"]),
            cuisine: crate::store::list(crate::store::tag(tags, &["cuisine"]).as_deref()),
            wikidata: tags::wikidata(tags),
            ..summary
        })
    }

    /// Reads a place again and keeps what it finds. People who refresh the same place at once
    /// share one request.
    pub(crate) async fn refresh(&self, id: &str) -> Result<(), UpstreamError> {
        let Some((kind, number)) = osm_object(id) else {
            return Ok(());
        };
        let (reread, _) = self
            .asked
            .get_or_fetch(id.to_owned(), || async move {
                let reread = self.read(kind, number).await?;
                Ok((Arc::new(reread), ASK_AGAIN_AFTER))
            })
            .await?;
        self.kept.insert(id.to_owned(), reread, KEPT_FOR);
        Ok(())
    }

    async fn read(&self, kind: &str, number: u64) -> Result<Reread, UpstreamError> {
        let url = format!("{}/api/0.6/{kind}/{number}.json", self.api);
        let response = self.upstream.get(&url).send().await?;
        // 410 is OpenStreetMap's answer for something that was deleted.
        if [404, 410].contains(&response.status().as_u16()) {
            return Ok(Reread {
                edited: Utc::now().format("%Y-%m-%d").to_string(),
                object: None,
            });
        }
        let answer: Answer = response.ok()?.json()?;
        let element = answer
            .elements
            .into_iter()
            .find(|element| element.id == number)
            .ok_or(UpstreamError::Decode)?;
        let edited = element
            .timestamp
            .get(..10)
            .filter(|day| tags::is_date(day))
            .ok_or(UpstreamError::Decode)?
            .to_owned();
        let point = element
            .lon
            .zip(element.lat)
            .map(|(lon, lat)| [lon, lat].map(|value| (value * 1e6).round() / 1e6));
        Ok(Reread {
            edited,
            object: Some(Object {
                tags: element.tags,
                point,
            }),
        })
    }
}

#[derive(Deserialize)]
struct Answer {
    elements: Vec<Element>,
}

#[derive(Deserialize)]
struct Element {
    id: u64,
    timestamp: String,
    lat: Option<f64>,
    lon: Option<f64>,
    #[serde(default)]
    tags: BTreeMap<String, String>,
}

/// The OpenStreetMap object an id such as `osm:node:123` names.
fn osm_object(id: &str) -> Option<(&str, u64)> {
    let (kind, number) = id.strip_prefix("osm:")?.split_once(':')?;
    let known = ["node", "way", "relation"].contains(&kind);
    known.then(|| number.parse().ok().map(|number| (kind, number)))?
}
