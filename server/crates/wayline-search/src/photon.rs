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
use tokio::sync::OnceCell;
use wayline_kit::Upstream;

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
        let answer = cell
            .get_or_init(|| async { self.ask(query).await })
            .await
            .clone();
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

#[cfg(test)]
mod tests {
    use super::*;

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
}
