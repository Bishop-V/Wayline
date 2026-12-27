//! Worldwide geocoder fallback and "what in where" area searches when this server's own index
//! has nothing for a query, or only places that share a word with it.

use std::{collections::HashMap, sync::Arc, time::Duration};

use axum::{
    body::Bytes,
    http::{HeaderValue, header},
    response::{IntoResponse, Response},
};
use wayline_kit::ApiProblem;
use wayline_model::{Problem, ProblemKind, SearchArea, SearchResult};

use super::{SEARCH_LIMIT, from_index, on_index};
use crate::{Query, Record, Search, SearchIndex, area, categories, map, normalise, photon};

/// How long a search that already has places from here waits for the geocoder.
const NAMESAKE_WAIT: Duration = Duration::from_secs(3);

/// The most places added to a search that already has some from here.
pub(super) const MOST_NAMESAKES: usize = 3;

/// The name a search for a station is about: "Central" of "Central station".
pub(super) fn without_station(text: &str) -> Option<&str> {
    let (name, last) = text.rsplit_once(' ')?;
    last.eq_ignore_ascii_case("station").then_some(name)
}

/// The geocoder's places that are what was typed, when nothing here is
/// ([`photon::namesakes`]). With `station`, the name of the station typed, it is asked for that
/// name among stations only. `None` when it couldn't be asked: it has other searches waiting, is
/// down or is slow, and what is here still answers.
pub(super) async fn namesakes(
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
pub(super) struct Found {
    pub(super) results: Vec<SearchResult>,
    pub(super) area: Option<SearchArea>,
}

/// The search beyond the index: the worldwide geocoder, and the reading of a query as what and
/// where. It asks the geocoder at most twice, one more than a search by name alone.
pub(super) struct Beyond<'a> {
    pub(super) search: &'a Search,
    pub(super) photon: &'a photon::Photon,
    pub(super) index: Option<&'a Arc<SearchIndex>>,
    pub(super) near: Option<[f64; 2]>,
    pub(super) limit: usize,
}

impl Beyond<'_> {
    /// The inner error is the response to give when the geocoder can't be asked.
    pub(super) async fn search(&self, text: &str) -> Result<Result<Found, Response>, ApiProblem> {
        // "X in Y" says which words are the area, so look that up rather than the whole text.
        if let Some(split) = area::separated(text) {
            return self.search_separated(text, &split).await;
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

    async fn search_separated(
        &self,
        text: &str,
        split: &area::Split,
    ) -> Result<Result<Found, Response>, ApiProblem> {
        let mut area = self.indexed_area(split).await?;
        if area.is_none() {
            let body = match self.ask(&split.place, self.near).await? {
                Ok(body) => body,
                Err(response) => return Ok(Err(response)),
            };
            area = geocoded_area(&photon::areas(&body), split);
        }
        if let Some(area) = area {
            return self.inside(area).await;
        }
        self.whole(text).await
    }

    /// The whole text as typed, asked of the geocoder.
    pub(super) async fn whole(&self, text: &str) -> Result<Result<Found, Response>, ApiProblem> {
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
            self.inside_by_kind(&area, centre, kinds, mapped).await?
        } else {
            match self.inside_by_name(&area, centre, mapped).await? {
                Ok(results) => results,
                Err(response) => return Ok(Err(response)),
            }
        };
        Ok(Ok(Found {
            results,
            area: Some(area),
        }))
    }

    async fn inside_by_kind(
        &self,
        area: &SearchArea,
        centre: [f64; 2],
        kinds: Vec<String>,
        mapped: Vec<SearchResult>,
    ) -> Result<Vec<SearchResult>, ApiProblem> {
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
                .filter(|result| area::within(area, result.lon, result.lat))
                .take(self.limit)
                .collect();
        }
        Ok(map::beside(results, mapped, centre, self.limit))
    }

    async fn inside_by_name(
        &self,
        area: &SearchArea,
        centre: [f64; 2],
        mapped: Vec<SearchResult>,
    ) -> Result<Result<Vec<SearchResult>, Response>, ApiProblem> {
        let mut query = self.query(&area.what, Some(centre))?;
        let [west, south, east, north] = area.bbox;
        query.push(("bbox", format!("{west:.4},{south:.4},{east:.4},{north:.4}")));
        match self.send(&query).await {
            Ok(body) => {
                let found = photon::results(&body)
                    .into_iter()
                    .filter(|result| area::answers(result, &area.what))
                    .collect();
                Ok(Ok(map::with_worldwide(
                    mapped, found, &area.what, self.limit,
                )))
            }
            Err(_) if !mapped.is_empty() => Ok(Ok(mapped)),
            Err(response) => Ok(Err(response)),
        }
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
