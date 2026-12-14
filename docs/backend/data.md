# Data, packs and shared code

## Contents

- [The data build](#the-data-build)
- [Data releases](#data-releases)
- [Freshness](#freshness)
- [Worldwide coverage](#worldwide-coverage)
- [Offline packs](#offline-packs)
- [Code shared with the clients](#code-shared-with-the-clients)

## The data build

`wayline-build` runs on a build machine or in CI, never on the serving host. It is a set of stages, each a type implementing one `Stage` trait that declares its inputs, its outputs and a version. A stage reruns only when its inputs or its version change, so adding a data source means adding a stage, not editing the others ([walkthrough](extending.md#add-a-data-source)).

| Stage | Reads | Writes |
| --- | --- | --- |
| `inputs` | Pinned source list: OpenStreetMap extracts or the planet, the basemap, timetables, optional Who's On First, OpenAddresses, Wikidata | Downloaded files, each with version, checksum and licence recorded |
| `places` | OpenStreetMap, Wikidata | Places, addresses, streets and boundaries with kinds and subtitles from the same tables the web app uses today (`place-types.json`, `place-subtitles.json`) and an importance score |
| `admin-areas` | Boundaries, Who's On First | The area hierarchy for each place and address, and the point-in-polygon index for reverse lookup |
| `addresses` | Places, OpenAddresses | Address points and street interpolation where house numbers are missing |
| `search-index` | Places, areas, addresses | The server's tantivy index: all names, alternate and multilingual names, prefixes, categories, importance |
| `place-store` | Places, areas | Place and area tables with details and PostGIS geometry, as files ready to load into PostgreSQL |
| `map-details` | OpenStreetMap | The detail files the map already draws (traffic lights, parking, restrooms, indoor), as today's `data:prepare` makes them |
| `routing`, `transit` | OpenStreetMap, timetables | Valhalla tiles and MOTIS data for areas that offer them, as today ([moving a server](../migration.md)) |
| `packs` | Everything above | One folder per pack with its parts and manifest |
| `coverage` | Everything above | The coverage manifest |
| `release` | Everything above | The release manifest with every file's hash, and a check that the release is complete |

Today's Node scripts in `scripts/prepare-*.mjs` keep working during the port. Each stage that replaces one is checked to give the same output on the test area before the script is removed ([port plan](port-plan.md)).

## Data releases

A release is a folder with a manifest:

```text
releases/2027-01-08-planet-3f2a/
  release.json          id, created, sources with versions and licences, every file with size and hash
  search/               tantivy index
  places/               place and area tables, ready to load into PostgreSQL
  coverage.json
  packs/<pack-id>/manifest.json
```

- **Publish in two steps.** Upload every file under its new name first, then the manifest. A release without a manifest doesn't exist as far as servers and clients are concerned.
- **Swap in one step.** The server verifies a new release, opens it, and swaps its in-memory handles to it with `arc-swap`. Requests in flight finish on the old one. A failed check leaves the old release serving and raises an alert.
- **Roll back** by pointing `current` back at the previous release, which stays on disk until the new one has served traffic.

## Freshness

Start with full rebuilds, as [the architecture doc](../architecture.md#worldwide-architecture) says, and measure before adding minutely OpenStreetMap updates. Two things keep the app fresh between rebuilds:

- **Place pages read OpenStreetMap live** when opened, as the web app already does outside the region, and cache the answer briefly. A fresh edit shows on its place page without a rebuild.
- **Edits made in Wayline** mark that place in the server's cache as stale, so the next read fetches it again.

## Worldwide coverage

- **The basemap is worldwide.** Search and place details become worldwide once the build covers the planet. Until then, the `search` module asks the Photon fallback for places outside the release's coverage, as the web app does today.
- **Coverage is data.** Areas are polygons in the coverage manifest, never rectangles in code. Any city or country gets the same features once its data is built. Today's `config/region.json` becomes one input to the build, not a list of special places in the apps.
- **Each area says what it offers:** search, routing modes, transit, live data, packs, and the date of each source.

## Offline packs

- **A pack is one area's set of parts:** a PMTiles extract, a place database, and later Valhalla tiles and transit data. People can install several packs and update them separately.
- **Parts are reused between versions.** A pack manifest lists files by hash, so an update downloads only changed parts, as today's offline downloads already do.
- **The pack's place database** is SQLite, because phones can't run PostgreSQL, with an FTS5 text index. Its schema is defined once in `wayline-core` with a version that clients check. The server's PostgreSQL tables and the pack's SQLite tables are both written from the same `wayline-model` types by `wayline-build`, so they can't drift apart.
- **Same answers offline.** Offline search and place details run `wayline-core` against the pack, with the same normalisation, ranking and filters as the server. CI checks that the server and a pack give the same top results for the same queries in the same area.
- **Offline routing comes later**, after offline search, once pack size and battery use are measured on real phones, as [the native plan](../architecture.md#native-mobile-and-desktop) says.

## Code shared with the clients

Following [Ferrostar](https://stadiamaps.github.io/ferrostar/architecture.html)'s pattern, `wayline-core` is plain Rust with no I/O, built three ways by `wayline-ffi`:

- **Server:** used directly by the `search` and `places` modules.
- **Android and iOS:** through UniFFI as a Kotlin and a Swift package, for offline search, place details from packs, opening-hours checks and pack verification.
- **Web:** compiled to WebAssembly for offline search in the browser, replacing the TypeScript ranking in `place-search.ts` once results match. Desktop apps, much later, link it directly.

Only logic that must give the same answer everywhere goes in the core: text normalisation, query parsing, ranking, category and opening-hours filters, pack schema and reading. User interface, networking and storage stay native on each platform. The core's public API is small and versioned on its own, so the apps can update the core without updating the server, and the other way round.
