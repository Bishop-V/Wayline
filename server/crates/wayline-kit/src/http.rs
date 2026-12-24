//! The shared outbound HTTP client.
//!
//! Every module that calls an outside service (a weather service, a geocoder, a routing engine)
//! goes through one [`Upstream`] per service. All upstreams share one connection pool, and each
//! has its own timeout, concurrency limit and circuit breaker from an [`UpstreamSettings`]
//! section in the module's settings. A service that hands its downloads to another host has a
//! second pool, which reaches public addresses only (`redirect.rs`).
//!
//! Privacy: requests carry Wayline's `User-Agent` and nothing from the visitor. There is no
//! cookie store, no `Referer` and no default header but the user agent, so a module has to add
//! anything else on purpose. Errors and metrics name the upstream and what went wrong, never the
//! URL, its query or a body.

use std::{
    fmt,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use bytes::{Bytes, BytesMut};
use reqwest::{
    Method, StatusCode,
    header::{HeaderMap, HeaderName, HeaderValue},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tokio::sync::Semaphore;
use wayline_model::ProblemKind;

use crate::{
    ApiProblem, Metrics, Validate,
    redirect::{self, Elsewhere},
};

/// The `User-Agent` sent with every outbound request.
pub const USER_AGENT: &str = concat!(
    "Wayline/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/Bishop-V/Wayline)"
);

/// Limits for one upstream service, for a module to embed in its own settings, usually as
/// `#[serde(default)] pub http: UpstreamSettings` (the `[modules.<name>.http]` table).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct UpstreamSettings {
    /// How long one call may take, waiting for a free slot included, in milliseconds. A call
    /// that runs out of time while still waiting for a slot doesn't count towards the breaker.
    pub timeout_ms: u64,
    /// Calls to this service that may be open at once. Further calls wait for a slot.
    pub max_concurrent: u32,
    /// Failures in a row (timeouts, connection errors, 5xx and 429 answers) that open the
    /// breaker. While it is open, calls fail at once without reaching the service.
    pub breaker_failures: u32,
    /// How long the breaker stays open before one trial call is let through, in seconds.
    pub breaker_cooldown_secs: u64,
    /// The largest answer body accepted, in bytes. Larger answers are refused.
    pub max_body_bytes: u64,
}

impl Default for UpstreamSettings {
    fn default() -> Self {
        Self {
            timeout_ms: 5_000,
            max_concurrent: 8,
            breaker_failures: 5,
            breaker_cooldown_secs: 30,
            max_body_bytes: 4 * 1024 * 1024,
        }
    }
}

impl Validate for UpstreamSettings {
    fn validate(&self) -> Result<(), String> {
        if !(100..=120_000).contains(&self.timeout_ms) {
            return Err("`http.timeout_ms` must be between 100 and 120000".to_owned());
        }
        if !(1..=1024).contains(&self.max_concurrent) {
            return Err("`http.max_concurrent` must be between 1 and 1024".to_owned());
        }
        if !(1..=1000).contains(&self.breaker_failures) {
            return Err("`http.breaker_failures` must be between 1 and 1000".to_owned());
        }
        if !(1..=3600).contains(&self.breaker_cooldown_secs) {
            return Err("`http.breaker_cooldown_secs` must be between 1 and 3600".to_owned());
        }
        if !(1..=64 * 1024 * 1024).contains(&self.max_body_bytes) {
            return Err("`http.max_body_bytes` must be between 1 and 67108864".to_owned());
        }
        Ok(())
    }
}

/// Puts rustls's *ring* provider in place for the whole program, if none is yet.
///
/// rustls marks *ring* deprecated because it has no post-quantum key exchange. Its only other
/// provider, aws-lc, carries the OpenSSL licence, which `deny.toml` doesn't allow in a
/// GPL-3.0-or-later program, so *ring* it is until that changes.
#[allow(deprecated)]
pub(crate) fn install_tls_provider() {
    // Another part of the program may have installed one already; either way, one is in place.
    let _ = rustls::crypto::ring::default_provider().install_default();
}

/// A client that is built on first use.
type Slot = Arc<Mutex<Option<reqwest::Client>>>;

/// The one connection pool every upstream shares, and the one for redirects to other hosts.
/// Built on first use, so hosts whose modules make no outbound calls never set up TLS.
#[derive(Debug, Clone, Default)]
pub(crate) struct HttpClient {
    client: Slot,
    elsewhere: Slot,
}

impl HttpClient {
    pub(crate) fn get(&self) -> anyhow::Result<reqwest::Client> {
        build_once(&self.client, |builder| {
            builder.redirect(same_host_redirects())
        })
    }

    /// The client for the hosts that redirects lead to.
    pub(crate) fn elsewhere(&self) -> anyhow::Result<reqwest::Client> {
        build_once(&self.elsewhere, redirect::public_only)
    }
}

fn build_once(
    slot: &Slot,
    set_up: impl FnOnce(reqwest::ClientBuilder) -> reqwest::ClientBuilder,
) -> anyhow::Result<reqwest::Client> {
    let mut slot = slot.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(client) = slot.as_ref() {
        return Ok(client.clone());
    }
    let client = set_up(client_builder()).build().map_err(|error| {
        anyhow::anyhow!(
            "can't set up the outbound HTTP client: {}",
            error.without_url()
        )
    })?;
    *slot = Some(client.clone());
    Ok(client)
}

/// What every outbound client has in common.
pub(crate) fn client_builder() -> reqwest::ClientBuilder {
    install_tls_provider();
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .referer(false)
        .connect_timeout(Duration::from_secs(5))
        .pool_idle_timeout(Duration::from_secs(60))
}

/// Follows up to three redirects, and only on the host the call was sent to, so a header a
/// module sets for one service (an API key, say) never goes to another.
pub(crate) fn same_host_redirects() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        let first = attempt.previous().first().map(|url| {
            (
                url.scheme().to_owned(),
                url.host_str().map(str::to_owned),
                url.port_or_known_default(),
            )
        });
        let next = attempt.url();
        let same = first.is_some_and(|(scheme, host, port)| {
            scheme == next.scheme()
                && host.as_deref() == next.host_str()
                && port == next.port_or_known_default()
        });
        if attempt.previous().len() > 3 {
            attempt.error("too many redirects")
        } else if same {
            attempt.follow()
        } else {
            attempt.stop()
        }
    })
}

/// One outside service, as a module sees it. Cheap to clone; clones share the limits.
#[derive(Clone)]
pub struct Upstream {
    inner: Arc<Inner>,
}

struct Inner {
    name: &'static str,
    client: reqwest::Client,
    /// How to go on to another host, for a service whose redirects may lead to one.
    elsewhere: Option<Elsewhere>,
    settings: UpstreamSettings,
    slots: Semaphore,
    breaker: Mutex<Breaker>,
    metrics: Arc<Metrics>,
}

impl fmt::Debug for Upstream {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Upstream")
            .field("name", &self.inner.name)
            .field("settings", &self.inner.settings)
            .finish_non_exhaustive()
    }
}

impl Upstream {
    pub(crate) fn new(
        name: &'static str,
        client: reqwest::Client,
        elsewhere: Option<Elsewhere>,
        settings: &UpstreamSettings,
        metrics: Arc<Metrics>,
    ) -> Self {
        let slots = usize::try_from(settings.max_concurrent).unwrap_or(1).max(1);
        Self {
            inner: Arc::new(Inner {
                name,
                client,
                elsewhere,
                settings: settings.clone(),
                slots: Semaphore::new(slots),
                breaker: Mutex::new(Breaker::Closed { failures: 0 }),
                metrics,
            }),
        }
    }

    /// The name used in metrics: `weather`, `valhalla`.
    pub fn name(&self) -> &'static str {
        self.inner.name
    }

    /// Starts a `GET` request.
    pub fn get(&self, url: &str) -> UpstreamRequest {
        self.request(Method::GET, url)
    }

    /// Starts a `POST` request.
    pub fn post(&self, url: &str) -> UpstreamRequest {
        self.request(Method::POST, url)
    }

    /// Starts a request with any method.
    pub fn request(&self, method: Method, url: &str) -> UpstreamRequest {
        UpstreamRequest {
            upstream: self.clone(),
            builder: self.inner.client.request(method, url),
        }
    }

    fn admit(&self) -> Result<Admission, UpstreamError> {
        let mut breaker = self
            .inner
            .breaker
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        match *breaker {
            Breaker::Closed { .. } => Ok(Admission::Normal),
            Breaker::Open { until } if Instant::now() >= until => {
                *breaker = Breaker::Trial;
                Ok(Admission::Trial)
            }
            Breaker::Open { .. } | Breaker::Trial => Err(UpstreamError::BreakerOpen),
        }
    }

    fn settle(&self, admission: Admission, failed: bool) {
        let mut breaker = self
            .inner
            .breaker
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let open = || Breaker::Open {
            until: Instant::now() + Duration::from_secs(self.inner.settings.breaker_cooldown_secs),
        };
        let next = match (*breaker, failed) {
            (_, false) => Breaker::Closed { failures: 0 },
            (Breaker::Trial, true) if admission == Admission::Trial => open(),
            (Breaker::Closed { failures }, true) => {
                let failures = failures.saturating_add(1);
                if failures >= self.inner.settings.breaker_failures {
                    open()
                } else {
                    Breaker::Closed { failures }
                }
            }
            // Already open, or a trial is running and this was an older call: leave it be.
            (state, true) => state,
        };
        if matches!(next, Breaker::Open { .. }) && !matches!(*breaker, Breaker::Open { .. }) {
            self.inner.metrics.record_breaker_open(self.inner.name);
        }
        *breaker = next;
    }

    /// A trial call that ended without telling us anything about the service (it timed out
    /// waiting for a free slot): the next call may try again straight away.
    fn withdraw_trial(&self) {
        let mut breaker = self
            .inner
            .breaker
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if *breaker == Breaker::Trial {
            *breaker = Breaker::Open {
                until: Instant::now(),
            };
        }
    }

    async fn exchange(
        &self,
        builder: reqwest::RequestBuilder,
    ) -> Result<UpstreamResponse, UpstreamError> {
        let mut response = match &self.inner.elsewhere {
            Some(elsewhere) => elsewhere.send(&self.inner.client, builder).await?,
            None => builder.send().await.map_err(UpstreamError::from_reqwest)?,
        };
        let status = response.status();
        let headers = std::mem::take(response.headers_mut());
        let limit = usize::try_from(self.inner.settings.max_body_bytes).unwrap_or(usize::MAX);
        if response
            .content_length()
            .and_then(|length| usize::try_from(length).ok())
            .is_some_and(|length| length > limit)
        {
            return Err(UpstreamError::TooLarge);
        }
        let mut body = BytesMut::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(UpstreamError::from_reqwest)?
        {
            if body.len().saturating_add(chunk.len()) > limit {
                return Err(UpstreamError::TooLarge);
            }
            body.extend_from_slice(&chunk);
        }
        Ok(UpstreamResponse {
            status,
            headers,
            body: body.freeze(),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Breaker {
    Closed { failures: u32 },
    Open { until: Instant },
    Trial,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Admission {
    Normal,
    Trial,
}

/// A call the breaker let through. It must be settled; if the caller drops the call first (a
/// visitor who disconnects, an outer timeout), a trial call counts as a failure, so the
/// breaker opens again rather than staying in its trial forever.
struct Admitted<'a> {
    upstream: &'a Upstream,
    admission: Admission,
    settled: bool,
}

impl Admitted<'_> {
    fn settle(mut self, failed: bool) {
        self.settled = true;
        self.upstream.settle(self.admission, failed);
    }

    fn withdraw(mut self) {
        self.settled = true;
        if self.admission == Admission::Trial {
            self.upstream.withdraw_trial();
        }
    }
}

impl Drop for Admitted<'_> {
    fn drop(&mut self) {
        if !self.settled && self.admission == Admission::Trial {
            self.upstream.settle(Admission::Trial, true);
        }
    }
}

/// A request being built for one upstream. Nothing is sent until [`UpstreamRequest::send`].
pub struct UpstreamRequest {
    upstream: Upstream,
    builder: reqwest::RequestBuilder,
}

impl fmt::Debug for UpstreamRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("UpstreamRequest")
            .field("upstream", &self.upstream.inner.name)
            .finish_non_exhaustive()
    }
}

impl UpstreamRequest {
    /// Adds query parameters.
    pub fn query<T: Serialize + ?Sized>(self, query: &T) -> Self {
        Self {
            builder: self.builder.query(query),
            ..self
        }
    }

    /// Sends a JSON body.
    pub fn json<T: Serialize + ?Sized>(self, body: &T) -> Self {
        Self {
            builder: self.builder.json(body),
            ..self
        }
    }

    /// Sends a form body.
    pub fn form<T: Serialize + ?Sized>(self, body: &T) -> Self {
        Self {
            builder: self.builder.form(body),
            ..self
        }
    }

    /// Adds one header. Never pass on a header the visitor sent.
    pub fn header(self, name: HeaderName, value: HeaderValue) -> Self {
        Self {
            builder: self.builder.header(name, value),
            ..self
        }
    }

    /// Sends the request and reads the whole answer, within the upstream's timeout and limits.
    ///
    /// Any status comes back as `Ok`; use [`UpstreamResponse::ok`] to treat a non-success status
    /// as an error. Timeouts, connection errors, 5xx and 429 answers count towards the breaker.
    pub async fn send(self) -> Result<UpstreamResponse, UpstreamError> {
        let upstream = self.upstream;
        let name = upstream.inner.name;
        let admitted = match upstream.admit() {
            Ok(admission) => Admitted {
                upstream: &upstream,
                admission,
                settled: false,
            },
            Err(error) => {
                upstream
                    .inner
                    .metrics
                    .record_upstream(name, error.outcome());
                return Err(error);
            }
        };
        let deadline =
            tokio::time::Instant::now() + Duration::from_millis(upstream.inner.settings.timeout_ms);
        // Waiting for a slot says nothing about the service, only that this server is busy
        // with it, so running out of time here doesn't count towards the breaker.
        let Ok(slot) = tokio::time::timeout_at(deadline, upstream.inner.slots.acquire()).await
        else {
            admitted.withdraw();
            upstream
                .inner
                .metrics
                .record_upstream(name, UpstreamOutcome::Timeout);
            return Err(UpstreamError::Timeout);
        };
        let result = match slot {
            Ok(_slot) => tokio::time::timeout_at(deadline, upstream.exchange(self.builder))
                .await
                .unwrap_or(Err(UpstreamError::Timeout)),
            Err(_) => Err(UpstreamError::Request),
        };
        let failed = match &result {
            Ok(response) => {
                response.status.is_server_error()
                    || response.status == StatusCode::TOO_MANY_REQUESTS
            }
            Err(error) => error.counts_as_failure(),
        };
        admitted.settle(failed);
        let outcome = match &result {
            Ok(_) if failed => UpstreamOutcome::Failure,
            Ok(_) => UpstreamOutcome::Ok,
            Err(error) => error.outcome(),
        };
        upstream.inner.metrics.record_upstream(name, outcome);
        result
    }
}

/// A whole answer from an upstream.
#[derive(Debug, Clone)]
pub struct UpstreamResponse {
    status: StatusCode,
    headers: HeaderMap,
    body: Bytes,
}

impl UpstreamResponse {
    /// The answer's status.
    pub fn status(&self) -> StatusCode {
        self.status
    }

    /// The answer's headers.
    pub fn headers(&self) -> &HeaderMap {
        &self.headers
    }

    /// The answer's body.
    pub fn body(&self) -> &Bytes {
        &self.body
    }

    /// This answer if its status is a success, otherwise [`UpstreamError::Status`].
    pub fn ok(self) -> Result<Self, UpstreamError> {
        if self.status.is_success() {
            Ok(self)
        } else {
            Err(UpstreamError::Status(self.status.as_u16()))
        }
    }

    /// The body read as JSON.
    pub fn json<T: DeserializeOwned>(&self) -> Result<T, UpstreamError> {
        serde_json::from_slice(&self.body).map_err(|_| UpstreamError::Decode)
    }
}

/// Why a call to an upstream failed. Holds no URL, query or body, so it is safe to log.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpstreamError {
    /// The breaker is open after repeated failures; the service wasn't called.
    BreakerOpen,
    /// No answer within the timeout.
    Timeout,
    /// The connection failed.
    Connect,
    /// The request couldn't be built or sent, or the answer broke off.
    Request,
    /// The service redirected somewhere this server doesn't go: an address without https, one
    /// that isn't public, or too many in a row.
    Redirect,
    /// The service answered with this non-success status.
    Status(u16),
    /// The answer was larger than `max_body_bytes`.
    TooLarge,
    /// The answer wasn't what the module expected.
    Decode,
}

impl UpstreamError {
    pub(crate) fn from_reqwest(error: reqwest::Error) -> Self {
        if error.is_timeout() {
            Self::Timeout
        } else if redirect::was_not_public(&error) {
            Self::Redirect
        } else if error.is_connect() {
            Self::Connect
        } else {
            Self::Request
        }
    }

    fn counts_as_failure(self) -> bool {
        matches!(self, Self::Timeout | Self::Connect | Self::Request)
    }

    fn outcome(self) -> UpstreamOutcome {
        match self {
            Self::BreakerOpen => UpstreamOutcome::Rejected,
            Self::Timeout => UpstreamOutcome::Timeout,
            Self::Connect
            | Self::Request
            | Self::Redirect
            | Self::Status(_)
            | Self::TooLarge
            | Self::Decode => UpstreamOutcome::Failure,
        }
    }
}

impl fmt::Display for UpstreamError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::BreakerOpen => f.write_str("the upstream failed repeatedly, so it is paused"),
            Self::Timeout => f.write_str("the upstream didn't answer in time"),
            Self::Connect => f.write_str("couldn't connect to the upstream"),
            Self::Request => f.write_str("the upstream request failed"),
            Self::Redirect => {
                f.write_str("the upstream redirected to an address this server doesn't follow")
            }
            Self::Status(status) => write!(f, "the upstream answered with status {status}"),
            Self::TooLarge => f.write_str("the upstream answer was too large"),
            Self::Decode => f.write_str("the upstream answer couldn't be read"),
        }
    }
}

impl std::error::Error for UpstreamError {}

impl From<UpstreamError> for ApiProblem {
    fn from(_: UpstreamError) -> Self {
        Self::from(ProblemKind::UpstreamUnavailable)
    }
}

/// How one call to an upstream ended, as counted in metrics.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum UpstreamOutcome {
    /// An answer that isn't a failure (4xx answers other than 429 included).
    Ok,
    /// A connection error, a 5xx or 429 answer, or an answer too large to accept.
    Failure,
    /// No answer in time.
    Timeout,
    /// Not sent, because the breaker was open.
    Rejected,
}

impl UpstreamOutcome {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Failure => "failure",
            Self::Timeout => "timeout",
            Self::Rejected => "rejected",
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{
            Arc, Mutex, PoisonError,
            atomic::{AtomicUsize, Ordering},
        },
        time::Duration,
    };

    use axum::{
        Router,
        extract::State,
        http::{HeaderMap, StatusCode},
        response::Redirect,
        routing::get,
    };
    use tokio::net::TcpListener;

    use super::{USER_AGENT, Upstream, UpstreamError, UpstreamSettings};
    use crate::{Metrics, Validate};

    #[derive(Clone, Default)]
    struct Fake {
        calls: Arc<AtomicUsize>,
        open: Arc<AtomicUsize>,
        most_open: Arc<AtomicUsize>,
        status: Arc<Mutex<u16>>,
        headers: Arc<Mutex<Vec<HeaderMap>>>,
        away: Arc<Mutex<String>>,
    }

    async fn ok(State(fake): State<Fake>, headers: HeaderMap) -> (StatusCode, &'static str) {
        fake.calls.fetch_add(1, Ordering::SeqCst);
        fake.headers
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(headers);
        let status = *fake.status.lock().unwrap_or_else(PoisonError::into_inner);
        (
            StatusCode::from_u16(status).unwrap_or(StatusCode::OK),
            "{\"answer\":42}",
        )
    }

    async fn slow(State(fake): State<Fake>) -> &'static str {
        let now = fake.open.fetch_add(1, Ordering::SeqCst) + 1;
        fake.most_open.fetch_max(now, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(150)).await;
        fake.open.fetch_sub(1, Ordering::SeqCst);
        "done"
    }

    async fn same_host() -> Redirect {
        Redirect::temporary("/ok")
    }

    async fn other_host(State(fake): State<Fake>) -> Redirect {
        let away = fake
            .away
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        Redirect::temporary(&away)
    }

    async fn big() -> String {
        "x".repeat(4096)
    }

    async fn fake_upstream() -> (String, Fake) {
        let fake = Fake {
            status: Arc::new(Mutex::new(200)),
            ..Fake::default()
        };
        let app = Router::new()
            .route("/ok", get(ok))
            .route("/slow", get(slow))
            .route("/big", get(big))
            .route("/same-host", get(same_host))
            .route("/other-host", get(other_host))
            .with_state(fake.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let address = listener.local_addr().expect("address");
        // The same server under another name, so following it would still be counted.
        *fake.away.lock().unwrap_or_else(PoisonError::into_inner) =
            format!("http://localhost:{}/ok", address.port());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), fake)
    }

    fn upstream(settings: UpstreamSettings) -> (Upstream, Arc<Metrics>) {
        super::install_tls_provider();
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .referer(false)
            .redirect(super::same_host_redirects())
            .no_proxy()
            .build()
            .expect("client");
        let metrics = Arc::new(Metrics::default());
        (
            Upstream::new("fake", client, None, &settings, Arc::clone(&metrics)),
            metrics,
        )
    }

    #[test]
    fn defaults_are_valid_and_ranges_are_checked() {
        assert_eq!(UpstreamSettings::default().validate(), Ok(()));
        let zero = UpstreamSettings {
            max_concurrent: 0,
            ..UpstreamSettings::default()
        };
        assert!(
            zero.validate()
                .is_err_and(|error| error.contains("max_concurrent"))
        );
        let parsed: Result<UpstreamSettings, _> = toml::from_str("timeout = 5");
        assert!(parsed.is_err(), "unknown keys are refused");
    }

    #[tokio::test]
    async fn sends_the_user_agent_and_nothing_from_the_visitor() {
        let (base, fake) = fake_upstream().await;
        let (upstream, metrics) = upstream(UpstreamSettings::default());
        let answer = upstream
            .get(&format!("{base}/ok"))
            .query(&[("lat", "12.3456")])
            .send()
            .await
            .expect("answer")
            .ok()
            .expect("success");
        let value: serde_json::Value = answer.json().expect("json");
        assert_eq!(value["answer"], 42);

        let headers = fake.headers.lock().unwrap_or_else(PoisonError::into_inner);
        let sent = headers.first().expect("one call");
        assert_eq!(
            sent.get("user-agent").and_then(|value| value.to_str().ok()),
            Some(USER_AGENT)
        );
        for name in [
            "cookie",
            "referer",
            "x-forwarded-for",
            "forwarded",
            "x-real-ip",
            "authorization",
            "origin",
        ] {
            assert!(sent.get(name).is_none(), "{name} must not be sent");
        }
        let text = metrics.render();
        assert!(
            text.contains("wayline_upstream_requests_total{upstream=\"fake\",outcome=\"ok\"} 1")
        );
        assert!(!text.contains("12.3456"));
    }

    #[tokio::test]
    async fn gives_up_after_the_timeout() {
        let (base, _fake) = fake_upstream().await;
        let (upstream, metrics) = upstream(UpstreamSettings {
            timeout_ms: 100,
            ..UpstreamSettings::default()
        });
        let error = upstream
            .get(&format!("{base}/slow"))
            .send()
            .await
            .expect_err("too slow");
        assert_eq!(error, UpstreamError::Timeout);
        assert!(metrics.render().contains("outcome=\"timeout\"} 1"));
    }

    #[tokio::test]
    async fn keeps_to_the_concurrency_limit() {
        let (base, fake) = fake_upstream().await;
        let (upstream, _metrics) = upstream(UpstreamSettings {
            max_concurrent: 2,
            ..UpstreamSettings::default()
        });
        let calls = (0..6).map(|_| {
            let upstream = upstream.clone();
            let url = format!("{base}/slow");
            tokio::spawn(async move { upstream.get(&url).send().await })
        });
        let calls: Vec<_> = calls.collect();
        for call in calls {
            assert!(call.await.expect("joined").is_ok());
        }
        assert_eq!(fake.most_open.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn refuses_answers_over_the_size_limit() {
        let (base, _fake) = fake_upstream().await;
        let (upstream, _metrics) = upstream(UpstreamSettings {
            max_body_bytes: 1024,
            ..UpstreamSettings::default()
        });
        let error = upstream
            .get(&format!("{base}/big"))
            .send()
            .await
            .expect_err("too big");
        assert_eq!(error, UpstreamError::TooLarge);
    }

    #[tokio::test]
    async fn breaker_opens_after_failures_and_closes_after_a_good_trial() {
        let (base, fake) = fake_upstream().await;
        let (upstream, metrics) = upstream(UpstreamSettings {
            breaker_failures: 3,
            breaker_cooldown_secs: 1,
            ..UpstreamSettings::default()
        });
        let url = format!("{base}/ok");
        *fake.status.lock().unwrap_or_else(PoisonError::into_inner) = 503;
        for _ in 0..3 {
            let answer = upstream.get(&url).send().await.expect("answered");
            assert_eq!(answer.status().as_u16(), 503);
        }
        assert_eq!(
            upstream.get(&url).send().await.expect_err("open"),
            UpstreamError::BreakerOpen
        );
        assert_eq!(
            fake.calls.load(Ordering::SeqCst),
            3,
            "open breaker sends nothing"
        );
        let text = metrics.render();
        assert!(text.contains("wayline_upstream_breaker_opened_total{upstream=\"fake\"} 1"));
        assert!(text.contains("outcome=\"rejected\"} 1"));

        // After the cool-down a failing trial opens it again.
        tokio::time::sleep(Duration::from_millis(1100)).await;
        assert!(upstream.get(&url).send().await.is_ok());
        assert_eq!(
            upstream.get(&url).send().await.expect_err("open again"),
            UpstreamError::BreakerOpen
        );

        // After the next cool-down a good trial closes it.
        *fake.status.lock().unwrap_or_else(PoisonError::into_inner) = 200;
        tokio::time::sleep(Duration::from_millis(1100)).await;
        assert!(upstream.get(&url).send().await.is_ok());
        assert!(upstream.get(&url).send().await.is_ok());
        assert_eq!(fake.calls.load(Ordering::SeqCst), 6);
    }

    #[tokio::test]
    async fn a_dropped_trial_call_opens_the_breaker_again_instead_of_sticking() {
        let (base, fake) = fake_upstream().await;
        let (upstream, _metrics) = upstream(UpstreamSettings {
            breaker_failures: 1,
            breaker_cooldown_secs: 1,
            ..UpstreamSettings::default()
        });
        *fake.status.lock().unwrap_or_else(PoisonError::into_inner) = 503;
        assert!(upstream.get(&format!("{base}/ok")).send().await.is_ok());
        tokio::time::sleep(Duration::from_millis(1100)).await;

        // The trial call is dropped half way, as when a visitor disconnects.
        let trial = upstream.get(&format!("{base}/slow")).send();
        assert!(
            tokio::time::timeout(Duration::from_millis(30), trial)
                .await
                .is_err()
        );
        assert_eq!(
            upstream
                .get(&format!("{base}/ok"))
                .send()
                .await
                .expect_err("open again"),
            UpstreamError::BreakerOpen
        );

        // After the next cool-down a trial goes through and closes it.
        *fake.status.lock().unwrap_or_else(PoisonError::into_inner) = 200;
        tokio::time::sleep(Duration::from_millis(1100)).await;
        assert!(upstream.get(&format!("{base}/ok")).send().await.is_ok());
        assert!(upstream.get(&format!("{base}/ok")).send().await.is_ok());
    }

    #[tokio::test]
    async fn waiting_too_long_for_a_slot_does_not_open_the_breaker() {
        let (base, fake) = fake_upstream().await;
        let (upstream, metrics) = upstream(UpstreamSettings {
            timeout_ms: 100,
            max_concurrent: 1,
            breaker_failures: 1,
            ..UpstreamSettings::default()
        });
        let held = upstream.inner.slots.acquire().await.expect("slot");
        let error = upstream
            .get(&format!("{base}/ok"))
            .send()
            .await
            .expect_err("no free slot");
        assert_eq!(error, UpstreamError::Timeout);
        assert!(metrics.render().contains("outcome=\"timeout\"} 1"));
        drop(held);
        assert!(upstream.get(&format!("{base}/ok")).send().await.is_ok());
        assert_eq!(fake.calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn follows_redirects_only_on_the_same_host() {
        let (base, fake) = fake_upstream().await;
        let (upstream, _metrics) = upstream(UpstreamSettings::default());
        let same = upstream
            .get(&format!("{base}/same-host"))
            .send()
            .await
            .expect("answer");
        assert_eq!(same.status(), StatusCode::OK);
        assert_eq!(fake.calls.load(Ordering::SeqCst), 1);

        let other = upstream
            .get(&format!("{base}/other-host"))
            .send()
            .await
            .expect("answer");
        assert_eq!(other.status(), StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(fake.calls.load(Ordering::SeqCst), 1, "not followed");
    }

    #[tokio::test]
    async fn connection_errors_count_and_say_nothing_private() {
        let (upstream, _metrics) = upstream(UpstreamSettings::default());
        // A port nothing listens on.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("address");
        drop(listener);
        let error = upstream
            .get(&format!("http://{address}/x?lat=12.3456"))
            .send()
            .await
            .expect_err("nothing there");
        assert_eq!(error, UpstreamError::Connect);
        assert!(!format!("{error} {error:?}").contains("12.3456"));
    }
}
