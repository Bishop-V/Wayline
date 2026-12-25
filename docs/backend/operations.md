# Running and checking it

## Contents

- [Deployment](#deployment)
- [Observability without personal data](#observability-without-personal-data)
- [Privacy rules](#privacy-rules)
- [Performance budgets](#performance-budgets)
- [Measured load and memory](#measured-load-and-memory)
- [Stability rules](#stability-rules)
- [Testing](#testing)
- [Continuous integration](#continuous-integration)
- [Releases](#releases)

## Deployment

- **One binary, one NixOS module.** The repository is a Nix flake. `nix/package.nix` builds the `wayline` program and `wayline-build`. It builds outside crates in a derivation of their own and runs no tests, which are the flake's `tests` check. `nix/module.nix` provides `services.wayline`, which writes the configuration from Nix and checks it at build time, runs the server as a locked-down systemd service (dynamic user, read-only system, no new privileges, private temp, an optional memory limit), and can add the Caddy site. `nix/test.nix` starts it in a NixOS virtual machine. How to use it is in [RUNNING.md](../../server/RUNNING.md#on-nixos). Valhalla and MOTIS keep their own services.
- **Behind Caddy.** Caddy serves the web app, PMTiles and pack files, and forwards `/api/wayline/` to the server. During the port it also keeps today's paths ([port plan](port-plan.md#how-the-web-app-keeps-working-during-the-move)).
- **Data releases** live in `/srv/data/wayline/releases/<id>/` with a `current` link. Moving the link and sending the server `SIGHUP` (or waiting for it to notice) swaps releases with no restart.
- **Upgrades** are a new release and a restart: on NixOS `nix flake update wayline` and `nixos-rebuild switch` ([releases](releases.md#updating-a-server)). The server updates its own database files when it starts. The server starts in under a few seconds because indexes are memory-mapped, and Caddy retries a request that arrives during the restart.
- **Builds as a separate job.** `wayline-build` runs as its own systemd job at low CPU and I/O priority, on the live host today, and writes a new release folder while the old one serves. When Wayline has a build machine, the same job runs there and copies finished releases over. CI builds only the small test area.
- **Several hosts.** The same binary runs on each host with its own roles and areas switched on, behind front doors that forward each path over a private WireGuard network. Accounts stay on one primary with continuous backups ([many small servers](many-servers.md)).
- **Docker images and downloads** come from each release, for hosts without Nix.
- **[Moving a server](../migration.md)** gets the steps for each phase as it lands.

## Observability without personal data

The server has to be easy to watch and debug, without ever recording what someone searched for or where they are.

- **Logs** are structured JSON lines from `tracing`: time, level, request id, module, route template (`/places/{id}`, never the real ID), status, duration, and the error's catalogue type. Never query strings, bodies, coordinates, IDs from the path, visitor addresses or user agents.
- **The privacy wrapper.** Every value that could identify a person or a place they looked at is held in `Private<T>`. Its `Debug` and `Display` print `[private]`, and it has no `Serialize` for logs, so it can't be logged by accident, even by a contributor or agent who doesn't know the rule.
- **Metrics** in Prometheus format on a separate local port that Caddy doesn't expose: request counts and durations by route template and status class, upstream calls by adapter and outcome, circuit breaker state, cache hit rates, data release id, index sizes, memory, and live feed freshness. Labels are fixed values only, so the number of series stays small.
- **Traces** use the same spans as logs and can be exported with OpenTelemetry when a host turns it on. Spans record timings and outcomes, not arguments.
- **Health.** `/healthz` says the process is alive. `/readyz` says every enabled module is ready (data loaded, engines reachable), and lists which aren't.
- **Debugging a bad answer** uses the request id and a test request that reproduces it, not production logs. A debug mode that logs more exists only for local development, refuses to start on a public address, and says so on startup.
- **Dashboards and alerts** (planned): the NixOS module will ship a small set of Prometheus rules: error rate, budget breaches, open circuit breakers, stale live feeds, a failed release swap.

## Privacy rules

These are part of the code, not just configuration:

- **No query logging**, enforced by the privacy wrapper and a test that runs requests through the server and checks that logs and metrics contain none of the query text, coordinates or IDs.
- **Rate limits without storing addresses.** In-memory counters keyed by a keyed hash of the visitor address, with the key rotated daily and never written to disk.
- **Nothing passed upstream that isn't needed.** Calls to Transitous, Photon, weather, air quality, Wikimedia and OpenStreetMap carry Wayline's `User-Agent` and contact, never the visitor's address, cookies or headers. Positions sent upstream are rounded first.
- **Searches stay on the server when they can.** Search, suggestions and "what's here" read the server's own index. Only a name search that the index can't answer, or whose matches there aren't called exactly that (including one still being typed), goes to the worldwide geocoder, as its words and a position rounded to about 11 km. Turning the fallback off (`photon_url = ""`) keeps every search on the server.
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
- `cargo xtask bench` times search, places in view and place pages on made-up data of a realistic size ([benchmarks](benchmarks.md)); run it before and after a change that could make the server faster or slower.

## Measured load and memory

22 Dec 2026, on a 4-core Intel Xeon at 2.1 GHz with 15 GB of memory: the release build serving the web app, a search index and a place store with the benchmark's 500,000 made-up places, its rate limit raised out of the way, with no proxy in front. Each line is 10 seconds of [oha](https://github.com/hatoo/oha) at that many requests at once, on one address; times are what the client waited.

| Request | 10 at once | 50 at once | 200 at once |
| --- | --- | --- | --- |
| The web app's page | 0.7 ms (2.0 ms) | 5.2 ms (10.4 ms) | 23.5 ms (40.6 ms) |
| Its main script, Brotli | 1.2 ms (2.5 ms) | 5.9 ms (10.8 ms) | 28.7 ms (47.4 ms) |
| A search while typing, near a point | 1.0 ms (2.8 ms) | 5.0 ms (10.4 ms) | 20.5 ms (47.4 ms) |
| Places in a view 200 km across, between towns (before the R*Tree) | 13.3 ms (18.7 ms) | 65.2 ms (79.5 ms) | 261 ms (321 ms) |
| A place page | 1.1 ms (1.9 ms) | 4.9 ms (7.5 ms) | 18.3 ms (26.5 ms) |

Median first, slowest 1% in brackets. Every request was answered. Pages, scripts, searches and place pages reach 8,000 to 12,000 answers a second, and places in a view about 750: it reads many places from the store, which allows 4 readers at once, so it's the request that limits a busy server. Before answers went out as soon as written, every file waited about 40 ms for an acknowledgement, and the page managed 235 answers a second at 10 at once.

Memory: about 18 MB resident when idle after start, 80 to 110 MB under these loads, and 65 to 70 MB through six rounds of mixed searches, views, place pages and pages at 50 at once, with no steady growth. The place store (200 MB) and search index (60 MB) are memory-mapped, so the system's file cache holds them and they don't count as the server's own memory.

**What your host needs:** for a region of up to about half a million places, 1 CPU and 512 MB of memory should be enough for a small community server (this is worked out from the numbers above, which came from a larger machine); 2 CPUs and 1 GB leave room for bursts and for `wayline data sync`, whose own needs depend on the extract. Valhalla and MOTIS need their own memory on top.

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
| Endpoint | Each module's answers on fixture data | `server/crates/<crate>/tests/` |
| Property (planned) | Query parsing, ID parsing, polyline encoding never panic and round-trip | `proptest` |
| Contract | The committed spec matches the code; no breaking change inside v1; generated TypeScript types match (Kotlin and Swift planned) | `cargo xtask spec`, CI |
| Engine fakes | Valhalla, MOTIS, Photon and other upstream answers recorded once and replayed | Each crate's `tests/fixtures/` |
| Search quality | Known queries with expected top results in several countries and scripts, with accents, misspellings, alternate names and categories. No fixture depends on one city | `cargo test -p wayline-build --test search_quality` |
| Offline parity (planned) | The server and a pack give the same top results for the same queries | CI, from phase 5 |
| Privacy | Logs and metrics hold no query text, coordinates, IDs or addresses | `wayline-server/tests/privacy.rs` |
| Boundaries | Crates depend only on the layers below them | `cargo xtask check` |
| Comparison | New endpoints against the old paths they replace, during the port (search so far) | `cargo xtask compare search` |
| Load (planned) | A recorded request mix against the budgets | Before each release |
| Live engines (planned) | A tiny extract with real Valhalla and MOTIS | Nightly |

## Continuous integration

The **Checks** workflow runs the server job and the container image when `server/` changes, and the Nix package and NixOS test when `server/`, `nix/`, the flake or the web app's dependencies change. The server job runs `cargo xtask check` (formatting, Clippy, tests and crate boundaries; the tests cover the committed spec, the example config and privacy) and `cargo deny check`. Pull requests also check the spec for breaking changes, and the web job checks the generated TypeScript types.

Still planned:

- Generating and compiling Kotlin and Swift clients
- A WebAssembly build of `wayline-core` (from phase 5)
- Benchmarks on the fixture, compared with `main`, reported on the pull request
- A link check for `docs/backend/`

## Releases

- The server follows semantic versioning, separate from the API version and the data release. [Releases](releases.md) has the numbering, the changelog, the release workflow and how operators update.
- Each release notes its API additions, new settings, upgrade steps and budget results in `server/CHANGELOG.md`.
- Data releases are versioned by date and source, and each server release says which release schema versions it reads.
