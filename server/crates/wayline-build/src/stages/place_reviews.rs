//! The `place-reviews` stage: the Mangrove reviews of the places in the extract, for the star
//! ratings the web app shows in its lists of places.
//!
//! The Node build made the same file (`place-reviews.json`) for its region. This stage asks
//! Mangrove for every review inside the box around the extract's places and keeps the ones about
//! a place: by the review's OpenStreetMap id, or, without one, by the same name within 50 m of
//! exactly one place. It reruns when the place list changes, which is when the extract does. A
//! place page reads its full, current reviews from the server's `places` module instead.

use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{BufRead as _, BufReader},
    path::PathBuf,
};

use anyhow::Context as _;
use serde_json::{Map, Value};

use crate::{
    fetch::download_small,
    place::Place,
    stage::{Context, Stage, write_atomically},
    stages::PLACES_FILE,
};

/// The file this stage writes, inside the work folder; served beside the web app at
/// `/maps/place-reviews.json`, the name the web app asks for.
pub const PLACE_REVIEWS_FILE: &str = "site/maps/place-reviews.json";

/// Reviews Mangrove sends in one page.
const PAGE: usize = 500;
/// The most pages read, so a wrong answer can't keep the build asking forever.
const MOST_PAGES: usize = 400;
/// The largest page accepted.
const PAGE_BYTES: usize = 64 << 20;
/// How near, in metres, a review without an OpenStreetMap id must be to a place of its name.
const NEAR: f64 = 50.0;
/// Licences the web app can show a review under.
const LICENCES: [&str; 3] = ["CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-SA-3.0"];
/// The earliest time a review can carry: 1 January 2020.
const EARLIEST: i64 = 1_577_836_800;

/// Downloads the reviews of the extract's places.
#[derive(Debug, Clone, Copy)]
pub struct PlaceReviews {
    /// Mangrove's review list, such as `https://api.mangrove.reviews/reviews`.
    pub url: &'static str,
}

impl PlaceReviews {
    /// Reviews from Mangrove's public API.
    pub const MANGROVE: Self = Self {
        url: "https://api.mangrove.reviews/reviews",
    };
}

impl Stage for PlaceReviews {
    fn name(&self) -> &'static str {
        "place-reviews"
    }

    fn version(&self) -> u32 {
        1
    }

    fn inputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(PLACES_FILE)]
    }

    fn outputs(&self, context: &Context) -> Vec<PathBuf> {
        vec![context.work_file(PLACE_REVIEWS_FILE)]
    }

    fn release_files(&self, context: &Context) -> Vec<PathBuf> {
        self.outputs(context)
    }

    fn run(&self, context: &Context) -> anyhow::Result<()> {
        let places = read_places(&context.work_file(PLACES_FILE))?;
        let index = match self.download(&places) {
            Ok(index) => index,
            Err(error) => {
                let output = context.work_file(PLACE_REVIEWS_FILE);
                if output.exists() {
                    tracing::warn!(
                        error = format!("{error:#}"),
                        "couldn't refresh the Mangrove reviews; keeping the earlier ones"
                    );
                    return Ok(());
                }
                tracing::warn!(
                    error = format!("{error:#}"),
                    "couldn't download the Mangrove reviews; the lists show no ratings until the next sync"
                );
                Map::new()
            }
        };
        let count = index.len();
        write_atomically(&context.work_file(PLACE_REVIEWS_FILE), |part| {
            if let Some(folder) = part.parent() {
                fs::create_dir_all(folder)?;
            }
            fs::write(part, serde_json::to_string(&Value::Object(index))? + "\n")?;
            Ok(())
        })?;
        tracing::info!(places = count, "prepared Mangrove reviews");
        Ok(())
    }
}

/// A place reviews can be about.
struct Reviewed {
    osm: String,
    name: String,
    point: [f64; 2],
}

fn read_places(path: &std::path::Path) -> anyhow::Result<Vec<Reviewed>> {
    let file = fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let mut places = Vec::new();
    for line in BufReader::new(file).lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let place: Place = serde_json::from_str(&line)?;
        let Some(osm) = place.id.strip_prefix("osm:") else {
            continue;
        };
        places.push(Reviewed {
            osm: osm.replacen(':', "/", 1),
            name: place.name,
            point: place.point,
        });
    }
    Ok(places)
}

impl PlaceReviews {
    fn download(&self, places: &[Reviewed]) -> anyhow::Result<Map<String, Value>> {
        let mut bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for place in places {
            let [lon, lat] = place.point;
            bounds = [
                bounds[0].min(lon),
                bounds[1].min(lat),
                bounds[2].max(lon),
                bounds[3].max(lat),
            ];
        }
        if !bounds.iter().all(|value| value.is_finite()) {
            return Ok(Map::new());
        }
        let mut reviews = Vec::new();
        for page in 0..MOST_PAGES {
            let url = format!(
                "{}?bbox={},{},{},{}&limit={PAGE}&offset={}",
                self.url,
                bounds[0],
                bounds[1],
                bounds[2],
                bounds[3],
                page * PAGE
            );
            let body: Value = serde_json::from_slice(&download_small(&url, PAGE_BYTES)?)
                .context("reading Mangrove's answer")?;
            let Some(found) = body["reviews"].as_array() else {
                anyhow::bail!("Mangrove's answer has no list of reviews");
            };
            let last = found.len() < PAGE;
            reviews.extend(found.iter().cloned());
            if last {
                break;
            }
        }
        Ok(match_reviews(places, bounds, reviews))
    }
}

/// The reviews about the places, by each place's OpenStreetMap reference, newest first.
fn match_reviews(places: &[Reviewed], bounds: [f64; 4], reviews: Vec<Value>) -> Map<String, Value> {
    let by_osm: HashMap<&str, usize> = places
        .iter()
        .enumerate()
        .map(|(index, place)| (place.osm.as_str(), index))
        .collect();
    let mut by_name: HashMap<String, Vec<usize>> = HashMap::new();
    for (index, place) in places.iter().enumerate() {
        by_name
            .entry(name_key(&place.name))
            .or_default()
            .push(index);
    }
    let now = chrono::Utc::now().timestamp();
    let mut seen = HashSet::new();
    let mut matched: HashMap<usize, Vec<(i64, Value)>> = HashMap::new();
    for review in reviews {
        let Some(signature) = review["signature"].as_str() else {
            continue;
        };
        let valid = !signature.is_empty()
            && signature.len() <= 128
            && signature
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
        if !valid || seen.contains(signature) {
            continue;
        }
        let payload = &review["payload"];
        if payload["action"]
            .as_str()
            .is_some_and(|action| action != "edit")
        {
            continue;
        }
        let metadata = &payload["metadata"];
        let license = metadata["license"].as_str().unwrap_or("CC-BY-4.0");
        if !LICENCES.contains(&license) || metadata["is_generated"] == Value::Bool(true) {
            continue;
        }
        let Some(subject) = geo_subject(&payload["sub"], bounds)
            .or_else(|| geo_subject(&review["original_sub"], bounds))
        else {
            continue;
        };
        let osm = metadata["osm_id"].as_str().and_then(osm_reference);
        let place = match &osm {
            Some(osm) => by_osm.get(osm.as_str()).copied(),
            None => subject.name.as_deref().and_then(|name| {
                let near: Vec<usize> = by_name
                    .get(&name_key(name))?
                    .iter()
                    .copied()
                    .filter(|&index| distance(places[index].point, &subject) <= NEAR)
                    .collect();
                (near.len() == 1).then(|| near[0])
            }),
        };
        let Some(place) = place else {
            continue;
        };
        let rating = payload["rating"].as_u64().filter(|rating| *rating <= 100);
        let opinion = payload["opinion"]
            .as_str()
            .filter(|text| !text.trim().is_empty());
        if rating.is_none() && opinion.is_none() {
            continue;
        }
        let issued = payload["iat"]
            .as_i64()
            .filter(|time| (EARLIEST..=now).contains(time));
        let mut entry = Map::new();
        entry.insert("signature".into(), signature.into());
        if let Some(rating) = rating {
            entry.insert("rating".into(), rating.into());
        }
        if let Some(opinion) = opinion {
            entry.insert("opinion".into(), opinion.into());
        }
        if let Some(nickname) = metadata["nickname"]
            .as_str()
            .filter(|name| !name.trim().is_empty())
        {
            entry.insert("nickname".into(), nickname.into());
        }
        if let Some(issued) = issued {
            entry.insert("issued".into(), issued.into());
        }
        entry.insert("license".into(), license.into());
        seen.insert(signature.to_owned());
        matched
            .entry(place)
            .or_default()
            .push((issued.unwrap_or(0), Value::Object(entry)));
    }
    let mut ordered: Vec<(usize, Vec<(i64, Value)>)> = matched.into_iter().collect();
    ordered.sort_by(|a, b| places[a.0].osm.cmp(&places[b.0].osm));
    let mut index = Map::new();
    for (place, mut reviews) in ordered {
        reviews.sort_by_key(|(issued, _)| std::cmp::Reverse(*issued));
        index.insert(
            places[place].osm.clone(),
            Value::Array(reviews.into_iter().map(|(_, review)| review).collect()),
        );
    }
    index
}

/// `node/1` from `node/1` or `node/1/2`.
fn osm_reference(value: &str) -> Option<String> {
    let mut parts = value.split('/');
    let (kind, number) = (parts.next()?, parts.next()?);
    let valid = ["node", "way", "relation"].contains(&kind)
        && !number.is_empty()
        && number.bytes().all(|byte| byte.is_ascii_digit());
    let rest_ok = parts
        .next()
        .is_none_or(|part| part.bytes().all(|byte| byte.is_ascii_digit()))
        && parts.next().is_none();
    (valid && rest_ok).then(|| format!("{kind}/{number}"))
}

/// A point and name read from a Mangrove `geo:` subject inside `bounds`.
struct GeoSubject {
    lat: f64,
    lon: f64,
    name: Option<String>,
}

fn geo_subject(value: &Value, [west, south, east, north]: [f64; 4]) -> Option<GeoSubject> {
    let text = value.as_str()?.strip_prefix("geo:")?;
    let (point, query) = text.split_once('?').unwrap_or((text, ""));
    let (lat, lon) = point.split(';').next()?.split_once(',')?;
    let (lat, lon) = (
        lat.trim().parse::<f64>().ok()?,
        lon.trim().parse::<f64>().ok()?,
    );
    if !(lon >= west && lon <= east && lat >= south && lat <= north) {
        return None;
    }
    let name = url::form_urlencoded::parse(query.as_bytes())
        .find(|(key, _)| key == "q")
        .map(|(_, value)| value.into_owned());
    Some(GeoSubject { lat, lon, name })
}

fn distance([lon, lat]: [f64; 2], subject: &GeoSubject) -> f64 {
    let across = (lon - subject.lon) * subject.lat.to_radians().cos();
    111_195.0 * across.hypot(lat - subject.lat)
}

/// Letters and digits only, lower case, the Latin letters most often written with accents
/// without them.
fn name_key(name: &str) -> String {
    name.chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .map(|character| match character {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'ç' => 'c',
            'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ñ' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'ý' | 'ÿ' => 'y',
            other => other,
        })
        .collect()
}
