# Mapping architecture

Start with a web map backed by prebuilt regional data and optional self-hosted search and routing. Calgary and its surrounding area are the pilot. Keep the data formats and service contracts portable so the same data can support separate Android and iOS apps and a Linux desktop app. A regional release makes it practical to measure load time, search quality, and route quality against real places before expanding coverage.

## Architecture options

| Approach | How it works | Tradeoff | When to use it |
| --- | --- | --- | --- |
| Prebuilt basemap with regional services | Serve a versioned vector tile archive from a static server. Run search and routing as replaceable services that read prebuilt indexes. | Small hosting footprint for browsing. Full releases take build time, and search and routing depend on the server. | Recommended first release. |
| Live tiles for changing layers | Keep the prebuilt basemap. Serve frequently updated overlays from PostGIS through a tile server such as Martin. | Layers can refresh on their own schedule. Adds a database, traffic-dependent compute, and cache management. | Try when a layer has a demonstrated freshness requirement, such as closures or municipal updates. |
| Downloadable regions with local search and routing | Install the tiles, styles, place index, and optionally a routing graph on the device. | Works off-grid and keeps queries on the device. Package size, map rendering compatibility, and routing integration vary by platform. | Prototype on Linux and Android after the first working map. Validate iOS separately. |

PMTiles stores a hierarchy of tiles in a single file and lets the viewer fetch selected bytes over HTTP. Its archives are read-only, so publish new versions under new URLs. Martin can serve the same PMTiles as standard XYZ tile URLs and can add PostGIS sources when needed. [PMTiles concepts](https://docs.protomaps.com/pmtiles/), [Martin documentation](https://maplibre.org/martin/)

## Calgary implementation

The pilot uses MOTIS for submitted address queries, street routing, and scheduled transit. Its OSM geocoder and street graph work alongside the Calgary GTFS import in a single local process. The browser also searches a named-place index built from the regional basemap, so suggestions and saved places work on a static host. The app loads just the map viewport by default. Users can explicitly save the full region and later use the map and index offline. The service, data preparation, and same-origin proxy are described in the [README](../README.md). [MOTIS](https://github.com/motis-project/motis), [Transitous API](https://transitous.org/api/)

## Proposed architecture as coverage grows

```mermaid
flowchart LR
    Sources[Regional open datasets] --> Build[Offline build pipeline]
    Build --> Map[Versioned tiles, style and assets]
    Build --> Search[Place index]
    Build --> Graph[Routing graph]
    Map --> Host[Static HTTP server]
    Search --> API[Search and routing API]
    Graph --> API
    Host --> Web[Web client]
    API --> Web
    Host --> Apps[Native mobile and desktop clients]
    API --> Apps
```

- **Rendering.** Use TypeScript and MapLibre GL JS for the web, with a custom style. Try a Protomaps cutout for the first render. Build reproducible region archives with Planetiler once we want control over the layer schema and zoom-dependent detail. Serve the style, sprites, fonts, and tiles from the same origin by default. Verify that the static host returns partial content for range requests before publishing. [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js), [Protomaps regional downloads](https://docs.protomaps.com/basemaps/downloads), [Planetiler](https://github.com/onthegomap/planetiler)
- **Search.** Test MOTIS on addresses, alternate names, misspellings, categories, and nearby ranking. SQLite FTS5 is an option for offline native devices. Compare results against self-hosted Photon if address coverage or ranking falls short. [SQLite FTS5](https://sqlite.org/fts5.html), [Photon](https://github.com/komoot/photon)
- **Routing.** Extend the MOTIS extract around key regional connections. Test river crossings and routes near the edge of coverage, and give a clear message when the graph cannot cover a trip. Evaluate Valhalla for advanced cycling cost models or on-device routing. Keep maneuver and geometry responses stable across clients. [MOTIS](https://github.com/motis-project/motis), [Valhalla documentation](https://valhalla.github.io/valhalla/)
- **Deployment.** Start with two self-hosting profiles. Map-only needs a static server and one region. Full operation adds a small API, a search index, and the routing service behind one HTTPS origin. Publish prebuilt downloads so a host can install a region without running the build pipeline. Show available coverage and endpoint capabilities in the app.
- **Shared contracts.** Keep the tile layer schema, style assets, versioned API models, region manifest, and test fixtures in this repository. The manifest should record bounds, available features, source dates, attribution, and file hashes. Use explicit versioned URLs and publish compatible artifacts before updating the manifest. Let clients keep the previous complete release while a replacement downloads.
- **Repeatable builds.** Pin input snapshots, checksums, tool versions, and build settings. Start with full regional rebuilds. Measure build time before adding replication diffs or incremental indexing. Keep the build machine separate from the low-resource serving setup.

## Open data and contributions

| Data | Use in the project | What to track |
| --- | --- | --- |
| [BBBike Calgary OpenStreetMap extract](https://download.bbbike.org/osm/bbbike/Calgary/) | Roads, paths, geocoding, and the routing graph | Snapshot date, ODbL attribution, and required offers for derivative databases |
| [Overture Places](https://docs.overturemaps.org/attribution/) | Optional supplement if the pilot exposes gaps in place search | Release, upstream provenance, per-source notices and license terms |
| [Calgary Transit GTFS](https://data.calgary.ca/Transportation-Transit/Calgary-Transit-Scheduling-Data/npk7-z3bj) | Scheduled transit directions and stop departures | Feed terms, service dates, and when schedules were last imported |
| [Calgary Transit Routes](https://data.calgary.ca/Transportation-Transit/Calgary-Transit-Routes/hpnd-riq4) | CTrain Red and Blue Line overlay | Source attribution and layer revision |
| [Calgary Transit Realtime Vehicle Positions](https://data.calgary.ca/d/am7c-qe3u) | Optional live vehicle layer through the self-hosted server | Feed and position timestamps and source attribution |

Start with OpenStreetMap for the basemap, search, and routing so the first release has one source to debug. Keep optional datasets in independently sourced layers or search indexes until the license obligations for combining them have been reviewed. Show what the snapshot date represents and report missing attributes as unknown. Keep the attribution visible on each client and ship notices with downloads. [OpenStreetMap attribution guidelines](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines), [ODbL](https://opendatacommons.org/licenses/odbl/1-0/)

For contributions, first offer **Report a map issue** through OpenStreetMap Notes and **Edit in OpenStreetMap** through iD. Both begin with an explicit user action and a clear indication that reports and edits are public. If in-app edits prove worthwhile, start with a small set of place fields. Authenticate the contributor with OSM OAuth, preview the exact changes, include a changeset comment, and check the current feature version before upload. Send only what the contributor approves. Keep external datasets out of that workflow unless permission for use in OSM has been established. [OpenStreetMap Notes](https://wiki.openstreetmap.org/wiki/Notes), [iD editor](https://wiki.openstreetmap.org/wiki/ID), [OpenStreetMap editing API](https://wiki.openstreetmap.org/wiki/API_v0.6)

## Transit data beyond the pilot

Catenary separates static timetable ingestion, real-time processing, and viewport delivery. The Calgary pilot uses that separation. The optional vehicle poller fetches one feed per minute, writes the latest validated snapshot, and delivers it from the same host as the map. Keep schedule imports versioned and independent of GTFS-Realtime processing. Next, evaluate trip updates and service alerts with explicit freshness and fallback to published times. Add viewport streaming when larger vehicle layers justify it. [Catenary backend architecture](https://github.com/catenarytransit/catenary-backend#architecture), [MOTIS feed configuration](https://github.com/motis-project/motis/blob/master/docs/setup.md)

## Native mobile and desktop

- **Android.** Build a Kotlin app with Jetpack Compose for the UI and MapLibre Native Android for rendering. Prototype in-app region downloads and check that local styles, glyphs, and tiles all resolve in airplane mode. Android's MapLibre SDK can open a local PMTiles file, but its built-in offline packs do not download PMTiles sources. An app-managed archive download or standard tile URLs are separate paths to test. [MapLibre Android PMTiles example](https://maplibre.org/maplibre-native/android/examples/data/PMTiles/)
- **iOS.** Build a separate Swift app with SwiftUI and MapLibre Native iOS. Test the iOS offline pack path with owned XYZ tiles, and separately test local-file map sources before choosing packaging. Use platform-native location permissions and test navigation with screen lock, battery constraints, and interrupted downloads when that feature is in scope. [MapLibre Native](https://maplibre.org/projects/native/), [iOS offline storage](https://maplibre.org/maplibre-native/ios/latest/documentation/maplibre/mlnofflinestorage/)
- **Linux desktop.** Try Tauri with the web UI first. Prototype importing a map archive from disk, local search, keyboard shortcuts, and GPX import. Test cold start, memory use, and MapLibre rendering under WebKitGTK on the intended distros. Qt with MapLibre Native is a second option if the webview cannot meet the rendering or offline requirements. Both leave a path to macOS and Windows, with packaging and rendering verified on each platform. [Tauri webviews](https://v2.tauri.app/reference/webview-versions/), [MapLibre Native for Qt](https://maplibre.org/maplibre-native-qt/docs/)

Treat offline rendering, offline search, and offline routing as three separate capabilities. A downloaded map is the first milestone. A bundled SQLite index is the next. A local routing graph and engine follow once package size, startup time, battery use, and route quality are acceptable on real devices. Reuse the same source data and fixtures even if the devices need different packaging.

## Privacy and performance checks

- Show which server handles searches and routing. In online mode that server receives queries and route endpoints, and tile requests can reveal the area viewed. Own the default endpoints, keep favorites and history on the device, and verify that the proxy and app logs omit raw search text, route coordinates, and client IPs by default. Check that a self-hosted client can render, search, and route with outbound internet blocked.
- Keep location device-local when it only moves the map marker. Send it to a configured service when the user requests a location-dependent action, such as directions from their current position. A downloaded region with local search and routing should work without network calls.
- Use a fixed benchmark viewport, route set, and device. Record cold and warm map loads, bytes transferred, pan frame times, search and route latency, peak server memory, artifact sizes, and regional rebuild time. Proposed pilot targets are under two seconds to a usable cold map and under 200 ms p95 search and 500 ms p95 route preview on the pilot host. Record the device, network profile, and concurrency with each result. These are targets to calibrate in the first prototype.
- Use known addresses, spelling variants, network crossings, and routes near coverage boundaries to check correctness. Compare routes and search results across data releases so that a fast build with stale or broken coverage cannot replace a good release unnoticed.

The current local build has a 57 MB offline pack and a named-place index of roughly 25,000 records. A 1440 × 900 headless Chromium run with software rendering reached the first idle map in about 600 ms over loopback. A single-client test of 20 Airdrie-to-Okotoks route requests measured 63 ms p95 through Caddy and MOTIS. These measurements describe this development machine and local data.

## Release sequence

1. **Regional web pilot.** Available locally with search, bookmarks, map pins, street directions, transit itineraries, and OpenStreetMap report and edit links.
2. **Offline and self-hosting.** Available in the production web build. The Calgary region can be downloaded for map browsing and named-place search. The wider MOTIS profile adds regional road directions.
3. **Installed clients.** Prototype a Linux desktop client with an imported region and build separate Android and iOS viewers. Verify offline map rendering independently on each platform. Evaluate on-device routing, with attention to startup time, storage and battery use.
4. **Map and route quality.** Evaluate optional real-time trip updates, a cycling comparison based on reliable path attributes, narrow in-app OpenStreetMap edits, more regions, and macOS or Windows packages.

Use the pilot to decide whether the MOTIS geocoder needs a fallback, whether desktop should use Tauri or Qt, and whether offline routing is practical on each device class.
