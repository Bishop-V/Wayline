//! `GET /places/{id}/reviews`: a place's reviews from Mangrove, the open review service.
//!
//! Mangrove keeps reviews of points on the map, so the module asks for the reviews in a small
//! box around the place and keeps those that are about it: the ones that name its
//! OpenStreetMap object, and otherwise those with the same name within 50 metres, much as the
//! web app's review import does. Only
//! reviews under a licence that lets anyone show them are kept, and generated ones are left
//! out. Lists are kept for a while, and nothing of the visitor's is passed on.

use std::{collections::HashSet, sync::Arc, time::Duration};

use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;
use wayline_kit::{Cache, FAILURE_MEMORY, Upstream, UpstreamError};
use wayline_model::{PlaceReview, RatingSummary, StarCount};

/// How long a list is kept: a new review shows up within this.
const FRESH_FOR: Duration = Duration::from_secs(15 * 60);

/// The most reviews asked for around one place.
const LIMIT: &str = "500";

/// How far a review's point may be from the place and still be about it, in metres.
const NEAR: f64 = 50.0;

/// The half-width of the box asked about, in degrees of latitude: a little more than `NEAR`.
const BOX: f64 = 0.0006;

/// The review licences that let anyone show a review, with their usual names.
pub(crate) const LICENCES: [&str; 3] = ["CC-BY-4.0", "CC-BY-SA-4.0", "CC-BY-SA-3.0"];

/// Reviews written before 2020 can't be Mangrove's: its first came then.
const EARLIEST: i64 = 1_577_836_800;

/// The place a list of reviews is for.
#[derive(Debug, Clone)]
pub(crate) struct Subject<'a> {
    /// The place's id, such as `osm:node:123`.
    pub(crate) id: &'a str,
    /// Its name.
    pub(crate) name: &'a str,
    pub(crate) lat: f64,
    pub(crate) lon: f64,
}

impl Subject<'_> {
    /// Its OpenStreetMap object as Mangrove names it, such as `node/123`.
    fn osm(&self) -> Option<String> {
        let mut parts = self.id.strip_prefix("osm:")?.split(':');
        let (kind, number) = (parts.next()?, parts.next()?);
        (["node", "way", "relation"].contains(&kind)
            && !number.is_empty()
            && number.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| format!("{kind}/{number}"))
    }
}

/// Text escaped for a query string, with spaces as `%20`, as the web app writes them.
fn escape(text: &str) -> String {
    // A `+` in the text is escaped as `%2B`, so each `+` left stands for a space.
    url::form_urlencoded::byte_serialize(text.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
}

/// Where to write a review of a place on Mangrove's site: its search page for a `geo:` subject
/// at the place, with its name and 30 metres of uncertainty.
pub(crate) fn write_url(subject: &Subject<'_>) -> String {
    let point = format!(
        "geo:{:.6},{:.6}?q={}&u=30",
        subject.lat,
        subject.lon,
        escape(subject.name)
    );
    format!("https://mangrove.reviews/search?sub={}", escape(&point))
}

/// Mangrove, as the module asks it.
pub(crate) struct Reviews {
    upstream: Upstream,
    url: String,
    cache: Cache<String, Arc<Vec<PlaceReview>>, UpstreamError>,
}

impl Reviews {
    pub(crate) fn new(upstream: Upstream, url: String, cache_entries: usize) -> Self {
        Self {
            upstream,
            url,
            cache: Cache::new(cache_entries).remember_failures(FAILURE_MEMORY),
        }
    }

    /// The reviews of a place, newest first.
    pub(crate) async fn of(
        &self,
        subject: &Subject<'_>,
    ) -> Result<Arc<Vec<PlaceReview>>, UpstreamError> {
        // Visitors opening the same place at once share one lookup.
        self.cache
            .get_or_fetch(subject.id.to_owned(), || self.lookup(subject))
            .await
            .map(|(reviews, _)| reviews)
    }

    /// Asks Mangrove for the reviews, with how long to keep them.
    async fn lookup(
        &self,
        subject: &Subject<'_>,
    ) -> Result<(Arc<Vec<PlaceReview>>, Duration), UpstreamError> {
        let across = BOX / subject.lat.to_radians().cos().abs().max(0.01);
        let bbox = format!(
            "{:.6},{:.6},{:.6},{:.6}",
            subject.lon - across,
            subject.lat - BOX,
            subject.lon + across,
            subject.lat + BOX,
        );
        let response = self
            .upstream
            .get(&self.url)
            .query(&[("bbox", bbox.as_str()), ("limit", LIMIT)])
            .send()
            .await?
            .ok()?;
        let answer: Answer = response.json()?;
        Ok((Arc::new(about(subject, answer.reviews)), FRESH_FOR))
    }
}

#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    reviews: Vec<Value>,
}

/// A point and name read from a Mangrove `geo:` subject.
struct GeoSubject {
    lat: f64,
    lon: f64,
    name: Option<String>,
}

fn geo_subject(value: &Value) -> Option<GeoSubject> {
    let text = value.as_str()?.strip_prefix("geo:")?;
    let (point, query) = text.split_once('?').unwrap_or((text, ""));
    let point = point.split(';').next()?;
    let (lat, lon) = point.split_once(',')?;
    let (lat, lon) = (
        lat.trim().parse::<f64>().ok()?,
        lon.trim().parse::<f64>().ok()?,
    );
    if !(lat.is_finite() && lon.is_finite() && lat.abs() <= 90.0 && lon.abs() <= 180.0) {
        return None;
    }
    let name = url::form_urlencoded::parse(query.as_bytes())
        .find(|(key, _)| key == "q")
        .map(|(_, value)| value.into_owned());
    Some(GeoSubject { lat, lon, name })
}

/// Metres between two points, near enough for distances of a few hundred metres.
fn distance(lat: f64, lon: f64, other_lat: f64, other_lon: f64) -> f64 {
    let across = (lon - other_lon) * lat.to_radians().cos();
    111_195.0 * across.hypot(lat - other_lat)
}

/// A name for comparing: letters and digits only, lower case, accents removed where they are
/// separate marks.
fn name_key(name: &str) -> String {
    name.chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .map(fold_accent)
        .collect()
}

/// The Latin letters most often written with accents, without them.
fn fold_accent(character: char) -> char {
    match character {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
        'ç' => 'c',
        'è' | 'é' | 'ê' | 'ë' => 'e',
        'ì' | 'í' | 'î' | 'ï' => 'i',
        'ñ' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' => 'o',
        'ù' | 'ú' | 'û' | 'ü' => 'u',
        'ý' | 'ÿ' => 'y',
        other => other,
    }
}

/// The reviews among `found` that are about the place, newest first, each once.
fn about(subject: &Subject<'_>, found: Vec<Value>) -> Vec<PlaceReview> {
    let osm = subject.osm();
    let name = name_key(subject.name);
    let now = Utc::now().timestamp();
    let mut seen = HashSet::new();
    let mut reviews = Vec::new();
    for review in found {
        let Some(signature) = review["signature"].as_str() else {
            continue;
        };
        let valid_signature = !signature.is_empty()
            && signature.len() <= 128
            && signature
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
        if !valid_signature || seen.contains(signature) {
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
        let Some(point) =
            geo_subject(&payload["sub"]).or_else(|| geo_subject(&review["original_sub"]))
        else {
            continue;
        };
        let review_osm = metadata["osm_id"].as_str().and_then(|value| {
            let mut parts = value.split('/');
            let (kind, number) = (parts.next()?, parts.next()?);
            Some(format!("{kind}/{number}"))
        });
        let is_about = match (&review_osm, &osm) {
            (Some(theirs), Some(ours)) => theirs == ours,
            (Some(_), None) => false,
            (None, _) => {
                point.name.as_deref().map(name_key).as_deref() == Some(name.as_str())
                    && !name.is_empty()
                    && distance(point.lat, point.lon, subject.lat, subject.lon) <= NEAR
            }
        };
        if !is_about {
            continue;
        }
        let rating = payload["rating"]
            .as_u64()
            .filter(|rating| *rating <= 100)
            .and_then(|rating| u8::try_from(rating).ok());
        let opinion = payload["opinion"]
            .as_str()
            .filter(|text| !text.trim().is_empty())
            .map(str::to_owned);
        if rating.is_none() && opinion.is_none() {
            continue;
        }
        let issued = payload["iat"]
            .as_i64()
            .filter(|time| (EARLIEST..=now).contains(time));
        seen.insert(signature.to_owned());
        reviews.push((
            issued.unwrap_or(0),
            PlaceReview {
                signature: signature.to_owned(),
                rating,
                opinion,
                nickname: metadata["nickname"]
                    .as_str()
                    .filter(|name| !name.trim().is_empty())
                    .map(str::to_owned),
                issued: issued
                    .and_then(|time| DateTime::<Utc>::from_timestamp(time, 0))
                    .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)),
                license: license.to_owned(),
                // The signature has only letters, digits, `_` and `-`, so needs no escaping.
                url: format!("https://mangrove.reviews/list?signature={signature}"),
                kid: review["kid"]
                    .as_str()
                    .filter(|kid| kid.starts_with("-----BEGIN PUBLIC KEY-----") && kid.len() <= 512)
                    .map(str::to_owned),
            },
        ));
    }
    reviews.sort_by_key(|(issued, _)| std::cmp::Reverse(*issued));
    reviews.into_iter().map(|(_, review)| review).collect()
}

/// The ratings of `reviews` summed up: Mangrove's 0 to 100 as 1 to 5 stars.
pub(crate) fn summary(reviews: &[PlaceReview]) -> RatingSummary {
    let mut counts = [0_u32; 5];
    let mut sum = 0_u32;
    let mut total = 0_u32;
    for rating in reviews.iter().filter_map(|review| review.rating) {
        total += 1;
        sum += u32::from(rating);
        let stars = ((u32::from(rating) + 10) / 20).clamp(1, 5);
        if let Some(count) = usize::try_from(stars - 1)
            .ok()
            .and_then(|index| counts.get_mut(index))
        {
            *count += 1;
        }
    }
    let average =
        (total > 0).then(|| (f64::from(sum) / f64::from(total) / 20.0 * 10.0).round() / 10.0);
    RatingSummary {
        average,
        count: total,
        stars: (1..=5_u8)
            .rev()
            .map(|stars| {
                let count = counts[usize::from(stars - 1)];
                StarCount {
                    stars,
                    count,
                    share: if total > 0 {
                        f64::from(count) / f64::from(total)
                    } else {
                        0.0
                    },
                }
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{Subject, about, summary, write_url};

    const CAFE: Subject<'static> = Subject {
        id: "osm:node:10",
        name: "Café Estrela",
        lat: 38.71,
        lon: -9.16,
    };

    fn review(
        signature: &str,
        sub: &str,
        metadata: serde_json::Value,
        iat: i64,
    ) -> serde_json::Value {
        json!({
            "signature": signature,
            "payload": {
                "sub": sub,
                "rating": 80,
                "opinion": "Good coffee",
                "iat": iat,
                "metadata": metadata,
            },
        })
    }

    #[test]
    fn keeps_reviews_of_this_place_newest_first() {
        let kept = about(
            &CAFE,
            vec![
                review(
                    "a",
                    "geo:38.7101,-9.1601?q=Cafe%20Estrela&u=30",
                    json!({"nickname": "Rui"}),
                    1_700_000_000,
                ),
                review(
                    "b",
                    "geo:38.72,-9.17?q=Other",
                    json!({"osm_id": "node/10"}),
                    1_710_000_000,
                ),
                review(
                    "c",
                    "geo:38.7101,-9.1601?q=Cafe%20Estrela",
                    json!({"osm_id": "node/11"}),
                    1_720_000_000,
                ),
                review(
                    "d",
                    "geo:38.715,-9.16?q=Cafe%20Estrela",
                    json!({}),
                    1_730_000_000,
                ),
                review(
                    "e",
                    "geo:38.7101,-9.1601?q=Cafe%20Estrela",
                    json!({"license": "proprietary"}),
                    1_700_000_000,
                ),
                review(
                    "f",
                    "geo:38.7101,-9.1601?q=Cafe%20Estrela",
                    json!({"is_generated": true}),
                    1_700_000_000,
                ),
                review(
                    "a",
                    "geo:38.7101,-9.1601?q=Cafe%20Estrela",
                    json!({}),
                    1_700_000_000,
                ),
            ],
        );
        let signatures: Vec<&str> = kept
            .iter()
            .map(|review| review.signature.as_str())
            .collect();
        // b names the place's object; a has its name close by. c names another object, d is
        // too far, e and f aren't free or are generated, and the second a is a repeat.
        assert_eq!(signatures, ["b", "a"]);
        assert_eq!(kept[1].nickname.as_deref(), Some("Rui"));
        assert_eq!(kept[1].issued.as_deref(), Some("2023-11-14T22:13:20Z"));
        assert_eq!(kept[1].license, "CC-BY-4.0");
        assert_eq!(kept[1].url, "https://mangrove.reviews/list?signature=a");
        assert_eq!(kept[1].kid, None);
    }

    #[test]
    fn names_the_reviewer_by_public_key() {
        let mut with_key = review(
            "a",
            "geo:38.7101,-9.1601?q=Cafe%20Estrela",
            json!({}),
            1_700_000_000,
        );
        with_key["kid"] = json!("-----BEGIN PUBLIC KEY-----MFkw-----END PUBLIC KEY-----");
        let mut odd_key = review(
            "b",
            "geo:38.7101,-9.1601?q=Cafe%20Estrela",
            json!({}),
            1_700_000_000,
        );
        odd_key["kid"] = json!("not a key");
        let kept = about(&CAFE, vec![with_key, odd_key]);
        assert_eq!(
            kept[0].kid.as_deref(),
            Some("-----BEGIN PUBLIC KEY-----MFkw-----END PUBLIC KEY-----")
        );
        assert_eq!(kept[1].kid, None);
    }

    #[test]
    fn sums_ratings_up_as_stars() {
        let mut reviews = about(
            &CAFE,
            vec![review(
                "a",
                "geo:38.71,-9.16?q=Cafe%20Estrela",
                json!({}),
                1_700_000_000,
            )],
        );
        let mut low = reviews[0].clone();
        low.signature = "b".to_owned();
        low.rating = Some(20);
        reviews.push(low);
        let summary = summary(&reviews);
        assert_eq!(summary.average, Some(2.5));
        assert_eq!(summary.count, 2);
        assert_eq!(summary.stars[0].stars, 5);
        assert_eq!(summary.stars[1].count, 1, "80 is four stars");
        assert_eq!(summary.stars[4].count, 1, "20 is one star");
        assert_eq!(super::summary(&[]).average, None);
    }

    #[test]
    fn links_to_write_a_review_on_mangrove() {
        assert_eq!(
            write_url(&CAFE),
            "https://mangrove.reviews/search?sub=geo%3A38.710000%2C-9.160000%3Fq%3DCaf%25C3%25A9%2520Estrela%26u%3D30"
        );
    }
}
