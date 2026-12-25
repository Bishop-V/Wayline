//! Places read from the basemap, where the place store has none, and how they join its own.

use std::sync::Arc;

use wayline_basemap::Poi;
use wayline_model::{Contact, PlaceSummary};

use crate::{Places, StoredPlace};

/// The most map tiles one list reads, from the middle of its box outwards: about 30 km on each
/// side in a mid-latitude town.
const MOST_TILES: usize = 1_000;

/// What the map has in a box, without what the store has.
#[derive(Debug, Default)]
pub(crate) struct FromMap {
    pois: Vec<Poi>,
    partial: bool,
}

impl Places {
    pub(crate) async fn on_map(
        &self,
        bounds: [f64; 4],
        kinds: Vec<String>,
    ) -> anyhow::Result<FromMap> {
        let Some(basemap) = self.basemaps.get() else {
            return Ok(FromMap::default());
        };
        let reading = Arc::clone(&basemap);
        let found = tokio::task::spawn_blocking(move || {
            reading.pois(bounds, MOST_TILES, |poi| {
                kinds.is_empty() || kinds.contains(&poi.kind)
            })
        })
        .await??;
        let ids: Vec<String> = found.pois.iter().map(|poi| poi.id.clone()).collect();
        let known = self.store().known(&ids).await?;
        Ok(FromMap {
            pois: found
                .pois
                .into_iter()
                .filter(|poi| !known.contains(&poi.id))
                .collect(),
            partial: !found.complete,
        })
    }
}

/// Adds the map's places to the store's, nearest the middle first, keeping at most `limit`.
/// Answers whether there were more, and whether the map wasn't all read.
pub(crate) fn merge(
    basemaps: &wayline_basemap::Basemaps,
    listed: &mut Vec<PlaceSummary>,
    map: FromMap,
    [west, south, east, north]: [f64; 4],
    limit: usize,
    more: bool,
) -> (bool, bool) {
    if map.pois.is_empty() {
        return (more, map.partial);
    }
    let (lon, lat) = (f64::midpoint(west, east), f64::midpoint(south, north));
    let squeeze = lat.to_radians().cos();
    let away =
        |place: &PlaceSummary| ((place.lon - lon) * squeeze).powi(2) + (place.lat - lat).powi(2);
    listed.extend(map.pois.iter().cloned().map(|poi| PlaceSummary {
        id: poi.id,
        name: poi.name,
        kind: poi.kind,
        lat: poi.lat,
        lon: poi.lon,
        opening_hours: None,
        cuisine: poi.cuisine,
        wikidata: None,
    }));
    listed.sort_by(|a, b| away(a).total_cmp(&away(b)));
    let more = more || listed.len() > limit;
    listed.truncate(limit);
    let kept: std::collections::HashSet<&str> =
        listed.iter().map(|place| place.id.as_str()).collect();
    basemaps.remember(map.pois.iter().filter(|poi| kept.contains(poi.id.as_str())));
    (more, map.partial)
}

/// A listed place as the store would hold it, with only what the map says.
pub(crate) fn stored(poi: Poi) -> StoredPlace {
    StoredPlace {
        id: poi.id,
        name: poi.name,
        other_names: poi.english.into_iter().collect(),
        kind: poi.kind,
        lat: poi.lat,
        lon: poi.lon,
        address: None,
        areas: Vec::new(),
        contact: Contact::default(),
        opening_hours: None,
        time_zone: None,
        wheelchair: None,
        cuisine: poi.cuisine,
        religion: None,
        check_date: None,
        last_edited: None,
        wikidata: None,
        tags: std::collections::BTreeMap::new(),
    }
}
