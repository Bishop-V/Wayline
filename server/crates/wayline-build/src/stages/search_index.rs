//! The `search-index` stage: the tantivy index the server's search reads, with every place,
//! administrative area, address and street, each knowing the names of the areas it's in.

use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{BufRead as _, BufReader},
    path::{Path, PathBuf},
};

use anyhow::Context as _;
use serde::Deserialize;
use wayline_places::tags::{couriers, street_names};
use wayline_search::{Entry, IndexWriter, Record, is_street};

use super::{
    addresses::ADDRESSES_FILE,
    admin_areas::AREAS_FILE,
    area_set::Areas,
    place_reviews::PLACE_REVIEWS_FILE,
    places::PLACES_FILE,
    streets::{STREETS_FILE, Street},
};
use crate::{
    address::Address,
    area::Area,
    place::Place,
    stage::{Context, Stage, replace_folder},
};

/// The folder this stage writes in the work folder.
pub const SEARCH_INDEX_FOLDER: &str = "search";

/// Builds the search index.
#[derive(Debug, Clone, Copy)]
pub struct SearchIndex;

impl Stage for SearchIndex {
    fn name(&self) -> &'static str {
        "search-index"
    }

    fn version(&self) -> u32 {
        // The index's own schema version changes what's written too.
        // 2: every name kept as written, and stops less important than what they serve.
        // 3: places found by the couriers they handle.
        // 4: names with an apostrophe are also found written without it.
        // 5: addresses found by every name of their street.
        // 6: with the streets.
        // 7: places found by positive Mangrove review text.
        7_000 + wayline_search::INDEX_SCHEMA_VERSION
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        let mut inputs: Vec<PathBuf> = [PLACES_FILE, AREAS_FILE, ADDRESSES_FILE, STREETS_FILE]
            .into_iter()
            .map(|file| context.work_file(file))
            .collect();
        let reviews = context.work_file(PLACE_REVIEWS_FILE);
        if reviews.exists() {
            inputs.push(reviews);
        }
        inputs
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(SEARCH_INDEX_FOLDER)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let areas = Areas::read(&context.work_file(AREAS_FILE))?;
        let reviews = context.work_file(PLACE_REVIEWS_FILE);
        let review_texts = if reviews.exists() {
            read_review_texts(&reviews)?
        } else {
            HashMap::new()
        };
        replace_folder(&context.work_file(SEARCH_INDEX_FOLDER), |folder| {
            write_index(
                folder,
                &areas,
                &context.work_file(PLACES_FILE),
                &context.work_file(ADDRESSES_FILE),
                &context.work_file(STREETS_FILE),
                &review_texts,
            )
        })
    }
}

fn write_index(
    folder: &Path,
    areas: &Areas,
    places: &Path,
    addresses: &Path,
    streets: &Path,
    review_texts: &HashMap<String, Vec<String>>,
) -> anyhow::Result<()> {
    let mut writer = IndexWriter::create(folder)?;
    let area_names = |point| -> Vec<String> {
        areas
            .containing(point)
            .map(|area: &Area| area.name.clone())
            .collect()
    };

    // An area and the place node for the same town are one thing to the person searching.
    // The area is kept, since it has an outline to show.
    let area_wikidata: HashSet<&str> = areas
        .all()
        .iter()
        .filter_map(|area| area.wikidata.as_deref())
        .collect();

    for area in areas.all() {
        writer.add(&Entry {
            id: area.id.clone(),
            record: Record::Area,
            name: area.name.clone(),
            other_names: area.aliases.clone(),
            // What a level means differs between countries, so no level becomes a word
            // like "state" here; the level only sets the ranking.
            kind: Some("administrative".to_owned()),
            point: area.point,
            areas: areas
                .containing(area.point)
                .filter(|parent| parent.level < area.level)
                .map(|parent| parent.name.clone())
                .collect(),
            other_words: Vec::new(),
            couriers: Vec::new(),
            reviews: Vec::new(),
            importance: area_importance(area.level, area.wikidata.is_some()),
        })?;
    }

    let mut skipped = 0_u64;
    for_each_line(places, PLACES_FILE, |place: Place| {
        if place
            .wikidata
            .as_deref()
            .is_some_and(|id| area_wikidata.contains(id))
        {
            skipped += 1;
            return Ok(());
        }
        let other_words = street_names(&place.tags).map(str::to_owned).collect();
        let reviews = place
            .id
            .strip_prefix("osm:")
            .map(|osm| osm.replacen(':', "/", 1))
            .and_then(|key| review_texts.get(&key).cloned())
            .unwrap_or_default();
        writer.add(&Entry {
            id: place.id.clone(),
            record: Record::Place,
            importance: importance(&place.kind, place.area_m2, place.wikidata.is_some()),
            name: place.name,
            other_names: place.aliases,
            kind: Some(place.kind),
            point: place.point,
            areas: area_names(place.point),
            other_words,
            couriers: couriers(&place.tags),
            reviews,
        })
    })?;

    for_each_line(addresses, ADDRESSES_FILE, |address: Address| {
        let street = if address.street.is_empty() {
            address.place.clone().unwrap_or_default()
        } else {
            address.street.clone()
        };
        let name = address_name(&address.house_number, &street, address.unit.as_deref());
        let mut other_words: Vec<String> = Vec::new();
        other_words.extend(address.postcode.clone());
        other_words.extend(address.city.clone());
        if !address.street.is_empty() {
            other_words.extend(address.place.clone());
        }
        writer.add(&Entry {
            id: address.id.clone(),
            record: Record::Address,
            name,
            other_names: address
                .other_streets
                .iter()
                .map(|street| address_name(&address.house_number, street, address.unit.as_deref()))
                .collect(),
            kind: None,
            point: address.point,
            areas: area_names(address.point),
            other_words,
            couriers: Vec::new(),
            reviews: Vec::new(),
            importance: 0.0,
        })
    })?;

    for_each_line(streets, STREETS_FILE, |street: Street| {
        writer.add(&Entry {
            id: street.id,
            record: Record::Place,
            importance: importance(&street.kind, None, false),
            other_names: without_direction(&street.name)
                .into_iter()
                .chain(street.aliases)
                .collect(),
            name: street.name,
            areas: area_names(street.point),
            kind: Some(street.kind),
            point: street.point,
            other_words: Vec::new(),
            couriers: Vec::new(),
            reviews: Vec::new(),
        })
    })?;

    let count = writer.finish()?;
    tracing::info!(
        entries = count,
        places_left_to_their_areas = skipped,
        reviewed_places = review_texts.len(),
        "search index written"
    );
    Ok(())
}

/// The most reviews kept per place in the search index.
const MAX_REVIEWS_PER_PLACE: usize = 20;

/// Minimum rating (on Mangrove's 0–100 scale) for a rated review to be indexed.
const MIN_INDEXED_RATING: u64 = 60;

#[derive(Debug, Deserialize)]
struct ReviewRecord {
    opinion: Option<String>,
    rating: Option<u64>,
    issued: Option<i64>,
}

fn read_review_texts(path: &Path) -> anyhow::Result<HashMap<String, Vec<String>>> {
    let raw: HashMap<String, Vec<ReviewRecord>> =
        serde_json::from_reader(BufReader::new(File::open(path)?))
            .with_context(|| format!("reading {}", path.display()))?;
    Ok(select_review_texts(raw))
}

fn select_review_texts(raw: HashMap<String, Vec<ReviewRecord>>) -> HashMap<String, Vec<String>> {
    let mut selected = HashMap::new();
    for (osm, reviews) in raw {
        let mut kept: Vec<(u64, i64, String)> = reviews
            .into_iter()
            .filter(|review| {
                review
                    .rating
                    .is_none_or(|rating| rating >= MIN_INDEXED_RATING)
            })
            .filter_map(|review| {
                let text = review.opinion?.trim().to_owned();
                (!text.is_empty()).then_some((
                    review.rating.unwrap_or(80),
                    review.issued.unwrap_or(0),
                    text,
                ))
            })
            .collect();
        if kept.is_empty() {
            continue;
        }
        kept.sort_by_key(|b| std::cmp::Reverse((b.0, b.1)));
        kept.truncate(MAX_REVIEWS_PER_PLACE);
        selected.insert(osm, kept.into_iter().map(|(_, _, text)| text).collect());
    }
    selected
}

/// A street's name without the part of town it starts or ends with, as people say it: "17 Avenue"
/// for "17 Avenue SW", and "Broadway" for "West Broadway".
fn without_direction(name: &str) -> Option<String> {
    let is_direction = |word: &str| {
        matches!(
            word.to_lowercase().trim_end_matches('.'),
            "n" | "s"
                | "e"
                | "w"
                | "ne"
                | "nw"
                | "se"
                | "sw"
                | "north"
                | "south"
                | "east"
                | "west"
                | "northeast"
                | "northwest"
                | "southeast"
                | "southwest"
        )
    };
    let words: Vec<&str> = name.split_whitespace().collect();
    let rest = match words[..] {
        [ref rest @ .., last] if is_direction(last) => rest,
        // "West Street" is only that.
        [first, ref rest @ ..] if is_direction(first) => rest,
        _ => return None,
    };
    let generic = ["street", "avenue", "road", "drive", "way", "lane"];
    let says_nothing = rest.len() < 2
        && rest
            .iter()
            .all(|word| generic.contains(&word.to_lowercase().as_str()));
    (!says_nothing).then(|| rest.join(" "))
}

/// An address as people type it: the unit, then the house number and street.
pub(super) fn address_name(house_number: &str, street: &str, unit: Option<&str>) -> String {
    let mut name = format!("{house_number} {street}");
    if let Some(unit) = unit {
        name = format!("{unit}, {name}");
    }
    name.trim().to_owned()
}

/// Reads a JSON-lines file one record at a time.
fn for_each_line<T: serde::de::DeserializeOwned>(
    path: &Path,
    name: &str,
    mut visit: impl FnMut(T) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    for (number, line) in BufReader::new(File::open(path)?).lines().enumerate() {
        let line = line?;
        if line.is_empty() {
            continue;
        }
        visit(
            serde_json::from_str(&line).with_context(|| format!("{name}, line {}", number + 1))?,
        )?;
    }
    Ok(())
}

/// Countries first, then states, then cities. Every area outranks an ordinary place of the
/// same name, since someone typing a city's name almost always means the city.
pub(super) fn area_importance(level: u8, known: bool) -> f64 {
    let level = f64::from(level.min(12));
    let by_level = 0.4 + 0.5 * (12.0 - level) / 12.0;
    let known = if known { 0.1 } else { 0.0 };
    (by_level + known).min(1.0)
}

/// Towns and big parks rank above a corner shop, a shop above the bus stop named after it, and
/// anything with a Wikidata item above what has none.
pub(super) fn importance(kind: &str, area_m2: Option<i64>, known: bool) -> f64 {
    let by_kind = match kind {
        "country" => 0.9,
        "state" | "province" | "region" => 0.7,
        "city" => 0.6,
        "town" | "county" | "island" => 0.45,
        "village" | "borough" | "suburb" => 0.3,
        "quarter" | "neighbourhood" | "hamlet" | "islet" | "locality" => 0.2,
        // Stops and car parks are named after what they serve, and the name alone means that.
        "bus_stop" | "bus_station" | "platform" | "stop" | "stop_position" | "parking" => 0.05,
        // A street matters more than a shop named after it.
        "motorway" | "trunk" | "primary" => 0.3,
        "secondary" => 0.25,
        "tertiary" => 0.2,
        "service" | "track" | "path" | "footway" | "cycleway" | "bridleway" | "steps" => 0.05,
        kind if is_street(kind) => 0.15,
        _ => 0.1,
    };
    // Up to 0.2 more for size: a square kilometre adds about 0.1.
    let by_size = area_m2.map_or(0.0, |m2| {
        (((m2.max(1) as f64).log10() - 4.0) / 4.0 * 0.2).clamp(0.0, 0.2)
    });
    let known = if known { 0.1 } else { 0.0 };
    (by_kind + by_size + known).min(1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_street_is_also_called_what_it_is_without_its_direction() {
        let without = |name| without_direction(name);
        assert_eq!(without("17 Avenue SW").as_deref(), Some("17 Avenue"));
        assert_eq!(without("West Broadway").as_deref(), Some("Broadway"));
        for name in ["West Street", "Kingsway", "North", "Avenue W"] {
            assert_eq!(without(name), None, "{name}");
        }
    }

    #[test]
    fn bigger_areas_matter_more() {
        assert!(area_importance(2, false) > area_importance(4, false));
        assert!(area_importance(8, true) > area_importance(8, false));
        assert!(area_importance(2, true) <= 1.0);
    }

    #[test]
    fn selects_positive_and_unrated_reviews_best_first() {
        let mut raw = HashMap::new();
        raw.insert(
            "node/1".to_owned(),
            vec![
                ReviewRecord {
                    opinion: Some("Terrible espresso.".to_owned()),
                    rating: Some(20),
                    issued: Some(1_700_000_000),
                },
                ReviewRecord {
                    opinion: Some("Older great patio.".to_owned()),
                    rating: Some(100),
                    issued: Some(1_600_000_000),
                },
                ReviewRecord {
                    opinion: Some("Newer great patio.".to_owned()),
                    rating: Some(100),
                    issued: Some(1_700_000_000),
                },
                ReviewRecord {
                    opinion: Some("Unrated note about wifi.".to_owned()),
                    rating: None,
                    issued: Some(1_650_000_000),
                },
                ReviewRecord {
                    opinion: Some("   ".to_owned()),
                    rating: Some(100),
                    issued: Some(1_750_000_000),
                },
                ReviewRecord {
                    opinion: Some("Okay coffee.".to_owned()),
                    rating: Some(60),
                    issued: Some(1_700_000_000),
                },
            ],
        );
        let selected = select_review_texts(raw);
        assert_eq!(
            selected.get("node/1").expect("reviews for node/1"),
            &[
                "Newer great patio.",
                "Older great patio.",
                "Unrated note about wifi.",
                "Okay coffee.",
            ]
        );
    }
}
