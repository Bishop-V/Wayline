# Wayline server: one backend for every client

This is the plan for one Wayline backend, written in Rust, that the web app, the Android app and the iOS app all talk to, and that desktop apps for Windows, macOS and Linux will use much later. It covers what the backend does, what it leaves to other open source engines, the API, data, offline use, privacy, deployment and the order in which today's services move behind it. Nothing here is built yet. Each phase below becomes its own pull requests.

## Contents

- [Why one backend](#why-one-backend)
- [Goals and non-goals](#goals-and-non-goals)
- [What we learned from other open source backends](#what-we-learned-from-other-open-source-backends)
- [Shape of the system](#shape-of-the-system)
- [What the backend owns, wraps or leaves alone](#what-the-backend-owns-wraps-or-leaves-alone)
- [Rust stack](#rust-stack)
- [The API](#the-api)
- [Data pipeline and storage](#data-pipeline-and-storage)
- [Worldwide coverage and offline packs](#worldwide-coverage-and-offline-packs)
- [Code shared with the clients](#code-shared-with-the-clients)
- [Accounts, sign-in and sync](#accounts-sign-in-and-sync)
- [Privacy](#privacy)
- [Performance targets](#performance-targets)
- [Deployment](#deployment)
- [Testing](#testing)
- [Migration plan](#migration-plan)
- [Open questions](#open-questions)

## Why one backend

Today a Wayline client has to talk to several separate things, each with its own address, request format and error style:

| What the client needs | Who answers today | Where |
| --- | --- | --- |
| Map tiles | Caddy serves a PMTiles archive as a static file | `*.pmtiles`, named in `offline-assets.json` |
| Place search and categories | The browser itself, from prebuilt index files it downloads | [places.ts](../src/places.ts), [place-search.ts](../src/place-search.ts) |
| Address search and reverse lookup | MOTIS's geocoder | `/api/v1/geocode`, `/api/v1/reverse-geocode` |
| Search for places beyond the region | The site's server, passing searches on to a public Photon geocoder | `/api/geocode`, [geocoder.mjs](../scripts/geocoder.mjs) |
| Driving, cycling and walking routes, travel time areas | Valhalla | `/api/valhalla/route`, `/api/valhalla/isochrone` |
| Transit trips and departure boards | MOTIS, optionally through the Transitous gateway | `/api/v6/plan`, `/api/v6/stoptimes`, [transit-gateway.mjs](../scripts/transit-gateway.mjs) |
| Live vehicles and alerts | Files written by a poller, served by Caddy | `/api/vehicles`, `/api/transit-alerts`, [live-vehicles.mjs](../scripts/live-vehicles.mjs) |
| Weather | Caddy proxies MET Norway | `/api/weather` |
| Accounts | A Node service with SQLite | `/api/account/*`, [accounts.mjs](../scripts/accounts.mjs) |
| Wikimedia sign-in | Caddy proxies the token exchange | `/api/wikimedia/oauth2/access_token` |
| Place details outside the region, edits, notes, photos, reviews | The browser calls OpenStreetMap, Wikidata, Commons, Panoramax and Mangrove directly | [osm-api.ts](../src/osm-api.ts), [osm-details.ts](../src/osm-details.ts) |

That works for one web app on one server. It doesn't work for four clients:

- **Logic gets copied.** Place search ranking, category filters and opening-hours checks live in TypeScript in the browser. A native Android or iOS app would have to rewrite them, and the copies would drift. The Android app already reads three MOTIS endpoints directly ([WaylineApi.kt](../android/core/src/main/kotlin/io/github/bishop_v/wayline/core/WaylineApi.kt)).
- **Engine formats leak into every app.** Each client has to understand Valhalla's and MOTIS's own response shapes. Changing an engine means changing every app.
- **Searching the whole world can't happen in the browser.** A worldwide place index is far too big to download. The browser index works for one region only.
- **Rules are spread out.** Rate limits, privacy rules, caching and attribution sit in Caddy, Node scripts and browser code.

A single backend gives every client the same answers from one versioned API, keeps the apps thin, and gives us one place to apply privacy, caching and limits.

## Goals and non-goals

**Goals**

- One versioned HTTP API, under one address, for search, place details, routing, transit, live data, offline packs, accounts and sync.
- The same answer on every client: ranking, filters, place details and route summaries are computed once.
- Works in any city and any country. Coverage comes from data and configuration, never from code. No region is special.
- Runs well on one small self-hosted machine (the current live server is a single NixOS box), and can grow to several regions later.
- Private by default: no logging of search text, coordinates or visitor addresses.
- Offline parity: a downloaded region answers search, place details and, later, routing with the same rules as the server.
- Open: GPL-3.0-or-later like the rest of Wayline, built on open data, and easy for other people to host.

**Non-goals**

- Rewriting mature routing engines. Valhalla and MOTIS stay, behind the API (see [what the backend owns](#what-the-backend-owns-wraps-or-leaves-alone)).
- Serving map tiles through application code. Tiles stay static files that any web server or CDN can serve.
- A microservice cluster. The default is one process; splitting is possible, not required.
- Storing personal data we don't need. No email addresses, no location history on the server, no analytics profiles.
- Proxying OpenStreetMap edits. Edits keep going from the user's own OpenStreetMap account straight to OpenStreetMap.

## What we learned from other open source backends

| Project | What it is | What Wayline takes | What Wayline does differently |
| --- | --- | --- | --- |
| [Catenary](https://github.com/catenarytransit/catenary-backend) | Rust transit backend: separate programs for timetable import (Maple), realtime ingest (Alpenrose, Aspen), an HTTP API (Birch), a WebSocket server for live vehicles (Spruce) and its own router (Edelweiss), on PostgreSQL/PostGIS with Diesel, plus Elasticsearch and etcd | Rust for the whole server. Keep timetable import, realtime processing and delivery to clients as separate stages. Stream live vehicles over a socket instead of polling. Match transit stops to OpenStreetMap stations. Its sister geocoder [Cypress](https://awesome.ecosyste.ms/projects/github.com%2Fcatenarytransit%2Fcypress) shows a Rust ingest and query pipeline for OpenStreetMap search | Catenary runs many microservices with PostgreSQL, Elasticsearch and etcd. Wayline starts as one process with embedded storage, so it fits on one small machine, and reuses MOTIS instead of writing a transit router |
| [Headway](https://github.com/headwaymaps/headway) | Self-hostable maps stack: Planetiler tiles, Pelias search, Valhalla routing, OpenTripPlanner transit, a web frontend ([OSM wiki](https://wiki.openstreetmap.org/wiki/Headway)) | A whole stack that anyone can host for one metro area. Data builds run on a bigger machine than serving (it quotes 8 GB or more to build and about 4 GB to serve a medium metro area) | Headway glues separate engines together. Wayline puts its own API in front so clients never see the engines |
| [MOTIS](https://github.com/motis-project/motis) and [Transitous](https://transitous.org/api/) | One C++ program for transit and street routing, geocoding and tiles, described by an OpenAPI spec; Transitous runs it as a free community service | Keep MOTIS for transit planning and departures. Use its OpenAPI spec to generate the backend's MOTIS client. Keep the Transitous rules: a contact `User-Agent`, about 720 plans a day without asking first, credit its sources | Clients stop calling MOTIS directly. Transitous use moves from the Node gateway into the backend |
| [Valhalla](https://github.com/valhalla/valhalla) | C++ routing engine with a tiled, hierarchical graph, routes, isochrones, matrices, map matching and elevation; also runs on phones | Keep Valhalla for driving, cycling and walking. Its tiled graph is also what a downloaded region's offline routing can use later | Clients stop calling it directly, except through the navigation route format below |
| [OpenTripPlanner](https://github.com/OpenTripPlanner/OpenTripPlanner) | Java multimodal planner with a GraphQL API and realtime updates | One schema for all clients, generated client code on every platform | Wayline uses OpenAPI and REST, which every client toolchain we need can generate code from. MOTIS already covers our transit needs with less memory |
| [Photon](https://github.com/komoot/photon) | Java geocoder on OpenSearch, fed from Nominatim; search as you type, many languages, typo tolerance | The search features we need: prefix search, multilingual names, typo tolerance, location bias, tag filters | A planet index needs about 95 GB of disk and is happiest with lots of memory. Wayline uses an embedded Rust search library instead of a separate search server |
| [Nominatim](https://nominatim.org/release-docs/latest/develop/overview/) | OpenStreetMap's own geocoder on PostgreSQL, with address building done in the database | How to rank places by importance and build addresses from boundaries, streets and house numbers | No PostgreSQL in the default setup |
| [Pelias](https://github.com/pelias/pelias) | Node.js geocoder on Elasticsearch, with separate services for admin areas (Placeholder), address parsing (libpostal), point-in-polygon and address interpolation; imports OpenStreetMap, OpenAddresses, Who's On First and others | Split the problem the same way: an admin-area lookup, a point-in-polygon index for reverse lookups, address parsing and interpolation. Use Who's On First and OpenAddresses as optional sources | One Rust process instead of several services and Elasticsearch |
| [Airmail](https://github.com/ellenhp/airmail) | Pure Rust geocoder on the tantivy search library; low memory, can read its index from object storage | Proof that a Rust search index (tantivy) is a good fit for an OpenStreetMap geocoder that runs cheaply | We add categories, opening-hours filters and place details on top |
| [Martin](https://github.com/maplibre/martin) | Rust tile server for PostGIS, PMTiles and MBTiles that also builds sprites and font glyphs | If we ever need live tile layers (closures, recent edits), Martin can serve them beside the static basemap instead of us writing a tile server | Not needed at first: the basemap stays static PMTiles |
| [PMTiles](https://docs.protomaps.com/pmtiles/) | One-file tile archives read with HTTP range requests | Keep it for the basemap and for packs. Publish each archive under a new name and update the manifest last | Already used |
| [CoMaps](https://wiki.openstreetmap.org/wiki/CoMaps) (Organic Maps) | Offline-first apps with one shared C++ core, offline search and offline routing; map files can be self-hosted, and map updates ship separately from app updates | One shared core for search and routing on every platform. Packs that update without an app release | Wayline's shared core is Rust, and online and offline use the same core |
| [OsmAnd OBF files](https://docs.osmand.net/docs/technical/osmand-file-formats/osmand-obf) | One offline file per region holding map, places, addresses, transport and routing parts | A pack lists its parts (tiles, places, addresses, routing) so a client can install what it needs | Our parts are separate files listed in a manifest, so each one can be reused between versions |
| [Ferrostar](https://stadiamaps.github.io/ferrostar/architecture.html) | Navigation SDK with a Rust core shared to Swift and Kotlin through UniFFI | The pattern for sharing Rust code with the native apps. The apps already plan to use Ferrostar for guidance | Same pattern for search and pack reading |

## Shape of the system

```mermaid
flowchart LR
    subgraph Build[Build machine]
      Sources[OpenStreetMap, timetables, optional open datasets] --> Builder[wayline-build]
      Builder --> Artifacts["Versioned artifacts: tiles, search index, place store, packs, coverage manifest"]
    end
    Artifacts --> Static["Static files: Caddy or a CDN"]
    Artifacts --> Server
    subgraph Host[Serving host]
      Caddy[Caddy] --> Server["wayline-server, Rust"]
      Server --> Valhalla[Valhalla]
      Server --> MOTIS[MOTIS]
      Server --> DB[("SQLite: accounts, sync")]
      Server --> Index[(Search index and place store, read-only)]
    end
    Server -.-> Upstream["Optional: Transitous, OpenStreetMap, Wikimedia, weather and air quality"]
    Web[Web app] --> Caddy
    Android[Android app] --> Caddy
    iOS[iOS app] --> Caddy
    Desktop["Desktop apps, much later"] -.-> Caddy
    Static --> Web
    Static --> Android
    Static --> iOS
    Static -.-> Desktop
```

- **One process, many parts.** `wayline-server` is a single Rust program made of modules (search, places, routing, transit, live, packs, accounts, sync, proxies). Each module can be switched off in its configuration, so a map-only host runs without routing or accounts. The same program can later run as several copies, each with some modules on, when a large host needs it.
- **Clients talk only to the Wayline API.** They never see Valhalla's or MOTIS's own formats, with one exception: turn-by-turn guidance keeps the OSRM-shaped route that Ferrostar reads (see [routing](#routing-and-navigation)).
- **Data is built once, served read-only.** The serving host never runs a heavy build. It loads new artifacts and switches over when they are complete, as [the architecture doc](architecture.md#worldwide-architecture) already asks for.
- **Tiles stay static.** Caddy (or any CDN) serves PMTiles archives and pack files directly. The server only tells clients where they are.

## What the backend owns, wraps or leaves alone

| Part | Decision | Why |
| --- | --- | --- |
| Place search, autocomplete, categories and filters | **Own** (Rust, new) | This is Wayline's product logic. It has to work worldwide online and per region offline with the same ranking. Today it lives in browser TypeScript that native apps can't use |
| Reverse lookup (what's here, admin areas, addresses) | **Own** | Needed by every client and by search ranking. A point-in-polygon index over boundaries plus nearest address is small and fast in Rust |
| Place details (hours, contacts, subtitles, photos list, reviews summary) | **Own** | Today split between a prebuilt catalog and live browser calls. The server joins them, caches upstream calls and returns one shape |
| Street routing (driving, cycling, walking), isochrones | **Wrap Valhalla** | Valhalla is mature, fast, MIT licensed, and also runs on phones for offline routing later. The backend turns its output into Wayline's route model |
| Transit trips, departures, stop and trip pages | **Wrap MOTIS** (and Transitous when allowed) | MOTIS is a strong, low-memory, MIT licensed transit router with an OpenAPI spec. Writing our own router (as Catenary does) is a large research project we don't need |
| Address geocoding inside a region | **Wrap MOTIS at first, then own** | MOTIS's geocoder works today. The backend's own index replaces it in the search phase so search works where MOTIS has no data |
| Live vehicles and alerts | **Own** | Small: fetch GTFS-Realtime feeds, validate, keep the latest snapshot in memory, stream to clients. Replaces the Node poller |
| Map tiles | **Leave as static PMTiles** | Range requests from a static host are the cheapest and most cacheable way to serve tiles. Martin is the fallback if live tile layers are ever needed |
| Offline packs | **Own the manifest and catalog** | The server lists packs, their parts, sizes, hashes and coverage. The files themselves are static |
| Accounts and sign-in | **Own** (port from Node) | Same rules as [today's accounts](accounts.md), plus tokens for native apps |
| Saved places, lists and opt-in sync | **Own** | New. Needs accounts |
| Weather, air quality | **Own a small caching proxy** | Hides visitor addresses from the upstream service and caches by rounded location |
| Wikimedia and OpenStreetMap sign-in | **Own the token exchange only** | The server finishes OAuth with Wayline's registered client. Edits and uploads still go from the user's account directly to OpenStreetMap or Commons, so they stay attributed to the person and the server never stores their tokens |
| OpenStreetMap edits and notes | **Leave in the clients** | See above. The server may cache the place data it reads from OpenStreetMap |

## Rust stack

Rust gives us low memory use and steady latency on a small host, one static binary that is easy to package for NixOS, and code we can share with the apps (see [code shared with the clients](#code-shared-with-the-clients)).

| Need | Choice | Notes |
| --- | --- | --- |
| HTTP server | [axum](https://github.com/tokio-rs/axum) on [tokio](https://tokio.rs/) and [tower](https://github.com/tower-rs/tower) | Middleware for timeouts, request size limits, compression, rate limits and tracing comes from tower and tower-http |
| HTTP client for engines and upstreams | [reqwest](https://github.com/seanmonstar/reqwest) | Connection pooling, timeouts, no cookies |
| JSON | [serde](https://serde.rs/) | |
| OpenAPI | [utoipa](https://github.com/juhaku/utoipa) generates the spec from the Rust types | The generated `openapi.json` is committed. CI fails if the code and the committed spec differ |
| Search | [tantivy](https://github.com/quickwit-oss/tantivy) for the server index | Memory-mapped index files, prefix and fuzzy queries, fast to open |
| Place store and pack database | SQLite through [rusqlite](https://github.com/rusqlite/rusqlite) | Read-only place store on the server. The same schema, with an FTS5 text index, is the place database inside offline packs |
| Accounts and sync | SQLite (one file, write-ahead log) | Keeps the "one file, no database server" setup of today's accounts. PostgreSQL only if a deployment outgrows it |
| Geometry | [geo](https://github.com/georust/geo), [rstar](https://github.com/georust/rstar) R-tree | Point-in-polygon for admin areas and coverage, nearest neighbour |
| OpenStreetMap input | [osmpbf](https://github.com/b-r-u/osmpbf) | Reading extracts in `wayline-build` |
| GTFS-Realtime | [prost](https://github.com/tokio-rs/prost) with the GTFS-Realtime protobuf | |
| Opening hours | [opening-hours](https://github.com/remi-dupre/opening-hours-rs) | Parses OpenStreetMap `opening_hours` so "open now" works the same everywhere |
| Time zones | [chrono-tz](https://github.com/chronotope/chrono-tz) plus a time zone boundary lookup | Every place, stop and trip uses its own zone, as the web app does today |
| Password hashing | scrypt (as today) or Argon2id for new hashes | Existing hashes keep working |
| Logs and metrics | [tracing](https://github.com/tokio-rs/tracing), Prometheus text metrics | No personal data in either (see [privacy](#privacy)) |
| Configuration | One TOML file plus environment variables | Paths, enabled modules, engine addresses, limits |
| Sharing with apps | [UniFFI](https://github.com/mozilla/uniffi-rs) for Kotlin and Swift, [wasm-bindgen](https://github.com/rustwasm/wasm-bindgen) for the web | For the shared core only, not the server |

The code lives in a Cargo workspace in a new `server/` folder:

| Crate | Job |
| --- | --- |
| `wayline-model` | API types shared by all crates (places, routes, trips, coverage, packs, errors) |
| `wayline-core` | Code that also runs on devices: text normalisation, query parsing, ranking, category and opening-hours filters, pack reading |
| `wayline-search` | The server's worldwide index (tantivy) on top of `wayline-core` ranking |
| `wayline-places` | Place store, details, photos list, reviews summary, upstream caching |
| `wayline-routing` | Valhalla client and conversion to the Wayline route model |
| `wayline-transit` | MOTIS client (generated from MOTIS's OpenAPI spec), Transitous rules, live vehicles and alerts |
| `wayline-accounts` | Accounts, sessions, device tokens, OpenStreetMap and Wikimedia token exchange, sync |
| `wayline-server` | The axum program that wires the modules together |
| `wayline-build` | The data build command (replaces the place and index steps of `npm run data:prepare` over time) |
| `wayline-ffi` | UniFFI and WebAssembly bindings for `wayline-core` |

## The API

### Rules

- **Base path.** `/api/wayline/v1/`, under whatever prefix the site lives at. This avoids MOTIS's own `/api/v1/` paths while both run. The major version is in the path; `v2` would run beside `v1` until clients move.
- **Changes inside v1 are additive only.** New fields and endpoints are fine. Renaming or removing anything waits for v2. Clients ignore fields they don't know.
- **Described by OpenAPI 3.1.** The spec in `server/openapi.json` is the contract. Client code is generated from it: TypeScript types with [openapi-typescript](https://github.com/openapi-ts/openapi-typescript) for the web, Kotlin with [OpenAPI Generator](https://openapi-generator.tech/) (kotlinx.serialization) in `android/core`, Swift with [Swift OpenAPI Generator](https://github.com/apple/swift-openapi-generator) for iOS. Desktop apps come much later. They can use the web client or call `wayline-core` directly, so nothing in the API is web-only or phone-only.
- **JSON, UTF-8, SI units.** Distances in metres, durations in seconds, times in RFC 3339 with the local offset plus the IANA time zone name. Clients format units and clocks for the person.
- **Coordinates** are `[longitude, latitude]` in GeoJSON, and `lat` and `lon` query parameters elsewhere. Route shapes use encoded polylines with precision 6, as the clients already decode.
- **Language.** `Accept-Language` picks names and instructions where the data has them.
- **Stable IDs.** Places use OpenStreetMap IDs (`osm:node:123`, `osm:way:45`, `osm:relation:6`). Transit uses `feed:stop_id` and `feed:trip_id`. Other sources get their own prefix.
- **Errors** use [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details with a stable `type` per error, so apps can show the right message.
- **Paging** uses opaque `cursor` values.
- **Coverage is explicit.** Every answer that depends on regional data says when a place or route is outside coverage, instead of returning nothing.
- **Caching.** Read-only answers send `Cache-Control` and `ETag`. Answers that depend on the visitor's location or account send `no-store`.
- **Attribution.** Answers carry the sources they used (`attribution` list), so every client can show the right credits.

### Endpoints

| Area | Endpoint | What it does |
| --- | --- | --- |
| Server | `GET /meta` | Server version, API version, enabled modules, limits |
| | `GET /coverage` | Areas and what each offers (search, routing modes, transit, live data, packs), as GeoJSON with versions and source dates |
| Search | `GET /search` | Text search (`q`), with an optional focus point, map view (`bbox`), category, filters (open now, cuisine, price) and `cursor` |
| | `GET /search/suggest` | Search as you type: places, addresses, categories and recent-style suggestions, kept small and fast |
| | `GET /search/categories` | The category list with icons and filter options, so every client shows the same chips |
| | `GET /reverse` | What's at a point: nearest address, the place under the pin, and its admin areas |
| Places | `GET /places/{id}` | Full place details: names, kind, address, hours with "open now", contacts, subtitle, accessibility, "good to know" facts, last checked date, related places |
| | `GET /places/{id}/photos` | Photos with credits and licences (Commons and Panoramax) |
| | `GET /places/{id}/reviews` | Review summary and list from open review sources |
| | `GET /areas/{id}` | A neighbourhood, city or region with its outline and quick facts |
| Routing | `POST /routes` | Street routes for one or more modes (driving, cycling, walking) with stops and options (avoid tolls, highways, ferries), returned as Wayline routes: summary, legs, steps, shape, warnings |
| | `POST /routes/navigation` | The same request, answered in the OSRM shape with banner and voice instructions that Ferrostar reads, for turn-by-turn guidance |
| | `POST /isochrones` | Travel time areas |
| Transit | `POST /trips` | Transit plans with **Leave now**, **Depart at** and **Arrive by**, as Wayline trips. Says which source answered (local timetables or Transitous) |
| | `GET /transit/stops/{id}` | A stop or station with its lines grouped by kind |
| | `GET /transit/stops/{id}/departures` | Departure board, with realtime where available |
| | `GET /transit/trips/{id}` | One trip's stops and times |
| | `GET /transit/alerts` | Service alerts for a map view or a line |
| Live | `GET /live/vehicles` | Vehicle positions in a map view (snapshot) |
| | `GET /live` (WebSocket) | Subscribe to a map view or a stop, and receive vehicle and departure updates |
| Packs | `GET /packs` | Offline packs that can be installed, with areas, parts, sizes and versions |
| | `GET /packs/{id}/manifest` | One pack's files with hashes, source dates and attribution |
| Context | `GET /weather`, `GET /air-quality` | Cached forecasts for a rounded location |
| Accounts | `POST /account/sessions`, `DELETE /account/sessions/current`, `GET/PATCH/DELETE /account`, `POST /account/password` | Sign in, sign out, account settings |
| | `POST /account/osm`, `DELETE /account/osm` | Finish OpenStreetMap sign-in, link or unlink |
| | `POST /account/devices`, `DELETE /account/devices/{id}` | Tokens for native apps, one per device |
| Sync | `GET /sync/changes?since=`, `POST /sync/changes` | Saved places and lists (and Recents only if the person turns sync on) as a change log |
| Sign-in helpers | `POST /oauth/wikimedia/token` | Finish the Wikimedia sign-in for photo uploads |

The first version of each endpoint returns what today's clients already show. Later fields are additions.

### Routing and navigation

Two shapes on purpose:

- `POST /routes` and `POST /trips` return Wayline's own route and trip model for the directions panel: summary, alternatives, legs, steps, shape, transit legs, warnings and sources. All clients draw directions from this one model, whatever engine produced it.
- `POST /routes/navigation` returns the OSRM-shaped route with `banner_instructions` and `voice_instructions` that [navigation](navigation.md) already asks Valhalla for, because that is what Ferrostar parses on Android, iOS and the web. The backend still adds its own checks (coverage, limits, privacy) in front.

## Data pipeline and storage

`wayline-build` runs on a build machine, never on the serving host, and writes versioned artifacts:

1. **Inputs, pinned.** OpenStreetMap extracts (Geofabrik or the planet), the Protomaps basemap, timetables for MOTIS, and optional open datasets (Who's On First for admin areas, OpenAddresses, Wikidata for names and photos), each with its version, checksum and licence recorded.
2. **Places.** Read OpenStreetMap features, keep places, addresses, streets and admin boundaries, attach Wikidata names and photos, compute subtitles and kinds with the same tables the web app uses (`place-types.json`, `place-subtitles.json`), and rank importance (population, Wikipedia links, kind).
3. **Admin areas and addresses.** Build the boundary hierarchy for each place and address, the point-in-polygon index for reverse lookup, and street address interpolation where house numbers are missing.
4. **Indexes.** Write the server's tantivy index (all names, alternate and multilingual names, prefixes) and a SQLite place store with details. For each pack, write the regional SQLite database with an FTS5 index and the same ranking data.
5. **Routing and transit.** Build or fetch Valhalla tiles and MOTIS data for the areas that offer routing and transit, as today ([migration](migration.md)).
6. **Coverage and packs.** Write the coverage manifest and each pack's manifest (bounds, parts, file hashes, source dates, attribution).
7. **Publish.** Upload new files under new names first, then the manifests. The server picks up a new release only when every file in it is present and checks out, and can roll back to the previous one.

On the serving host, everything from the build is read-only. The only data the server writes is the accounts and sync SQLite file, the live transit snapshot in memory, and short-lived caches.

Start with full rebuilds per region, as the architecture doc says, and measure before adding minutely OpenStreetMap updates. Place details opened from a page can read the latest version from OpenStreetMap live (as the web app does outside the region today) and cache it, so fresh edits show without a rebuild.

## Worldwide coverage and offline packs

- **Online, worldwide.** The basemap is worldwide. Search and place details are worldwide once the build covers the planet. Routing and transit cover the areas listed in `/coverage`, and the API says so when a request falls outside them.
- **Coverage is data.** Areas are polygons in the coverage manifest, not rectangles in code. Any city or country gets the same features once its data is built. Today's `config/region.json` becomes one input to the build, not a list of special places in the apps.
- **Packs.** A pack is one area's set of parts: a PMTiles extract, a place database, and later a Valhalla tile extract and transit data. People can install several packs and update them separately. The existing per-file reuse on update stays.
- **Same answers offline.** Offline search and place details run `wayline-core` against the pack's database, with the same normalisation, ranking and filters as the server. Tests check that the server and a pack give the same top results for the same queries in the same area.
- **Offline routing later.** Valhalla runs on Android and iOS and reads the same tiles. Offline routing comes after offline search, once pack size and battery use are measured on real phones, as [the native plan](architecture.md#native-mobile-and-desktop) says.

## Code shared with the clients

Following Ferrostar's pattern, `wayline-core` is plain Rust with no server code, built three ways:

- **Server:** used directly by `wayline-search` and `wayline-places`.
- **Android and iOS:** through UniFFI as a Kotlin and a Swift package, for offline search, place details from packs, opening-hours checks and pack verification.
- **Web and desktop:** compiled to WebAssembly for offline search in the browser (replacing the TypeScript ranking in `place-search.ts` once results match), and, much later, linked directly in desktop apps.

Only logic that must give the same answer everywhere goes in the core. User interface, networking and storage stay native on each platform.

## Accounts, sign-in and sync

- **Same accounts as today.** The Rust service reads the existing SQLite file, keeps scrypt password hashes valid, keeps the same cookie rules (HttpOnly, Secure, SameSite=Lax, 60 days, only a hash stored), the same sign-in limits, and the JSON-only rule that blocks other sites ([accounts](accounts.md)).
- **Native apps** get a device token instead of a cookie: random, shown once, stored only as a hash, named after the device, revocable from the account page, and sent as `Authorization: Bearer`. No JWTs, so tokens can be revoked at once.
- **OpenStreetMap sign-in** keeps OAuth 2.0 with PKCE. Native apps use an app link or custom URL scheme as the redirect, and the server finishes the exchange with Wayline's registered client. The OpenStreetMap token goes back to the device and is never stored on the server.
- **Sync** is opt-in and covers saved places and lists first. Each change is a small record (create, update, delete) with a per-account sequence number, so devices fetch only what changed. Recents sync only if the person turns it on. Encrypting sync data on the device before upload is an open question.
- **No email, no tracking.** The account holds a username, password hash, linked OpenStreetMap id and name, device tokens and synced items. Nothing else.

## Privacy

These rules are part of the server, not just configuration:

- **No query logging by default.** Access logs hold method, route template (for example `/search`), status and time taken. Never query strings, coordinates, bodies or visitor addresses. A debug mode that logs more must be switched on explicitly and says so on startup.
- **Rate limits without storing addresses.** Limits use in-memory counters keyed by a keyed hash of the visitor address, rotated daily and never written to disk.
- **Nothing passed upstream that isn't needed.** Calls to Transitous, weather, air quality, Wikimedia and OpenStreetMap carry Wayline's `User-Agent` and contact, never the visitor's address, cookies or headers. Coordinates sent to weather and air quality are rounded first.
- **Location stays on the device** unless the person asks for something that needs it, such as directions from here.
- **Saved places and history stay on the device** unless the person turns on sync.
- **Self-hosting first.** Every upstream service is optional and can be turned off, and a host with no outbound internet still renders, searches and routes inside its coverage.
- **Clear credits.** The API returns attribution, and clients show which server and which sources answered, as [privacy and performance checks](architecture.md#privacy-and-performance-checks) already require.

## Performance targets

Measured on the live server class (one small machine) with a fixed set of queries in several cities, and recorded with each release. These are starting targets to calibrate in phase 1.

| Measure | Target |
| --- | --- |
| Search as you type, server time | p95 under 30 ms |
| Full search with filters, server time | p95 under 80 ms |
| Place details | p95 under 50 ms from the place store, 400 ms when OpenStreetMap is read live |
| Reverse lookup | p95 under 20 ms |
| Street route preview, including Valhalla | p95 under 500 ms |
| Transit plan, including MOTIS | p95 under 1 s locally |
| Live vehicles for a view | Updates within 5 s of the feed |
| Server memory, regional data, without Valhalla and MOTIS | under 300 MB resident |
| Server start with a new data release | under 5 s (indexes are memory-mapped, not loaded) |
| Throughput on 2 CPU cores | at least 200 search requests a second |

Benchmarks run in CI on a small fixture area, and on the real host before each release.

## Deployment

- **One binary, one NixOS module.** The repo gets a Nix package for `wayline-server` and `wayline-build`, and a NixOS module (`services.wayline`) that writes the configuration, runs the server as a locked-down systemd service (dynamic user, read-only data, no new privileges), and sets up the Caddy routes. Valhalla and MOTIS keep their own services. Docker images come second, for hosts without Nix.
- **Behind Caddy.** Caddy keeps serving static files and PMTiles and forwards `/api/wayline/` to the server. During the migration, Caddy also keeps today's paths so the live demo keeps working.
- **Small hosts.** The default configuration fits one machine with Valhalla and MOTIS beside it. Modules that a host doesn't need are switched off, and their memory is never used.
- **Builds elsewhere.** Data builds run on a separate, bigger machine (or a CI job) and are copied to the host as finished releases.
- **Several regions later.** Each region runs the same binary with its own data release. The coverage manifest lists each region's API address, so clients send routing and transit requests to the region that covers them. The serving nodes keep no state except accounts, which stay on one primary and are reached through it. Search and place data are read-only and can be copied anywhere, including object storage, as Airmail does.
- **Upgrades.** The server keeps serving the previous data release until the new one is complete, and keeps the previous API version until clients have moved.

## Testing

- **Unit tests** in every crate (`cargo test`), with `cargo fmt` and `cargo clippy` in CI.
- **Contract tests.** CI regenerates the OpenAPI spec and fails if it differs from the committed one. It also generates the TypeScript, Kotlin and Swift clients from it and compiles them, so a breaking change can't slip in.
- **Engine fakes.** Valhalla and MOTIS answers are recorded once and replayed in tests, so CI doesn't need either engine. A nightly job runs against real engines on a tiny extract.
- **Search quality fixtures.** Known queries with expected top results in several cities and countries, with different scripts, accents, misspellings, alternate names and categories. Any city can be added. No fixture depends on one city.
- **Offline parity tests.** The same queries against the server index and a pack must give the same top results.
- **Privacy tests.** Run requests through the server and check that logs and metrics contain no query text, coordinates or addresses.
- **Load tests** before each release with a recorded mix of requests, checked against the [targets](#performance-targets).
- **Migration tests.** For each moved endpoint, compare the new answer with the old service's answer for the same requests before switching clients.

## Migration plan

Each phase leaves the live demo working. Old paths stay in Caddy until every client has moved, and then they are removed in their own pull request.

| Phase | What happens | Done when |
| --- | --- | --- |
| **0. Foundation** | Create the `server/` workspace, `GET /meta`, health check, configuration, logging without personal data, OpenAPI generation, Rust CI, Nix package and NixOS module, a Caddy route for `/api/wayline/` | The server runs on the live host beside today's services and CI checks the spec |
| **1. Small services move in** | Port accounts from Node (same SQLite file and cookies), the Wikimedia token exchange, and weather and air quality caching. Keep `/api/account/*` as an alias | Web accounts work through the Rust server and the Node accounts service is stopped |
| **2. Routing** | `POST /routes`, `POST /routes/navigation` and `POST /isochrones` over Valhalla, with the Wayline route model. Web and Android directions move to it | Clients no longer call `/api/valhalla/*` |
| **3. Transit** | `POST /trips` and stop, departure, trip and alert endpoints over MOTIS, with the Transitous rules ported from the gateway. Live vehicles and alerts move from the Node poller into the server, with snapshot and WebSocket delivery | Clients no longer call `/api/v6/*`, the transit gateway and vehicle poller are stopped |
| **4. Search and places** | `wayline-build` builds the place store, admin areas and tantivy index. `/search`, `/search/suggest`, `/search/categories`, `/reverse`, `/places/{id}` and `/areas/{id}`. Web search uses the server when online. Search reaches places outside the old region | Search and place pages work the same in any covered city on web and Android, and MOTIS's geocoder is no longer used by clients |
| **5. Shared core and packs** | Move ranking and filters into `wayline-core`. Build packs with their own place database. `/packs` and `/coverage`. Web offline search uses WebAssembly; Android uses UniFFI. People can install several packs | Offline search gives the same top results as the server, and the browser's TypeScript index is retired |
| **6. Native apps and sync** | Device tokens, native OpenStreetMap sign-in, `/sync` for saved places and lists. Generated Kotlin client in Android. The iOS app starts on the generated Swift client and the shared core | Android and iOS sign in and sync saved places through the API |
| **7. Several regions and offline routing** | Coverage-aware routing between regional servers, published pack releases for self-hosters, and offline routing with Valhalla on phones once measured | A second region serves from its own host, and one platform routes offline |
| **8. Desktop apps, much later** | Desktop apps for Windows, macOS and Linux, started well after the iOS app is out. They use the same API and the shared core, and choose between the web UI in a native shell and a native map view at that point | One desktop app installs on all three systems, searches offline from a pack, and signs in and syncs through the API |

Phases 1, 2 and 3 can run in parallel once phase 0 is done. Phase 4 needs phase 0. Phase 5 needs phase 4. Phase 6 needs phase 1 and phase 4. Phase 7 needs phases 3 and 5. Phase 8 needs phase 6 and a shipped iOS app, and is far down the line.

## Open questions

- Whether the worldwide search index fits the live host, or needs a separate search host or object storage. Measure in phase 4 with a full planet build.
- Whether to keep MOTIS's geocoder as a fallback for addresses where our own index is thin.
- Whether saved places should be encrypted on the device before sync, which would stop the server from ever reading them.
- When it becomes worth replacing PMTiles serving with Martin for some layers (live closures, fresh edits).
- How to share pack downloads between Wayline hosts, so one host's packs can be installed against another host.
