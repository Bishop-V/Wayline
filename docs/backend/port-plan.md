# Port plan

How every part of today's Wayline moves onto the Rust server, in what order, and how the live site keeps working the whole way.

## Contents

- [Every feature today and where it goes](#every-feature-today-and-where-it-goes)
- [How the web app keeps working during the move](#how-the-web-app-keeps-working-during-the-move)
- [Phases](#phases)
- [Long term, after the port](#long-term-after-the-port)
- [Definition of done for a phase](#definition-of-done-for-a-phase)
- [Risks and how each is handled](#risks-and-how-each-is-handled)
- [Open questions](#open-questions)

## Every feature today and where it goes

| Feature | Today | After the port | Phase |
| --- | --- | --- | --- |
| Map tiles and basemap | PMTiles served by Caddy, listed in `offline-assets.json` | Unchanged. Listed by `/coverage` and `/packs` | 5 |
| Map detail layers (traffic lights, parking, restrooms, indoor) | Files from `data:prepare`, read by [map-details.ts](../../src/map-details.ts) and [indoor.ts](../../src/indoor.ts) | Still static files, built by a `wayline-build` stage and listed in the release | 5 |
| Imagery, terrain, wildfire, street photo tiles | Browser loads them from their providers | Unchanged: third-party tile layers stay direct | none |
| Air quality grid | Browser calls the provider in [map-layers.ts](../../src/map-layers.ts) | `GET /air-quality` for a view, cached and with rounded positions | 1 |
| Weather | Caddy proxies MET Norway at `/api/weather` | `GET /weather`, cached by rounded location | 1 |
| Wikimedia sign-in | Caddy proxies the token exchange | `POST /oauth/wikimedia/token` | 1 |
| Accounts, OpenStreetMap link | Node service [accounts.mjs](../../scripts/accounts.mjs), SQLite, `/api/account/*` | `accounts` module on the same SQLite file and cookies; `/api/account/*` kept as an alias until the web app moves | 1 |
| Worldwide name search | Node middleware [geocoder.mjs](../../scripts/geocoder.mjs) passing to Photon at `/api/geocode` | `search` module's Photon adapter, with the same cache, spacing and rounding. Serves `/api/geocode` as an alias first, then feeds `/search` | 1, then 4 |
| Street routes, navigation, travel time areas | Browser calls Valhalla at `/api/valhalla/*` ([valhalla.ts](../../src/valhalla.ts)) | `POST /routes`, `/routes/navigation`, `/isochrones` | 2 |
| Transit plans | Browser calls MOTIS, or the Transitous gateway ([transit-gateway.mjs](../../scripts/transit-gateway.mjs)), at `/api/v6/plan` | `POST /trips` with the Transitous rules in Rust | 3 |
| Departure boards, station pages | MOTIS `/api/v6/stoptimes`, grouped in the browser ([departure-board.ts](../../src/departure-board.ts)) | `/transit/stops/{id}` and `/departures`, grouped on the server | 3 |
| Live vehicles, alerts | Node poller [live-vehicles.mjs](../../scripts/live-vehicles.mjs) writes files Caddy serves | `live` module: snapshot endpoints and WebSocket | 3 |
| Region place search, categories, cuisine and open-now filters | Browser downloads the place catalog and ranks in TypeScript ([places.ts](../../src/places.ts), [place-search.ts](../../src/place-search.ts)) | `/search`, `/search/suggest`, `/search/categories` online; `wayline-core` in WebAssembly offline | 4, then 5 |
| Address search and reverse lookup | MOTIS geocoder `/api/v1/geocode`, `/api/v1/reverse-geocode` | `/search` and `/reverse` from Wayline's index | 4 |
| Place details | Catalog files plus live calls to OpenStreetMap ([osm-details.ts](../../src/osm-details.ts)) | `GET /places/{id}` | 4 |
| Area pages | Browser calls Nominatim, Wikidata and Wikipedia ([admin-areas.ts](../../src/admin-areas.ts)), plus `areas.geojson` | `GET /areas/{id}` | 4 |
| Reviews | `place-reviews.json` plus Mangrove from the browser ([reviews.ts](../../src/reviews.ts)) | `GET /places/{id}/reviews` | 4 |
| Photos | Commons and Panoramax from the browser | `GET /places/{id}/photos` for the list; images still load from their hosts | 4 |
| OpenStreetMap edits and notes | Browser to OpenStreetMap with the person's token ([osm-api.ts](../../src/osm-api.ts)) | Unchanged. After a save, the client calls `POST /places/{id}/refresh` so the server's copy is fresh | 4 |
| Commons uploads | Browser to Commons with the person's token | Unchanged | none |
| Offline downloads | `offline-assets.json` and the service worker | `/packs` and pack manifests; several packs at once | 5 |
| Saved places, lists, Recents | On the device only | Still on the device; opt-in sync through `/sync` | 6 |
| Embeds | Static pages using the same data | Use the API like the main app | 4 |
| Android app | MOTIS endpoints and `offline-assets.json` through `WaylineApi.kt` | Generated Kotlin client and UniFFI core | 2 to 6 |

## How the web app keeps working during the move

The port follows one pattern for every feature, so each switch is small, checked and reversible:

1. **The server answers beside the old path.** The new endpoint goes live on the server while the old path keeps answering. Caddy routes both.
2. **Old paths can be served by the server too.** Where an old path is simple (`/api/geocode`, `/api/weather`, `/api/account/*`), the server serves it as a compatibility route outside the v1 spec, so Caddy can point that path at Rust and the Node service can stop, with no change in the browser. Compatibility routes live in one file, `wayline-server/src/legacy.rs`, so they are easy to find and remove.
3. **Compare before switching.** `cargo xtask compare <feature>` sends a fixed set of test requests (from fixtures, never from real visitors) to the old and the new path and reports every difference. Search compares the top results; routing compares durations and distances within a tolerance. A switch needs a clean comparison or a written reason for each difference.
4. **Switch the client behind a setting.** The web app reads `server_features` from a small settings file that Caddy serves and the app fetches when it starts, so switching a feature on or off needs no rebuild, one name per feature (`routes`, `trips`, `search` and so on). With a feature on, the client uses the v1 endpoint. With it off, or when the server says `module-disabled`, it uses the old code path. Turning a feature off again is the rollback.
5. **Watch, then remove.** After a feature has run on the server on the live site without errors, a separate pull request removes the old client code, the old Caddy route and any Node script it replaces, and updates [moving a server](../migration.md).

The Android app follows the same pattern with a Kotlin setting. The iOS app starts now in step with Android (see [Native apps](../native-apps.md)), using generated v1 client endpoints where they exist and today's endpoints (kept in one place so they are easy to swap) where v1 has none yet.

## Phases

Phases 1, 2 and 3 can run in parallel once phase 0 is done, and phase 4 can start then too. Each phase lists its pull requests in the order they land. Sizes are rough: S is a day or two of work, M about a week, L several weeks.

### Phase 0: Foundation (M)

Everything later phases build on. No feature moves yet.

1. Create the `server/` workspace with `wayline-model`, `wayline-kit`, `wayline-server` and `xtask`, workspace lints, `rust-toolchain.toml`, and `cargo-deny` settings.
2. `Module` trait, configuration loading and validation, the middleware stack, `/meta`, `/healthz`, `/readyz`, the privacy wrapper types and the logging and metrics setup ([operations](operations.md)).
3. OpenAPI generation, `server/openapi.json`, the breaking-change check, and `clients/typescript` with a typed fetch wrapper in the web app. The types already carry what [federation](community-servers.md#what-the-port-builds-phase-by-phase) needs: the server document in `/meta` and at `/.well-known/wayline-server`, a `source` on every answer, namespaced ids with domain server ids, open CORS on public reads, and the `overlay` kind.
4. The `wayline` command for operators (`init`, `check`, `doctor`, `serve`), a container image and an operator guide, so others can run a server ([federation](federation.md#running-your-own-server)).
5. CI workflow for the server, `cargo xtask check`, and the docs skeleton: a guide per crate and the `new-module` and `new-endpoint` generators ([agent workflow](agent-workflow.md)).
6. Nix package and `services.wayline` NixOS module, a Caddy route for `/api/wayline/`, and the server running on the live host beside today's services. The module takes a list of roles per host and every engine address as a setting, so later hosts need no change to it ([many small servers](many-servers.md#what-this-changes-in-the-port-plan)).

Done when the server runs on the live host, `/api/wayline/v1/meta` answers through Caddy, and CI checks the spec and the crate boundaries.

### Phase 1: Small services (M)

1. `context` module: weather, air quality and the Wikimedia token exchange, with compatibility routes for `/api/weather` and the token path.
2. `search` module's Photon adapter, porting [geocoder.mjs](../../scripts/geocoder.mjs) rule for rule (one request a second to the public server, cache, rounded positions, no visitor headers), serving `/api/geocode` as a compatibility route.
3. `accounts` module on the existing SQLite file: same password hashes, cookies, limits and JSON-only rule, with `/api/account/*` as a compatibility route. The Node accounts service stops.
4. Web app moves to the v1 paths for these, and the compatibility routes are removed.

Done when no Node service is needed for weather, worldwide search or accounts.

### Phase 2: Routing (M)

1. `routing` module with the `RoutingEngine` trait and the Valhalla adapter, and the Wayline route model in `wayline-model`.
2. `POST /routes`, `POST /routes/navigation`, `POST /isochrones`, with recorded Valhalla answers as test fixtures.
3. Comparison against direct Valhalla calls, then the web app's directions, navigation and travel time tool move over. Then Android.
4. Remove the `/api/valhalla/*` Caddy routes.

### Phase 3: Transit and live data (L)

1. `transit` module with the `TransitEngine` trait and a MOTIS client generated from MOTIS's OpenAPI spec.
2. `POST /trips` with the Transitous rules ported from the gateway (daily limit, contact `User-Agent`, no visitor address upstream, credits).
3. Stop, departure and trip endpoints, with the grouping of lines by kind of service moved from the browser to the server.
4. `live` module: GTFS-Realtime polling, snapshot endpoints, alerts, then the WebSocket.
5. Web and Android move over. The transit gateway and vehicle poller stop.

### Phase 4: Search and places (L)

The biggest phase, and the one that makes search worldwide.

1. `wayline-build` with the `inputs`, `places`, `admin-areas`, `addresses`, `search-index` and `place-store` stages, checked against today's place catalog on the test area.
2. `/reverse` and `/search/categories`.
3. `/search` and `/search/suggest` with the Photon fallback outside coverage, search quality fixtures in several countries and scripts, and the comparison against today's browser search.
4. `/places/{id}`, `/areas/{id}`, `/places/{id}/photos`, `/places/{id}/reviews`, replacing the browser's calls to Nominatim, Wikidata, Wikipedia and Mangrove.
5. Web search and place pages move over, then Android. MOTIS's geocoder is no longer used by clients.
6. Measure index size, memory and build time per region on the live host, and work out what a planet build would need. A planet build waits for a machine that can hold it; until then the Photon fallback stays on for the rest of the world.

### Phase 5: Shared core and packs (L)

1. Move normalisation, ranking and filters into `wayline-core`, used by the `search` module, with no change in results.
2. `wayline-ffi`: WebAssembly build for the web, UniFFI for Android.
3. Pack stages in `wayline-build`, `/coverage`, `/packs`, pack manifests, and the map detail stage.
4. Web offline downloads use packs and the WebAssembly core. The browser's TypeScript index is retired. Android offline search uses the core.
5. Server discovery, coverage checks, ranking and merging in `wayline-core`, with Wayline's own server as the only entry in the built-in list ([community servers](community-servers.md#the-plan)).

### Phase 6: Native apps and sync (L)

Device tokens, native OpenStreetMap sign-in, `/sync` for saved places and lists, and moving both Android and iOS fully onto the generated v1 clients (Kotlin and Swift) and the shared core. (The iOS app itself starts earlier, in step with Android.)

### Phase 7: Several regions and offline routing (L)

Several hosts and areas ([many small servers](many-servers.md)), which can start earlier, as soon as one engine's data outgrows the host it is on. Coverage-aware routing between regional servers, published pack releases for self-hosters, and offline routing with Valhalla on phones once measured. Federation opens to other operators here: the signed registry, self-registration, add-by-link and the block list, with Wayline's own regions as the first entries ([community servers](community-servers.md#the-plan)).

### Phase 8: Desktop apps, much later

Desktop apps for Windows, macOS and Linux, well after the iOS app ships, on the same API and core.

## Long term, after the port

Work the plan wants after the port, mostly because today's hardware can't hold it yet. None of it blocks a phase.

- **PostgreSQL with PostGIS as an option.** SQLite stays the default. PostgreSQL suits a big public server with many accounts and reviews, or one running several copies of the server at once (several writers, replication, spatial queries in the database, live tile layers through Martin), but a database server is too much for most hosts, today's included. When it's built: add a PostgreSQL `AccountStore` that an operator picks in settings, a one-time copy of accounts and sync for a server that switches, and PostGIS for place and area lookups on those servers. When is still to be decided. Until then, new server queries stay portable between the two ([storage](options.md#storage), [decision 0014](decisions/0014-sqlite-default-postgresql-option.md)).

- **Delegated regional registries** for community servers, once one registry has too much to review ([community servers](community-servers.md#the-plan)).

- **A discovery standard for any app.** Not now: too much to design before accounts are settled. Kept with the reasons in [future plans](community-servers.md#future-plans-a-discovery-standard-for-any-app).

- **Self-hosted Photon.** A planet Photon server needs about 95 GB of disk and 64 GB of memory ([options](options.md#search-engine)), more than the live host has room for. Until a host with that space exists, places outside our own index go to Photon's public server, which is meant only for occasional searches and comes with no guarantee. When there is room, the `search` module's Photon adapter points at our own server with one setting (`WAYLINE_GEOCODER` today), and nothing else changes.

## Definition of done for a phase

A phase is done when all of these hold:

- Every endpoint it adds is in the spec, with examples, snapshot tests, an entry in its crate's guide, and its error types in the catalogue.
- `cargo xtask check` passes, including the boundary check, the privacy log test and the breaking-change check.
- The comparison against the old path is clean or every difference has a written reason.
- The performance budgets for its endpoints hold on the benchmark fixture ([operations](operations.md#performance-budgets)).
- [Moving a server](../migration.md) has the steps the live host needs, and the NixOS module covers any new setting.
- The old path is removed in a follow-up pull request, or the reason it stays is written down.

## Risks and how each is handled

| Risk | How it's handled |
| --- | --- |
| The worldwide search index doesn't fit the live host | Measure in phase 4. The Photon fallback keeps worldwide search working meanwhile. The index can be split per region, or read from a separate machine or object storage |
| Photon's public server limits or blocks Wayline, since it's meant only for occasional searches | One request a second at most, answers cached, positions rounded. If it refuses, search outside our coverage says it's unavailable instead of failing. Self-hosting is a [long-term item](#long-term-after-the-port) |
| Search results get worse than today's | Search quality fixtures and the comparison step block the switch. The client setting rolls back |
| Two code paths in the web app for too long | Each old path has a removal pull request planned in the same phase |
| An upstream service changes its terms or format | Every upstream is behind an adapter with recorded fixtures and can be switched off in config |
| Feature work stays paused for the whole port | Phases 5 to 8 (shared core, native apps, several regions, desktop) are long-running roadmap work, not a migration. Regular feature work can resume once the web app runs on the server, at the end of phase 4, with the later phases continuing beside it |
| Data builds slow the live site | Builds run at low CPU and I/O priority and never inside the server. A build that would need more disk or memory than the host has is refused before it starts |
| Port work stalls halfway | Each phase leaves the live site fully working, so stopping after any phase is safe |
| Contributors or agents break module boundaries | The boundary check in `cargo xtask check` fails the build |

## Open questions

- Whether the worldwide index fits the live host, or needs its own machine. Answered by measuring in phase 4.
- How the browser reads an offline pack: SQLite compiled to WebAssembly, or a compact file the core reads from bytes. Settled with a prototype at the start of phase 5.
- Whether to keep MOTIS's geocoder as a fallback for addresses where our own index is thin.
- Whether saved places should be encrypted on the device before sync, so the server can never read them.
- When live tile layers (closures, fresh edits) become worth serving through Martin.
- How one host's packs can be installed against another host.
- How accounts work across federated servers: one account everywhere or one per server, sign-in for private overlays, and which servers sync goes through. Proposed in [accounts across servers](accounts-across-servers.md), with its own open questions.
