# The finished system

This page describes Wayline once the port is done. [The port plan](port-plan.md) says how we get there, and [options weighed](options.md) says why each part was chosen.

## Contents

- [Shape of the system](#shape-of-the-system)
- [What the server owns, wraps or leaves alone](#what-the-server-owns-wraps-or-leaves-alone)
- [Repository layout](#repository-layout)
- [Crates and their boundaries](#crates-and-their-boundaries)
- [Modules](#modules)
- [Engines and upstream services behind traits](#engines-and-upstream-services-behind-traits)
- [How a request flows](#how-a-request-flows)
- [Data stores](#data-stores)
- [Configuration](#configuration)
- [Rust stack](#rust-stack)

## Shape of the system

```mermaid
flowchart LR
    subgraph Build[Build job: low priority on the host today, a build machine later]
      Sources["OpenStreetMap, timetables, open datasets"] --> Builder[wayline-build]
      Builder --> Release["Data release: tiles, search index, place store, packs, coverage"]
    end
    Release --> Static["Static files: Caddy or a CDN"]
    Release --> Server
    subgraph Host[Serving host]
      Caddy[Caddy] --> Server["wayline-server"]
      Server --> Valhalla[Valhalla]
      Server --> MOTIS[MOTIS]
      Server --> Accounts[("accounts.sqlite")]
      Server --> Data[("Search index and place store, read-only")]
    end
    Server -.-> Upstream["Optional upstreams: Transitous, OpenStreetMap, Wikimedia, Photon, weather, air quality, GTFS-Realtime feeds"]
    Web[Web app] --> Caddy
    Android[Android app] --> Caddy
    iOS[iOS app] --> Caddy
    Desktop["Desktop apps, much later"] -.-> Caddy
```

- **One process, many modules.** `wayline-server` is one Rust program. Each feature area is a module that can be switched off in configuration, so a map-only host runs without routing or accounts. A large host can later run several copies with different modules switched on, with no code changes.
- **Clients talk only to the Wayline API.** They never see Valhalla's or MOTIS's own formats. The one exception is turn-by-turn guidance, which keeps the OSRM route shape that Ferrostar reads ([API](api.md#routing-and-navigation)).
- **Data is built as a separate job and served read-only.** The server never builds data itself. `wayline data sync` (or the older `wayline-build` program) runs as its own low-priority job, a separate run of the program that never serves (on the live host today, on a build machine once there is one). It writes a complete release folder and points `current` at it in one step, and the server reads `current`.
- **Tiles stay static.** Caddy or a CDN serves PMTiles archives and pack files. The server only tells clients where they are.
- **The web app is static files.** Vite builds it, and Caddy serves it. It no longer needs `vite preview` on the live host.

## What the server owns, wraps or leaves alone

| Part | Decision | Why |
| --- | --- | --- |
| Place search, autocomplete, categories and filters | **Own** | Wayline's product logic. It must work worldwide online and per region offline with the same ranking. Today it lives in browser TypeScript that native apps can't use |
| Reverse lookup (what's here, admin areas, addresses) | **Own** | Every client and search ranking need it. A point-in-polygon index plus nearest address is small and fast in Rust |
| Place details (hours, contacts, subtitles, photos, reviews summary, area facts) | **Own** | Today split between a prebuilt catalog and live browser calls to OpenStreetMap, Nominatim, Wikidata, Wikipedia and Mangrove. The server joins and caches them and returns one shape |
| Street routing (driving, cycling, walking), travel time areas | **Wrap Valhalla** | Mature, fast, MIT licensed, and runs on phones for offline routing later |
| Transit trips, departures, stations and trips | **Wrap MOTIS**, and Transitous where allowed | Strong, low-memory, MIT licensed, with an OpenAPI spec. Writing our own router is a research project we don't need |
| Worldwide name search before our planet index exists | **Wrap Photon** as an optional fallback | Already used since the region search was extended to the whole world. Our own index replaces it once the planet build fits the host |
| Live vehicles and alerts | **Own** | Small: fetch GTFS-Realtime, validate, keep the newest snapshot in memory, stream to clients |
| Map tiles, imagery and other tile layers | **Leave static** or with their providers | Range requests from a static host are the cheapest and most cacheable. Martin is the fallback if live tile layers are ever needed |
| Offline packs | **Own the catalog and manifests** | The server lists packs, parts, sizes, hashes and coverage. The files are static |
| Accounts, sessions, device tokens | **Own** | Port of [today's accounts](../accounts.md), plus tokens for native apps |
| Saved places, lists and opt-in sync | **Own** | New. Needs accounts |
| Weather, air quality, Wikimedia token exchange | **Own small proxies** | Hide visitor addresses from upstreams, cache by rounded location, apply limits |
| OpenStreetMap edits and notes, Commons uploads | **Leave in the clients** | They go from the person's own account straight to OpenStreetMap or Commons, so they stay attributed to them and the server never stores their tokens. The server only finishes sign-in |

## Repository layout

```text
server/
  Cargo.toml              workspace: shared versions, lints, profiles
  openapi.json            the API contract, generated and committed
  config/
    wayline.example.toml  every setting, with comments
  crates/
    wayline-model/        API types and error types
    wayline-basemap/      reads places out of the basemap
    wayline-streets/      the shapes of streets, sidewalks and crossings
    wayline-kit/          shared plumbing: config, HTTP client, caches, telemetry, privacy types
    wayline-core/         logic that also runs on devices (no I/O)
    wayline-search/       search module
    wayline-places/       places and areas module
    wayline-routing/      routing module and the routing engine trait
    wayline-transit/      transit module and the transit engine trait
    wayline-live/         live vehicles and alerts module
    wayline-packs/        coverage and pack catalog module
    wayline-accounts/     accounts, sessions, devices, sync module
    wayline-context/      weather, air quality and sign-in helper proxies
    wayline-server/       the binary: loads config, builds enabled modules, serves
    wayline-build/        the data build: stages, releases and `data sync`
    wayline-ffi/          UniFFI and WebAssembly bindings for wayline-core
    wayline-streets-wasm/ wayline-streets for the web app, as WebAssembly
  fixtures/               shared test data (planned; each crate keeps its own in tests/fixtures/)
  xtask/                  cargo xtask: check, boundaries, spec, new-module, new-endpoint, release, release-notes
clients/
  typescript/             present today: generated API types in schema.d.ts
  kotlin/                 generator settings for android/core
  swift/                  generator settings for the iOS app
nix/
  package.nix             wayline-server and wayline-build
  module.nix              services.wayline NixOS module
docs/backend/             these pages
```

`clients/typescript/schema.d.ts` is the only file currently under `clients/`; the Kotlin and Swift client folders are planned. Generated client code is never edited by hand. When the other client folders are added, each will hold its generator settings and a short README on how to regenerate it.

## Crates and their boundaries

The crates form layers. A crate may depend only on crates in strictly lower layers, so crates in the same layer never depend on each other, and CI checks this with `cargo xtask check` (it reads `cargo metadata` and fails on any edge not in the table below).

Status says whether the crate or module exists in the repository; it does not mean the feature is complete.

| Layer | Crates | May depend on | Holds | Status |
| --- | --- | --- | --- | --- |
| 0. Types | `wayline-model` | nothing in the workspace | API request and response types, IDs, the error catalogue, OpenAPI schema derives | Present |
| 1. Shared | `wayline-core`, `wayline-kit`, `wayline-basemap` | layer 0 | `core`: pure logic with no I/O, no async, no server code, so it builds for WebAssembly and phones. `kit`: config loading, the shared HTTP client, caches, rate limiting, telemetry, the `Module` trait, privacy wrapper types. `basemap`: reads named places out of the map archive. | `wayline-core`: planned; `wayline-kit`: present |
| 2. Modules | `wayline-search`, `wayline-places`, `wayline-routing`, `wayline-transit`, `wayline-live`, `wayline-packs`, `wayline-accounts`, `wayline-context`, `wayline-streets` | layers 0 and 1 | One feature area each: routes, handlers, services, storage access, engine adapters. `streets` is no module: it works out the map's street tiles from the basemap, for the server's map files | Search, places, routing, transit, live, accounts, context and packs: present |
| 3. Builders and bindings | `wayline-build`, `wayline-ffi`, `wayline-streets-wasm` | any lower layer | `build`: the data build's stages, the release folder and `data sync`, and the `wayline-build` program. `ffi`: bindings for the apps. `streets-wasm`: the street shapes for a browser that can't get the server's | Build and streets-wasm: present; FFI: planned |
| 4. The program | `wayline-server` | any lower layer | The `wayline` command: `serve`, `data sync`, `init`, `check`, `doctor`. Wiring only. No feature logic | Present |

Rules that keep this extendable:

- **Modules never depend on each other.** When one module needs another's data (places needs reverse lookup from search, for example), the need is a trait in `wayline-kit`, and `wayline-server` passes the implementation in when it builds the modules. This keeps every module testable on its own and splittable into its own process.
- **`wayline-core` has no I/O.** It takes bytes or a reader and returns values. Anything that touches the network, the file system or a clock goes in a module and is passed in.
- **One owner per table and file.** Each SQLite table and each data release file belongs to exactly one module. Others ask through a trait.
- **No `unsafe`** outside `wayline-ffi`. The workspace sets `unsafe_code = "forbid"`. `wayline-streets-wasm` only marks the names JavaScript calls, which count as unsafe.

## Modules

Every module implements one trait from `wayline-kit`. This is the main extension point: adding a feature area means adding a crate that implements it ([walkthrough](extending.md#add-a-module)).

```rust
// Modules are wired by name in wayline-server/src/modules.rs, never as `dyn Module`,
// so the trait can use associated types and async methods.
pub trait Module: Send + Sync + 'static {
    /// Short name used in configuration, logs, metrics and /meta: "search", "routing".
    const NAME: &'static str;
    /// This module's section of wayline.toml, checked when the server starts.
    type Config: serde::de::DeserializeOwned + Validate;

    /// Builds the module from its config and the shared services it asks for.
    async fn build(config: Self::Config, shared: &Shared) -> anyhow::Result<Self> where Self: Sized;
    /// Routes and their OpenAPI descriptions, mounted under /api/wayline/v1.
    /// (Plain axum routes until the OpenAPI step of the foundation phase.)
    fn routes(self: &Arc<Self>) -> utoipa_axum::router::OpenApiRouter;
    /// Ready only when the module can answer: data loaded, engine reachable.
    async fn ready(&self) -> Readiness;
    /// Background work such as polling a feed. The server stops it on shutdown.
    fn tasks(self: &Arc<Self>) -> Vec<BackgroundTask> { Vec::new() }
    /// Called when a new data release is in place, to swap indexes without a restart.
    async fn on_release(&self, _release: &Release) -> anyhow::Result<()> { Ok(()) }
}
```

| Module | Endpoints | Depends on (through traits) | Writes | Status |
| --- | --- | --- | --- | --- |
| `search` | `/search`, `/search/suggest`, `/search/categories`, `/reverse` | `Geocoder` fallbacks (Photon) | Nothing | Present |
| `places` | `/places/{id}`, `/places/{id}/photos`, `/places/{id}/reviews`, `/areas/{id}` | `ReverseLookup` (from search), upstream clients for OpenStreetMap, Wikidata, Wikipedia, Commons, Panoramax, Mangrove | A small cache file | Present |
| `routing` | `/routes`, `/routes/navigation`, `/routes/order`, `/isochrones` | `RoutingEngine` (Valhalla) | Nothing | Present |
| `transit` | `/trips`, `/transit/stops/{id}`, `/transit/stops/{id}/departures`, `/transit/departures`, `/transit/trips/{id}` | `TransitEngine` (MOTIS, Transitous) | Nothing (in-memory daily/hourly counters) | Present |
| `live` | `/live/vehicles`, `/transit/alerts`, `/live` (WebSocket) | GTFS-Realtime feeds; `BoardSource` (from transit). Gives transit its alerts as `AlertSource` | Nothing (memory only) | Present |
| `packs` | `/coverage`, `/packs`, `/packs/{id}/manifest`, `/packs/files/{file}` | The data release | Nothing | Present |
| `accounts` | `/account/*`, `/sync/*` | Nothing | `accounts.sqlite` | Present: `/api/account/*` and the v1 `/account` endpoints; device tokens and `/sync/*` are planned |
| `context` | `/weather`, `/air-quality`, `/oauth/wikimedia/token` | Upstream clients | Nothing | Present |

## Engines and upstream services behind traits

Every outside engine or service sits behind a trait, so a second implementation can be added without touching handlers or clients:

| Trait | First implementation | Possible later ones |
| --- | --- | --- |
| `RoutingEngine` | Valhalla over HTTP | Valhalla linked in-process, OSRM or GraphHopper for a host that prefers them |
| `TransitEngine` | MOTIS over HTTP, with Transitous as a second instance under its own limits | OpenTripPlanner |
| `Geocoder` | Wayline's tantivy index | Photon (fallback, already used), Nominatim for a host that has one |
| `PlaceSource` | The release's place store, then OpenStreetMap read live for fresher data | Other open datasets with their own ID prefix |
| `RealtimeFeed`, once there is a second kind of feed | GTFS-Realtime over HTTP, directly in the `live` module | GBFS for bikes and scooters, SIRI |
| `ReviewSource`, `PhotoSource` | Mangrove; Commons and Panoramax | Other open sources |
| `AccountStore` | SQLite | PostgreSQL, as an option for big servers |

Each adapter turns the engine's own shape into `wayline-model` types at the edge, so nothing else in the server knows which engine answered.

## How a request flows

```mermaid
sequenceDiagram
    participant C as Client
    participant Ca as Caddy
    participant M as Middleware
    participant H as Handler
    participant S as Service
    participant E as Engine or index
    C->>Ca: GET /api/wayline/v1/search?q=...
    Ca->>M: forwards, adds visitor address header
    M->>M: request id, timeout, body limit, rate limit, metrics (route template only)
    M->>H: typed, validated query
    H->>S: domain call
    S->>E: index lookup or engine call (with its own timeout and circuit breaker)
    E-->>S: result
    S-->>H: wayline-model types
    H-->>C: JSON, Cache-Control, ETag, attribution
```

- **Middleware**, from the outside in: request id; logs and metrics with the route template only (outside the rest, so refusals, timeouts and panics are counted too); compression; problem bodies for any error that isn't one yet; panic catcher (turns a panic into a 500 and a metric, never a crash); overall timeout; CORS rules; rate limit; body size limit.
- **Handlers** are thin: parse and validate input into types, call a service, map the result to a response. No business logic.
- **Services** hold the logic and know nothing about HTTP, so they are tested without a server.
- **Adapters** talk to engines and upstreams, each with its own timeout, retry rule, concurrency limit and circuit breaker.

## Data stores

| Store | Kind | Owner | Written by | Notes |
| --- | --- | --- | --- | --- |
| Search index | tantivy, memory-mapped, read-only | `search` | `wayline-build` | Part of a data release |
| Place store | SQLite, read-only | `places` | `wayline-build` | Same schema as a pack's place database |
| Admin areas and reverse index | Flat files read into an R-tree | `search` | `wayline-build` | Part of a data release |
| Coverage and pack manifests | JSON | `packs` | `wayline-build` | Part of a data release |
| Accounts and sync | SQLite, write-ahead log | `accounts` | the server | The only data the server writes that must survive a restart |
| Upstream cache | SQLite or memory | `places`, `context` | the server | Safe to delete at any time |
| Live snapshot | Memory | `live` | the server | Rebuilt from feeds on start |

Data releases live in `releases/<release-id>/`, with a `current` link to the active one. The server checks that every file in a new release is present and matches its hash, opens it, then swaps to it in one step. The previous release stays until the new one has served traffic, so rollback is moving the link back.

## Configuration

One TOML file, with environment variables for secrets and for overrides in tests. Every setting has a default and a comment in `server/config/wayline.example.toml`. The server checks the whole file on start and refuses to run with an unknown key or an invalid value, naming the setting.

```toml
[server]
listen = "127.0.0.1:8100"
public_base = "/wayline/"
data = "/srv/data/wayline/releases/current"

[modules.search]
enabled = true
fallback_geocoder = "https://photon.example.org/api/"   # optional

[modules.routing]
enabled = true
engine = { kind = "valhalla", url = "http://127.0.0.1:8002" }

[modules.transit]
enabled = true
engine = { kind = "motis", url = "http://127.0.0.1:8097" }
transitous = { enabled = false, daily_plans = 700 }
```

Nothing city-specific is ever in code or defaults. Coverage comes from the data release.

## Rust stack

| Need | Choice | Notes |
| --- | --- | --- |
| HTTP server | [axum](https://github.com/tokio-rs/axum) on [tokio](https://tokio.rs/) and [tower](https://github.com/tower-rs/tower) | Middleware from tower and tower-http |
| OpenAPI | [utoipa](https://github.com/juhaku/utoipa) with utoipa-axum | Spec generated from the Rust types and committed |
| HTTP client | [reqwest](https://github.com/seanmonstar/reqwest) | One shared client with pooling and per-adapter timeouts |
| JSON | [serde](https://serde.rs/) | |
| Search | [tantivy](https://github.com/quickwit-oss/tantivy) | Memory-mapped, prefix and fuzzy queries, opens fast |
| Accounts and sync | SQLite through [sqlx](https://github.com/launchbadge/sqlx) | Migrations as numbered files, SQL that PostgreSQL also accepts, so the planned PostgreSQL option is small |
| Place store, packs | SQLite through [rusqlite](https://github.com/rusqlite/rusqlite) | Read-only, FTS5 inside packs. sqlx and rusqlite must use the same `libsqlite3-sys` version, because Cargo links only one SQLite, so the two are upgraded together |
| Geometry | [geo](https://github.com/georust/geo), [rstar](https://github.com/georust/rstar) | Point-in-polygon, nearest neighbour |
| OpenStreetMap input | [osmpbf](https://github.com/b-r-u/osmpbf) | In `wayline-build` |
| GTFS-Realtime | [prost](https://github.com/tokio-rs/prost) | |
| Opening hours | [opening-hours](https://github.com/remi-dupre/opening-hours-rs) | Same "open now" everywhere |
| Time zones | [chrono-tz](https://github.com/chronotope/chrono-tz) plus a boundary lookup | Each place uses its own zone |
| Caches | [moka](https://github.com/moka-rs/moka) | Size-bounded, with expiry |
| Data release swap | [arc-swap](https://github.com/vorner/arc-swap) | Readers never wait for a swap |
| Logs, traces, metrics | [tracing](https://github.com/tokio-rs/tracing), Prometheus text format, optional OpenTelemetry export | No personal data ([operations](operations.md#observability-without-personal-data)) |
| Sharing with apps | [UniFFI](https://github.com/mozilla/uniffi-rs), [wasm-bindgen](https://github.com/rustwasm/wasm-bindgen) | For `wayline-core` only |
| Tests | cargo test, [insta](https://insta.rs/) snapshots, [proptest](https://github.com/proptest-rs/proptest), [criterion](https://github.com/bheisler/criterion.rs) | |
| Supply chain | [cargo-deny](https://github.com/EmbarkStudios/cargo-deny) | Licences compatible with GPL-3.0-or-later, security advisories, no duplicate major versions |
