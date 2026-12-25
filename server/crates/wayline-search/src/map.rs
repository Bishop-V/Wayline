//! Places found in the basemap by name or kind, near where the visitor is looking, and how
//! they join what the index and the worldwide geocoder answer.

use wayline_basemap::Poi;
use wayline_model::{FoundIn, ResultType, SearchResult};

use crate::{Search, normalise};

/// The most map tiles a search reads around the point: about 15 km each way in a mid-latitude
/// town.
pub(crate) const SEARCH_TILES: usize = 600;
/// Fewer while typing, so suggestions stay quick.
pub(crate) const SUGGEST_TILES: usize = 100;
/// How far from the point the map is read, in degrees of latitude.
const AROUND: f64 = 0.15;
/// How near a result from the index has to be to stay ahead of the map's: about 50 km.
const NEARBY: f64 = 0.45;

/// The map's places near `near` that have every word of `text` in a name and, when `kinds`
/// isn't empty, are of one of them. Nearest first.
pub(crate) async fn search(
    search: &Search,
    text: &str,
    kinds: &[String],
    near: [f64; 2],
    limit: usize,
    tiles: usize,
    typing: bool,
) -> Vec<SearchResult> {
    let [lon, lat] = near;
    let across = AROUND / lat.to_radians().cos().abs().max(0.2);
    let bbox = [
        (lon - across).max(-180.0),
        (lat - AROUND).max(-90.0),
        (lon + across).min(180.0),
        (lat + AROUND).min(90.0),
    ];
    within(search, text, kinds, bbox, near, limit, tiles, typing).await
}

/// The same inside a box, nearest `from` first. None when there is no basemap, or it can't be
/// read: the index and the geocoder still answer.
#[expect(
    clippy::too_many_arguments,
    reason = "one caller's query, passed through"
)]
pub(crate) async fn within(
    search: &Search,
    text: &str,
    kinds: &[String],
    bbox: [f64; 4],
    from: [f64; 2],
    limit: usize,
    tiles: usize,
    typing: bool,
) -> Vec<SearchResult> {
    let Some(basemap) = search.basemaps.get() else {
        return Vec::new();
    };
    let words = normalise(text);
    if words.is_empty() && kinds.is_empty() {
        return Vec::new();
    }
    let kinds = kinds.to_vec();
    let found = tokio::task::spawn_blocking(move || {
        basemap.pois(bbox, tiles, |poi| {
            (kinds.is_empty() || kinds.contains(&poi.kind)) && has_words(poi, &words, typing)
        })
    })
    .await;
    let mut pois = match found {
        Ok(Ok(found)) => found.pois,
        Ok(Err(error)) => {
            tracing::warn!(%error, "couldn't read the basemap");
            return Vec::new();
        }
        Err(_) => return Vec::new(),
    };
    pois.sort_by(|a, b| away([a.lon, a.lat], from).total_cmp(&away([b.lon, b.lat], from)));
    pois.truncate(limit);
    search.basemaps.remember(&pois);
    pois.into_iter().map(result).collect()
}

fn has_words(poi: &Poi, words: &[String], typing: bool) -> bool {
    let mut names = normalise(&poi.name);
    if let Some(english) = &poi.english {
        names.extend(normalise(english));
    }
    words.iter().enumerate().all(|(at, word)| {
        // While typing, the last word may be cut short once it has two letters, as in the index.
        if typing && at + 1 == words.len() && word.chars().count() >= 2 {
            names.iter().any(|name| name.starts_with(word.as_str()))
        } else {
            names.contains(word)
        }
    })
}

fn away([lon, lat]: [f64; 2], [from_lon, from_lat]: [f64; 2]) -> f64 {
    ((lon - from_lon) * from_lat.to_radians().cos()).hypot(lat - from_lat)
}

fn result(poi: Poi) -> SearchResult {
    SearchResult {
        estimated: false,
        id: poi.id,
        result_type: ResultType::Place,
        name: poi.name,
        kind: Some(poi.kind),
        lat: poi.lat,
        lon: poi.lon,
        areas: Vec::new(),
        found_in: FoundIn::Index,
    }
}

/// The index's results near the point, then the map's that the index lacks, then the index's
/// farther ones.
pub(crate) fn beside(
    index: Vec<SearchResult>,
    mut map: Vec<SearchResult>,
    near: [f64; 2],
    limit: usize,
) -> Vec<SearchResult> {
    if map.is_empty() {
        return index;
    }
    map.retain(|mapped| !index.iter().any(|result| result.id == mapped.id));
    let (mut results, far): (Vec<_>, Vec<_>) = index
        .into_iter()
        .partition(|result| away([result.lon, result.lat], near) <= NEARBY);
    results.extend(map);
    results.extend(far);
    results.truncate(limit);
    results
}

/// How many places in a full answer are left for the geocoder's.
const KEPT_FOR_WORLDWIDE: usize = 3;

/// This server's results with the geocoder's: those called exactly what was typed, such as a city
/// far away, then this server's, then the geocoder's others.
pub(crate) fn with_worldwide(
    map: Vec<SearchResult>,
    mut worldwide: Vec<SearchResult>,
    text: &str,
    limit: usize,
) -> Vec<SearchResult> {
    if map.is_empty() {
        return worldwide;
    }
    worldwide.retain(|far| !map.iter().any(|result| result.id == far.id));
    let words = normalise(text);
    let (mut results, others): (Vec<_>, Vec<_>) = worldwide
        .into_iter()
        .partition(|result| normalise(&result.name) == words);
    // A few of the geocoder's others stay, however much is nearby.
    let room = limit.saturating_sub(results.len() + others.len().min(KEPT_FOR_WORLDWIDE));
    results.extend(map.into_iter().take(room));
    results.extend(others);
    results.truncate(limit);
    results
}
