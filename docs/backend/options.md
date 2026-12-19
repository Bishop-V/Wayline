# Options weighed

For each big choice: what was considered, what the plan picks, what the pick costs, and what would make us change it. Each choice is behind a trait or a boundary where that's practical, so changing one later doesn't mean rewriting the rest.

## Contents

- [Summary](#summary)
- [Language](#language)
- [One process or several services](#one-process-or-several-services)
- [Web framework](#web-framework)
- [API style](#api-style)
- [API contract: code-first or spec-first](#api-contract-code-first-or-spec-first)
- [Search engine](#search-engine)
- [Storage](#storage)
- [Street routing engine](#street-routing-engine)
- [Transit engine](#transit-engine)
- [Map tiles](#map-tiles)
- [Live updates to clients](#live-updates-to-clients)
- [Logic shared with the apps](#logic-shared-with-the-apps)
- [Deployment](#deployment)
- [What we learned from other open source backends](#what-we-learned-from-other-open-source-backends)

## Summary

| Choice | Pick | Main alternatives | Change if |
| --- | --- | --- | --- |
| Language | Rust | Node and TypeScript, Go, Kotlin on the JVM | Never for the core; a module could be another language behind HTTP if a library forces it |
| Process model | One process, modules behind a trait | Separate services | One module needs its own scaling or a different machine |
| Framework | axum | actix-web, poem, Loco, dropshot | axum stops being maintained |
| API style | REST and JSON with OpenAPI | gRPC, Connect, GraphQL | Clients need streaming RPCs that WebSocket doesn't cover |
| Contract | Code-first with utoipa, spec committed and checked | Spec-first with generated server stubs | utoipa can't describe something we need |
| Search | Own index on tantivy, Photon as optional fallback | Meilisearch, Photon, Nominatim, Pelias | Our index can't reach acceptable quality after phase 4 |
| Storage | SQLite now, PostgreSQL with PostGIS on a bigger server | PostgreSQL from the start | Wayline moves to a bigger server (planned), or several servers must write accounts at once |
| Street routing | Valhalla | OSRM, GraphHopper | Never likely; the trait allows a second engine |
| Transit | MOTIS | OpenTripPlanner, our own router | MOTIS stops covering a need |
| Tiles | Static PMTiles | Martin, a tile server | Live tile layers are needed |
| Live updates | WebSocket plus snapshots | Server-sent events, polling | Proxies in the way block WebSockets |
| Shared logic | Rust core through UniFFI and WebAssembly | Rewrite per platform, Kotlin Multiplatform | The WebAssembly size or start time is too high for the web |
| Deployment | Nix package and NixOS module | Docker Compose, Kubernetes | A host can't run Nix; Docker images come second anyway |

## Language

| Option | For | Against |
| --- | --- | --- |
| **Rust (pick)** | Low, steady memory use and latency on a small host, no garbage-collector pauses. One static binary that packages cleanly for NixOS. The same code compiles for the server, for phones (UniFFI) and for the browser (WebAssembly), which is what makes offline answers match online ones. tantivy, the strongest embedded search library we could use, is Rust. Catenary, Airmail and Radar's geocoder show Rust working for this kind of service | Slower to write than TypeScript, longer compile times, a smaller pool of contributors. The strict compiler catches many mistakes before review, which helps people and coding agents alike |
| Node and TypeScript (today's scripts) | Already used, same language as the web app, fastest to write | No good embedded search library at planet scale. Higher memory per request. Logic can't be shared with native apps without shipping a JavaScript runtime. Today's scripts are small and would mostly be rewritten anyway |
| Go | Simple, fast to compile, good HTTP tooling | No path to share logic with phones and the browser at the same quality. Search would mean Bleve or an external engine |
| Kotlin on the JVM | Could share code with Android | Not with iOS or the web without Kotlin Multiplatform's limits, more memory, and Java engines (Photon, OpenTripPlanner) show the memory cost |

**Cost of the pick:** Rust experience becomes a requirement for server work. Mitigated by small crates, guides per crate and generators for the common tasks ([agent workflow](agent-workflow.md)).

## One process or several services

[Catenary](https://github.com/catenarytransit/catenary-backend) runs a dozen programs (timetable import, realtime ingest and processing, an HTTP API, a WebSocket server, routing) on PostgreSQL with PostGIS, Elasticsearch and etcd. That suits a project serving the world's transit with many machines.

Wayline picks **one process made of modules** because it runs on one small NixOS machine today, and every extra service is another thing to deploy, monitor and keep in step. The design keeps the door open: modules don't depend on each other, talk through traits and own their own data, so any module can later run as its own process behind the same API with a thin adapter. Radar's geocoder moved the other way, from Elasticsearch and MongoDB to one Rust process, for speed and simpler operations ([Radar](https://radar.com/blog/high-performance-geocoding-in-rust)).

The same binary also spreads over several small hosts: each runs only the modules and engines it has room for, and front doors forward paths between them over a private network ([many small servers](many-servers.md)).

**Cost of the pick:** a crash would take every module down. Mitigated by the panic catcher in the middleware, systemd restarts, and keeping engines (Valhalla, MOTIS) in their own processes.

## Web framework

| Option | Notes |
| --- | --- |
| **axum (pick)** | Maintained by the tokio team. Built on tower, so timeouts, limits, compression, tracing and rate limiting are shared middleware that also works with reqwest and connect-rust. Handlers are plain async functions with typed extractors. utoipa has first-class support. Very widely used, with a large set of examples |
| actix-web | Mature and very fast, with its own runtime model and middleware system. Benchmarks put it close to axum; neither would be our bottleneck. Less shared middleware with the rest of the tokio ecosystem |
| poem with poem-openapi | Generates OpenAPI from the routes themselves. Smaller community |
| Loco | Rails-like framework on axum with an ORM and generators. More structure than we need, and its ORM assumes a database server |
| dropshot | Spec-first-friendly framework from Oxide that generates OpenAPI from handlers. Smaller ecosystem, its own conventions |

**Cost of the pick:** none significant. Framework code stays in handlers and `wayline-server`, so a change would touch only those layers.

## API style

| Option | For | Against |
| --- | --- | --- |
| **REST and JSON with OpenAPI 3.1 (pick)** | Works with plain `fetch`, curl, browser dev tools, CDNs and HTTP caching (`ETag`, `Cache-Control`). Generators exist for TypeScript, Kotlin and Swift. Easy for self-hosters and other apps to call. MOTIS and Transitous already use it | Less strict than protobuf. Streaming needs a WebSocket on the side |
| gRPC with tonic | Strong typing, fast binary encoding, streaming | Browsers can't call it directly; needs gRPC-Web and a proxy. No HTTP caching. Harder to debug |
| Connect with [connect-rust](https://buf.build/blog/connect-rust-joins-the-connect-project) | Speaks Connect, gRPC and gRPC-Web from one tower service that mounts in axum, and works from browsers over plain HTTP | Pre-1.0 in Rust (August 2026), protobuf tooling for every client, weaker HTTP caching for reads. Worth revisiting if v2 ever needs typed streaming |
| GraphQL with async-graphql | Clients pick fields. OpenTripPlanner uses it | Caching by query is hard, costly queries need limits, and our screens map well to fixed endpoints |

**Cost of the pick:** we have to enforce compatibility ourselves, which the breaking-change check does.

## API contract: code-first or spec-first

- **Code-first with utoipa (pick).** The Rust types and handlers are the source, the spec is generated and committed, and CI fails if they drift. Contributors change one place. Agents can follow the compiler.
- **Spec-first.** Write `openapi.yaml` by hand and generate server stubs. Keeps the contract readable on its own, but generated Rust server code is clumsy, and two sources of truth drift.
- **Breaking-change check.** Either way, CI compares the spec with `main` using an OpenAPI diff tool such as [oasdiff](https://github.com/oasdiff/oasdiff) and blocks breaking changes inside v1.

## Search engine

The hardest choice, because search is Wayline's main product feature and must also work offline.

| Option | Planet cost | For | Against |
| --- | --- | --- | --- |
| **Own index on tantivy (pick)** | To be measured in phase 4. Memory-mapped, so memory use is mostly the operating system's page cache | Embedded in the server: no extra service, opens in milliseconds. Full control of ranking, categories, opening-hours filters and multilingual names. The same ranking code runs offline from `wayline-core`. [Airmail](https://github.com/ellenhp/airmail) shows a planet geocoder on tantivy can run on very little hardware, and Radar runs tantivy in-process for its commercial geocoder | We build and tune geocoding ourselves: address parsing, admin hierarchy, interpolation. That's the bulk of phase 4 |
| Photon, self-hosted | About 95 GB of disk for the planet, 64 GB of memory recommended, Java 21 and OpenSearch ([Photon](https://github.com/komoot/photon), [1.0 release](https://nominatim.org/2026/02/11/photon-1.0-released.html)) | Proven OpenStreetMap search as you type, typo tolerance, many languages, weekly prebuilt dumps | A second large service on a small host. Ranking and categories are Photon's, not ours, and nothing of it runs offline. **Kept as an optional fallback**, which is how Wayline already uses Photon's public server. Too large for the live host today, so self-hosting it is a [long-term item](port-plan.md#long-term-after-the-port) |
| Nominatim | At least 1 TB of disk and 128 GB of memory for the planet, about 2.5 days to import ([install guide](https://nominatim.org/release-docs/latest/admin/Installation/)) | The reference OpenStreetMap geocoder, best address handling | Far beyond the live host. Not built for search as you type |
| Pelias | Elasticsearch plus several Node services | Good split of the problem (admin areas, address parsing, interpolation) | Several services and Elasticsearch to run |
| Meilisearch | Runs as its own server ([limits](https://www.meilisearch.com/docs/resources/help/known_limitations.md)) | Fast typo-tolerant search with geo filters, easy to run | A general search server with no geocoding: no admin hierarchy, no address logic. A second service, and nothing of it runs offline |
| Typesense | Similar to Meilisearch, keeps the index in memory | Fast | Memory grows with the index; same gaps as Meilisearch |

**Cost of the pick:** the largest phase of the port, and search quality depends on our own tuning. Mitigated by search quality fixtures from the start, the comparison step, and the Photon fallback until our index is good enough.

## Storage

| Option | For | Against |
| --- | --- | --- |
| **SQLite (pick)** | No server to run or back up separately, one file per store, fast reads, already used by today's accounts. The same schema runs inside packs on phones. Write-ahead log handles our write load easily | One writer at a time per file, and only one machine can write. Spatial queries need our own R-tree instead of PostGIS |
| PostgreSQL with PostGIS | Rich spatial queries, many writers, replication. Catenary and Nominatim use it | A database server on the host, more memory, separate backups and upgrades. Little of our data needs writes: search and places are read-only releases |

**Decision:** SQLite by default on every server. PostgreSQL with PostGIS is an option for servers that outgrow it, such as a big public server with many accounts and reviews or one running several copies of the server at once. Most servers will never need it. When it's built is a [long-term item](port-plan.md#long-term-after-the-port) ([decision 0014](decisions/0014-sqlite-default-postgresql-option.md)).

**Keeping that option small:** accounts and sync go through the `AccountStore` trait and use [sqlx](https://github.com/launchbadge/sqlx), which speaks both SQLite and PostgreSQL. Their SQL sticks to what both databases support, and schema changes are numbered migration files. Adding it then means a PostgreSQL implementation of the trait, a one-time copy of the data for a server that switches, and PostGIS taking over spatial lookups from the in-memory index on those servers.

## Street routing engine

- **Valhalla (pick).** Already in use. Tiled graph that also runs on phones for offline routing, isochrones, many costing options, MIT licence.
- **OSRM.** Very fast for fixed profiles, but changing a profile needs a rebuild, and it doesn't fit phones as well.
- **GraphHopper.** Strong and flexible, with an Apache-licensed core, but Java and heavier on memory than Valhalla for the same area.

## Transit engine

- **MOTIS (pick).** Already in use, low memory, OpenAPI spec, and Transitous runs it as a community service with a free tier.
- **OpenTripPlanner.** Mature and featureful, with a GraphQL API, but needs much more memory and is Java.
- **Our own router**, as Catenary is building. A research project; not worth it while MOTIS covers our needs.

## Map tiles

- **Static PMTiles (pick).** Already in use. Range requests from Caddy or any CDN, cheap and cacheable, and the same files work offline.
- **[Martin](https://github.com/maplibre/martin).** A Rust tile server for PostGIS, PMTiles and MBTiles. The plan's choice if live tile layers (closures, fresh edits) are ever needed, beside the static basemap.

## Live updates to clients

- **WebSocket plus snapshot endpoints (pick).** One connection carries vehicles, departures and alerts for what a client subscribed to. Snapshots serve the first paint and clients that can't keep a socket.
- **Server-sent events.** Simpler, one-way, works through more proxies. A good fallback if WebSockets are blocked somewhere, and cheap to add later on the same module.
- **Polling.** What the web app does today. Wasteful at scale and slower to update.

## Logic shared with the apps

- **Rust core through UniFFI and WebAssembly (pick).** One implementation of normalisation, ranking, filters and pack reading for every platform. [Ferrostar](https://stadiamaps.github.io/ferrostar/architecture.html) uses the same pattern for navigation.
- **Rewrite per platform.** Each app copies the logic, and the copies drift. This is the problem today with search in TypeScript.
- **Kotlin Multiplatform.** Shares with Android and iOS, but not with the server, and its web target is weaker.

## Deployment

- **Nix package and NixOS module (pick).** The live host is NixOS. A module gives a reproducible, locked-down service and puts Caddy routes and settings in one place.
- **Docker images.** Built second, for hosts without Nix.
- **Kubernetes.** Not needed for one machine. The stateless design lets it work later without changes.

## What we learned from other open source backends

| Project | What it is | What Wayline takes | What Wayline does differently |
| --- | --- | --- | --- |
| [Catenary](https://github.com/catenarytransit/catenary-backend) | Rust transit backend: separate programs for timetable import, realtime ingest and processing, an HTTP API, a WebSocket server and its own router, on PostgreSQL with PostGIS, Elasticsearch and etcd | Rust for the whole server. Keep timetable import, realtime processing and delivery as separate stages. Stream live vehicles over a socket. Match transit stops to OpenStreetMap stations | One process with embedded storage, and MOTIS instead of our own router |
| [Headway](https://github.com/headwaymaps/headway) | Self-hostable maps stack: Planetiler tiles, Pelias, Valhalla, OpenTripPlanner and a web frontend | A stack anyone can host. Builds run on a bigger machine than serving | Our own API in front, so clients never see the engines |
| [MOTIS](https://github.com/motis-project/motis) and [Transitous](https://transitous.org/api/) | C++ transit and street routing, geocoding and tiles with an OpenAPI spec; Transitous is a free community instance | Keep MOTIS. Generate its client from its spec. Keep the Transitous rules | Clients stop calling MOTIS directly |
| [Valhalla](https://github.com/valhalla/valhalla) | C++ routing with a tiled graph, isochrones, matrices, map matching; runs on phones | Keep it, and use its tiles for offline routing later | Clients stop calling it directly |
| [OpenTripPlanner](https://github.com/OpenTripPlanner/OpenTripPlanner) | Java multimodal planner with GraphQL | One schema for all clients, generated code everywhere | OpenAPI and REST |
| [Photon](https://github.com/komoot/photon) | Java geocoder on OpenSearch | Search features to match: prefix, typo tolerance, multilingual names, location bias | Embedded Rust index; Photon only as fallback |
| [Nominatim](https://nominatim.org/release-docs/latest/develop/overview/) | OpenStreetMap's own geocoder on PostgreSQL | How to rank by importance and build addresses from boundaries | No PostgreSQL |
| [Pelias](https://github.com/pelias/pelias) | Node geocoder on Elasticsearch with separate admin, parsing and interpolation services | The same split of the problem | One Rust process |
| [Airmail](https://github.com/ellenhp/airmail) | Pure Rust geocoder on tantivy that can read its index from object storage | Proof that tantivy suits a cheap planet geocoder | Categories, opening hours and place details on top |
| [Radar's geocoder](https://radar.com/blog/high-performance-geocoding-in-rust) | Commercial geocoder rewritten as one Rust process with tantivy in-process | One process, in-process indexes, memory-mapped data, offline-built versioned releases | Open source and open data only |
| [Martin](https://github.com/maplibre/martin) | Rust tile server | Fallback for live tile layers | Not needed at first |
| [PMTiles](https://docs.protomaps.com/pmtiles/) | One-file tile archives over range requests | Keep for basemap and packs | Already used |
| [CoMaps](https://wiki.openstreetmap.org/wiki/CoMaps) | Offline-first apps with one shared C++ core | One core everywhere; packs update without app releases | Rust core, online and offline |
| [OsmAnd OBF](https://docs.osmand.net/docs/technical/osmand-file-formats/osmand-obf) | One offline file per region with several parts | Packs list their parts | Separate files reused between versions |
| [Ferrostar](https://stadiamaps.github.io/ferrostar/architecture.html) | Navigation SDK with a Rust core shared through UniFFI | The pattern for `wayline-core` | Same pattern for search and packs |
