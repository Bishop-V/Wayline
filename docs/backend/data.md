# Data, packs and shared code

## Contents

- [The data build](#the-data-build)
- [Data releases](#data-releases)
- [Freshness](#freshness)
- [Worldwide coverage](#worldwide-coverage)
- [Offline packs](#offline-packs)
- [Code shared with the clients](#code-shared-with-the-clients)

## The data build

`wayline-build` runs as a separate, low-priority job, never inside the server. Wayline has one machine today, so builds run on the live host at low CPU and I/O priority, writing a new release folder while the old one keeps serving. Regional builds already run this way. A planet build needs more disk and memory than the live host has, so it waits for a bigger machine; until then the Photon fallback covers the rest of the world. It is a set of stages, each a type implementing one `Stage` trait that declares its inputs, its outputs and a version. A stage reruns only when its inputs or its version change, so adding a data source means adding a stage, not editing the others ([walkthrough](extending.md#add-a-data-source)).

| Stage | Reads | Writes |
| --- | --- | --- |
| `inputs` | Pinned source list: OpenStreetMap extracts or the planet, the basemap, timetables, optional Who's On First, OpenAddresses, Wikidata | Downloaded files, each with version, checksum and licence recorded |
| `places` | OpenStreetMap, Wikidata | Places, addresses, streets and boundaries with kinds and subtitles from the same tables the web app uses today (`place-types.json`, `place-subtitles.json`) and an importance score |
| `admin-areas` | Boundaries, Who's On First | The administrative areas with their outlines; the place store then holds the area hierarchy for each place and an index for reverse lookup |
| `addresses` | Places, OpenAddresses | Address points, and the house numbers missing between them |
| `streets` | OpenStreetMap, areas | Each named street and path, once for each town it's in |
| `search-index` | Places, areas, addresses, streets | The server's tantivy index: all names, alternate and multilingual names, prefixes, categories, importance |
| `place-store` | Places, areas | The read-only SQLite place store with details |
| `map-details` | OpenStreetMap | Traffic lights, parking lots and aisles, and restrooms in grid cells, as `data:prepare` makes them; the `indoor` stage makes the indoor maps |
| `micro-details` | OpenStreetMap | Manhole covers, planters, fountains, bike parking and speed bumps in small `0.05°` grid cells, with tag-derived styling properties |
| `road-alerts` | OpenStreetMap | Railway crossings, speed bumps and school zones in grid cells, for alerts while driving |
| `routing`, `transit` | OpenStreetMap, timetables | Valhalla tiles and MOTIS data for areas that offer them, as today ([moving a server](../migration.md)) |
| `packs` | The basemap, the place store and areas | The packs' files, named by their contents, and the list of packs |
| `release` | Everything above | The release manifest with every file's hash, and a check that the release is complete |

The `places`, `admin-areas`, `addresses`, `streets`, `search-index`, `place-store`, `main-roads`, `street-markings`, `map-details`, `micro-details`, `road-alerts`, `indoor`, `rail-lines` and `area-outlines` stages are built, as is `side-streets`, which follows `basemap` (`data.side_streets = false` leaves it out), `wayline data sync` also downloads the map's fonts and icon sheets in a `map-assets` stage (from `protomaps.github.io` and `raw.githubusercontent.com`, once per data folder), a `place-reviews` stage downloads the Mangrove reviews of the extract's places for the ratings in the web app's lists (from `api.mangrove.reviews`, again when the places change), and a `basemap` stage cuts the web app's basemap with `pmtiles` when `[data.basemap]` is set, and a `packs` stage cuts the areas under `[data.packs]` for people to keep on their device. Operators run them with `wayline data sync`, which reads the `[data]` section of `wayline.toml`, downloads the extract when it changed, reruns the stages that are out of date and publishes a release (below). How it works is in [wayline-build](../../server/crates/wayline-build/README.md#data-sync).

A stage that needs an outside program, such as `osmium`, names it, and `data sync` stops before any stage runs when one isn't on `PATH`. Nothing is downloaded or installed but the extract.

Today's Node scripts in `scripts/prepare-*.mjs` keep working during the port. Each stage that replaces one is checked to give the same output on the test area before the script is removed ([port plan](port-plan.md)).

## Data releases

`wayline data sync` writes this layout in its data folder today, with `search/`, `places.sqlite` and a `release.json` manifest holding the `format` version, `sources` with licences, and every file's size and SHA-256. `wayline data export --output <dir>` (with optional `--flat` for hosts without nested paths, such as release assets) verifies every file's size and hash, copies or links the data files first, and writes `release.json` atomically last. A release is a folder with a manifest:

```text
releases/2027-01-08-planet-3f2a/
  release.json          format, id, created, sources with licences, every file with size, hash and optional asset name
  search/               tantivy index
  places.sqlite         place store, with admin areas and the reverse lookup index
  packs/catalog.json    every pack with its outline, files, sizes and hashes
  packs/files/          the packs' files, each named by its SHA-256
```

- **Publish in two steps.** Upload every file under its new name first, then the manifest. A release without a manifest doesn't exist as far as servers and clients are concerned.
- **Swap in one step.** The server verifies a new release, opens it, and swaps its in-memory handles to it with `arc-swap`. Requests in flight finish on the old one. A failed check leaves the old release serving and raises an alert.
- **Roll back** by pointing `current` back at the previous release, which stays on disk until the new one has served traffic.

### Building and publishing in CI

`.github/workflows/data-release.yml` runs on GitHub's free `ubuntu-latest` runner (weekly and on manual dispatch). It builds `wayline`, runs `wayline data sync --no-reload` on a small reference region (default: Liechtenstein), packs the result with `wayline data export --flat`, and publishes it to a GitHub release tagged `data-<region>-YYYY-MM-DD` with `--latest=false`.

- Because `stable.yml` matches only `vX.Y.Z` tags and `--latest=false` is passed, data releases never move `stable` and never become the latest program release.
- The release starts as a draft, uploads every data asset file first, uploads `release.json` last, and only then removes the draft flag.

### Files over GitHub's 2 GiB asset limit

GitHub Releases rejects individual assets larger than 2 GiB. Small countries and reference regions fit well inside that limit (for example, Liechtenstein is ~22 MB and Alberta is ~793 MB total; see [benchmarks](benchmarks.md)). For larger regions or a planet build, there are three options:

| Option | How it works | Cost & trade-offs |
| --- | --- | --- |
| Split large files into chunks | Split files over 2 GiB (such as `places.sqlite` or a large basemap) into numbered chunks listed in `release.json` and reassemble on download. | Free on GitHub Releases, but adds chunking/reassembly complexity and still hits GitHub bandwidth/storage etiquette for multi-tens-of-GiB builds. |
| Object storage (Cloudflare R2, Backblaze B2, S3) | Upload exported nested releases with `release.json` last and point `data.release_url` at the bucket's HTTPS URL. | No 2 GiB limit and native nested paths (no `--flat` needed). R2 has a free tier with no egress fees; other providers charge per-GB storage/egress. Requires an account and upload credentials. |
| Self-hosted HTTP server | Run `wayline data sync` and `wayline data export` on a build box and serve the output directory over HTTPS. | No third-party account or size limit; operator pays only for the build host's disk and bandwidth. |

## Freshness

Start with full rebuilds, as [the architecture doc](../architecture.md#worldwide-architecture) says, and measure before adding minutely OpenStreetMap updates. Two things keep the app fresh between rebuilds:

- **Place pages read OpenStreetMap live** when opened, as the web app already does outside the region, and cache the answer briefly. A fresh edit shows on its place page without a rebuild.
- **Edits made in Wayline** go straight from the person's device to OpenStreetMap, so the server can't see them. After a save, the client calls `POST /places/{id}/refresh`, which reads that place again from OpenStreetMap and answers with the new details until a data build has them. The endpoint needs no account, is rate limited, and only ever causes a fresh read from OpenStreetMap.

## Worldwide coverage

- **The basemap is worldwide.** Search and place details become worldwide once the build covers the planet. Until then, the `search` module asks the Photon fallback for places outside the release's coverage, as the web app does today.
- **Coverage is data.** Areas are polygons in the data release, never rectangles in code. Any city or country gets the same features once its data is built. Today's `config/region.json` becomes one input to the build, not a list of special places in the apps.
- **Each area says what it offers:** search, routing modes, transit, live data, packs, and the date of each source.

## Offline packs

- **A pack is one area's set of parts:** a PMTiles extract, a place database, and later Valhalla tiles and transit data. People can install several packs and update them separately.
- **Parts are reused between versions.** A pack manifest lists files by hash, so an update downloads only changed parts, as today's offline downloads already do.
- **The pack's place database** is the same SQLite schema as the server's place store, with an FTS5 text index added ([what a pack holds](../../server/crates/wayline-packs/README.md#what-a-pack-holds)). Clients check the `format` number in the list before they install one.
- **Same answers offline.** Offline search and place details will run `wayline-core` against the pack, with the same normalisation, ranking and filters as the server. Until there is a core, the web app reads the pack [with SQLite](decisions/0015-packs-in-the-browser.md) and a simpler ranking of its own. CI checks that the server and a pack give the same top results for the same queries in the same area.
- **Offline routing comes later**, after offline search, once pack size and battery use are measured on real phones, as [the native plan](../architecture.md#native-mobile-and-desktop) says.

## Code shared with the clients

Following [Ferrostar](https://stadiamaps.github.io/ferrostar/architecture.html)'s pattern, `wayline-core` is plain Rust with no I/O, built three ways by `wayline-ffi`:

- **Server:** used directly by the `search` and `places` modules.
- **Android and iOS:** through UniFFI as a Kotlin and a Swift package, for offline search, place details from packs, opening-hours checks and pack verification.
- **Web:** compiled to WebAssembly for offline search in the browser, replacing the TypeScript ranking in `place-search.ts` once results match. Desktop apps, much later, link it directly.

Only logic that must give the same answer everywhere goes in the core: text normalisation, query parsing, ranking, category and opening-hours filters, and the pack schema. Reading a pack's database stays on each platform, which hands the rows to the core, so the core keeps its no-I/O rule. How the browser reads a pack (SQLite compiled to WebAssembly, or a compact file the core reads from bytes) is settled with a prototype at the start of phase 5. User interface, networking and storage stay native on each platform. The core's public API is small and versioned on its own, so the apps can update the core without updating the server, and the other way round.
