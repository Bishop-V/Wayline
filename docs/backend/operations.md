# Running and checking it

## Contents

- [Deployment](#deployment)
- [Observability without personal data](#observability-without-personal-data)
- [Privacy rules](#privacy-rules)
- [Performance budgets](#performance-budgets)
- [Stability rules](#stability-rules)
- [Testing](#testing)
- [Continuous integration](#continuous-integration)
- [Releases](#releases)

## Deployment

- **One binary, one NixOS module.** `nix/package.nix` builds `wayline-server` and `wayline-build`. `nix/module.nix` provides `services.wayline`, which writes the configuration, runs the server as a locked-down systemd service (dynamic user, read-only data, no new privileges, private temp, a memory limit), and adds the Caddy routes. Valhalla and MOTIS keep their own services.
- **PostgreSQL with PostGIS** comes from NixOS's own `services.postgresql`, set up by the Wayline module: listening on the local socket only, the server's own role with peer authentication and no password, modest memory settings, and statement logging off so no query or position reaches the database's logs. Major-version upgrades follow [Moving a server](../migration.md) when they come.
- **Behind Caddy.** Caddy serves the web app, PMTiles and pack files, and forwards `/api/wayline/` to the server. During the port it also keeps today's paths ([port plan](port-plan.md#how-the-web-app-keeps-working-during-the-move)).
- **Data releases** live in `/srv/data/wayline/releases/<id>/` with a `current` link. Moving the link and sending the server `SIGHUP` (or waiting for it to notice) swaps releases with no restart.
- **Upgrades** are a new build and a restart. The server starts in under a few seconds because indexes are memory-mapped, and Caddy retries a request that arrives during the restart.
- **Builds elsewhere.** Data builds run on a bigger machine or in CI and are copied over as finished releases.
- **Backups.** A nightly dump of the `accounts` schema, the only data that can't be rebuilt. Release schemas are rebuilt from their release files.
- **Several regions later.** Each region runs the same binary with its own release. The coverage manifest names each region's API address. Accounts and sync live on one primary PostgreSQL, with read replicas where a region needs them.
- **Docker images** come second, for hosts without Nix.
- **[Moving a server](../migration.md)** gets the steps for each phase as it lands.

## Observability without personal data

The server has to be easy to watch and debug, without ever recording what someone searched for or where they are.

- **Logs** are structured JSON lines from `tracing`: time, level, request id, module, route template (`/places/{id}`, never the real ID), status, duration, and the error's catalogue type. Never query strings, bodies, coordinates, IDs from the path, visitor addresses or user agents.
- **The privacy wrapper.** Every value that could identify a person or a place they looked at is held in `Private<T>`. Its `Debug` and `Display` print `[private]`, and it has no `Serialize` for logs, so it can't be logged by accident, even by a contributor or agent who doesn't know the rule.
- **Metrics** in Prometheus format on a separate local port that Caddy doesn't expose: request counts and durations by route template and status class, upstream calls by adapter and outcome, circuit breaker state, cache hit rates, data release id, index sizes, memory, and live feed freshness. Labels are fixed values only, so the number of series stays small.
- **Traces** use the same spans as logs and can be exported with OpenTelemetry when a host turns it on. Spans record timings and outcomes, not arguments.
- **Health.** `/healthz` says the process is alive. `/readyz` says every enabled module is ready (data loaded, engines reachable), and lists which aren't.
- **Debugging a bad answer** uses the request id and a test request that reproduces it, not production logs. A debug mode that logs more exists only for local development, refuses to start on a public address, and says so on startup.
- **Dashboards and alerts** ship with the NixOS module as a small set of Prometheus rules: error rate, budget breaches, open circuit breakers, stale live feeds, a failed release swap.

## Privacy rules

These are part of the code, not just configuration:

- **No query logging**, enforced by the privacy wrapper and a test that runs requests through the server and checks that logs and metrics contain none of the query text, coordinates or IDs.
- **Rate limits without storing addresses.** In-memory counters keyed by a keyed hash of the visitor address, with the key rotated daily and never written to disk.
- **Nothing passed upstream that isn't needed.** Calls to Transitous, Photon, weather, air quality, Wikimedia and OpenStreetMap carry Wayline's `User-Agent` and contact, never the visitor's address, cookies or headers. Positions sent upstream are rounded first.
- **Location and saved places stay on the device** unless the person asks for something that needs them, or turns on sync.
- **Every upstream is optional.** A host with no outbound internet still renders, searches and routes inside its coverage.
- **Clear credits.** The API returns attribution, and clients show which server and sources answered, as [privacy and performance checks](../architecture.md#privacy-and-performance-checks) require.

## Performance budgets

Server time at the 95th percentile, measured on the live server class with the benchmark fixture in several cities. These are starting budgets to confirm in phase 0 and record with each release. A change that breaks a budget needs a reason in its pull request.

| Endpoint or measure | Budget |
| --- | --- |
| `/search/suggest` | 30 ms |
| `/search` with filters | 80 ms |
| `/reverse` | 20 ms |
| `/places/{id}` from the place store | 50 ms |
| `/places/{id}` reading OpenStreetMap live | 400 ms |
| `/routes`, including Valhalla | 500 ms |
| `/trips`, including MOTIS | 1 s |
| Live vehicle updates | within 5 s of the feed |
| `/meta`, `/coverage`, `/packs` | 5 ms (cached) |
| Server memory with regional data, without Valhalla and MOTIS | 300 MB resident |
| Start with a new release | under 5 s |
| Throughput on 2 cores | 200 search requests a second |

How the server stays fast:

- Indexes and place stores are memory-mapped, not loaded into the heap.
- Hot answers (`/meta`, `/coverage`, categories, frequent suggestions) are cached in memory with size limits.
- Responses are compressed and carry `ETag`, so clients and CDNs reuse them.
- Engine and upstream calls run concurrently where a request needs several, with a deadline for the whole request.
- `criterion` benchmarks for search and ranking run in CI on the fixture, and a recorded request mix is load-tested before each release.

## Stability rules

- **Timeouts everywhere:** an overall deadline per request, and a shorter one per outside call.
- **Circuit breakers** per engine and upstream. When one keeps failing, the server stops calling it for a while and answers `upstream-unavailable` at once instead of piling up requests.
- **Concurrency limits** per module and per adapter, so a slow engine can't use up the whole server.
- **Graceful degradation.** If the Photon fallback is down, search still answers from the local index and says the worldwide part was skipped. If live data is stale, departures show scheduled times and say so.
- **Panics don't crash the server.** The middleware catches them, answers 500 with the request id, and counts them.
- **Graceful shutdown.** On stop, the server finishes requests in flight, closes WebSockets with a reconnect hint, and stops background tasks.
- **Atomic release swaps** with verification first, and the previous release kept for rollback.
- **Configuration is checked on start**, and an invalid file stops the server with a message naming the setting.
- **Dependencies** are pinned with a committed `Cargo.lock`, a fixed Rust version in `rust-toolchain.toml`, and `cargo-deny` checking licences and security advisories. Dependency updates arrive as their own pull requests.
- **No `unsafe`** outside the bindings crate.

## Testing

| Kind | What it checks | Where |
| --- | --- | --- |
| Unit | Services, core logic, conversions | Each crate, `cargo test` |
| Snapshot | Every endpoint's JSON on the fixture area, with [insta](https://insta.rs/) | `wayline-server/tests/` |
| Property | Query parsing, ID parsing, polyline encoding never panic and round-trip | `proptest` in `wayline-core` and `wayline-model` |
| Contract | The committed spec matches the code; no breaking change inside v1; generated TypeScript, Kotlin and Swift clients compile | `cargo xtask spec`, `cargo xtask clients`, CI |
| Database | Queries and migrations against a real PostgreSQL with PostGIS, each test in a fresh database with `#[sqlx::test]` | Each crate that owns tables, `cargo xtask check`, CI |
| Engine fakes | Valhalla, MOTIS, Photon and other upstream answers recorded once and replayed | `server/fixtures/` |
| Search quality | Known queries with expected top results in several countries and scripts, with accents, misspellings, alternate names and categories. No fixture depends on one city | `cargo xtask search-quality` |
| Offline parity | The server and a pack give the same top results for the same queries | CI, from phase 5 |
| Privacy | Logs and metrics hold no query text, coordinates, IDs or addresses | `wayline-server/tests/privacy.rs` |
| Boundaries | Crates depend only on the layers below them | `cargo xtask check` |
| Comparison | New endpoints against the old paths they replace, during the port | `cargo xtask compare` |
| Load | A recorded request mix against the budgets | Before each release |
| Live engines | A tiny extract with real Valhalla and MOTIS | Nightly |

## Continuous integration

A server workflow runs when `server/`, `clients/`, `nix/` or `docs/backend/` change, beside today's web and Android jobs:

1. `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings`
2. `cargo test` for the workspace, against a PostgreSQL with PostGIS service
3. `cargo xtask check`: boundaries, spec matches code, breaking-change check, example config matches the config types, privacy test, links in `docs/backend/`
4. `cargo xtask clients`, and the web job's `npm run check` against the regenerated TypeScript types
5. `cargo deny check`
6. WebAssembly build of `wayline-core` (from phase 5)
7. `nix build` of the package
8. Benchmarks on the fixture, compared with `main`, reported on the pull request

## Releases

- The server follows semantic versioning, separate from the API version and the data release.
- Each release notes its API additions, new settings, migration steps and budget results.
- Data releases are versioned by date and source, and each server release says which release schema versions it reads.
- Database migrations run on start and only add within a release. Removing a column or table takes two releases: stop using it, then drop it.
