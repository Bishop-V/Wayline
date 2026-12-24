# wayline-kit

Shared plumbing for the server's modules. Layer 1: it may depend only on `wayline-model`, and modules depend on it instead of on each other. It holds no feature logic.

## Endpoints

None.

## Where things are

- `lib.rs`: the public list of types
- `module.rs`: the `Module` trait every feature area implements, with `Readiness`, `BackgroundTask`, `Release` and `Shared`
- `settings.rs`: `Settings`, the whole `wayline.toml`, which refuses unknown keys and invalid values; `take_module` gives a module its own section
- `problem.rs`: `ApiProblem`, a catalogue problem as an HTTP response
- `rate_limit.rs`: per-visitor limits over one-minute windows, grouped by IPv6 /64 network and keyed by a keyed hash that is replaced daily
- `http.rs`: the shared outbound HTTP client: `Upstream`, one per outside service, with its own timeout, concurrency limit, circuit breaker and body size limit from `UpstreamSettings`
- `redirect.rs`: following a redirect to another public host, for the services that need it
- `cache.rs`: `Cache`, a small in-memory cache with an expiry per entry and a cap on entries, for answers from outside services
- `metrics.rs`: request counts and durations by route template and status class, and outbound calls by upstream and outcome, as Prometheus text
- `links.rs`: what one module may ask of another: `AlertSource` (live, for transit's boards) and `BoardSource` (transit, for live connections)
- `private.rs`: `Private<T>`, which prints `[private]` in logs, so search text, coordinates and IDs never reach them
- `visitor.rs`: `Visitor`, the address a request came from, which the server puts in every request for modules with limits of their own

## Depends on

`wayline-model`, axum, reqwest (with rustls and its *ring* provider, so no OpenSSL or aws-lc), tokio, serde and toml.

## Calling an outside service

Every call to a service outside the server goes through an `Upstream` from `Shared`, never through a client of its own, so all of them share one connection pool and the same privacy rules.

```rust
#[derive(Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub base_url: String,
    pub http: UpstreamSettings, // the [modules.<name>.http] table
}

// In Module::build: one upstream per service, kept for the module's life.
let weather = shared.upstream("weather", &config.http)?;

// In a handler:
let answer = weather
    .get(&format!("{}/forecast", config.base_url))
    .query(&[("lat", lat), ("lon", lon)])
    .send()
    .await?   // UpstreamError turns into a 503 upstream-unavailable problem
    .ok()?;   // a non-success status becomes an error too
let forecast: Forecast = answer.json()?;
```

- **Limits:** `timeout_ms` covers waiting for a free slot and reading the whole answer; a call that runs out of time while still waiting for a slot doesn't count towards the breaker. Redirects are followed (up to three) only on the host the call went to, so a header set for one service never reaches another; any other redirect comes back as the answer. `max_concurrent` calls run at once and the rest wait. After `breaker_failures` failures in a row (timeouts, connection errors, 5xx and 429 answers) the breaker opens and calls fail at once for `breaker_cooldown_secs`; then one trial call goes through, and a good answer closes it. A trial call the caller drops before it ends (a visitor who disconnects) counts as a failure, so the breaker opens again instead of waiting on it. Answers over `max_body_bytes` are refused. A module's `Validate` should call `self.http.validate()`.
- **Downloads on another host:** a service that redirects its files to file storage, as open data sites do, gets its upstream from `shared.redirecting_upstream` instead. A `GET` then follows up to five redirects, from https to https and to public addresses only, checked when the host name is looked up. The other hosts get none of the module's headers but `Accept`, `If-None-Match` and `If-Modified-Since`. A redirect it doesn't follow is `UpstreamError::Redirect`.
- **Privacy:** every request carries `User-Agent: Wayline/<version> (+https://github.com/Bishop-V/Wayline)` and nothing else by default: no cookies, no `Referer`, no visitor headers. Never pass on a header the visitor sent. `UpstreamError` holds no URL, query or body, so it is safe to log. Round coordinates before they leave the server when the service doesn't need them exact.
- **Metrics:** `wayline_upstream_requests_total{upstream, outcome}` with outcomes `ok`, `failure`, `timeout` and `rejected` (breaker open), and `wayline_upstream_breaker_opened_total{upstream}`. They land in the server's `/metrics` when the server builds `Shared::with_metrics` with its own `Metrics`.
- **Tests:** point the module at a local axum fake upstream or recorded answers. CI never calls the real service.

## Settings

Defines the `[server]` section, and `UpstreamSettings` for modules to embed as their `http` table. See [`server/config/wayline.example.toml`](../../config/wayline.example.toml).

## Tests

`cargo test -p wayline-kit`

## Common changes

- [Extending the server](../../../docs/backend/extending.md) lists the extension points that live here.
- A new server setting goes in `ServerSettings` with a default, a check in `validate` if it has a range, and a line in the example file.
