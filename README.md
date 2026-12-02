# Wayline

A fast, privacy-first, free and open-source alternative to Google Maps. The goal is an everyday map for finding places and getting around, with open data, optional self-hosting, and an interface and visual style of its own.

## Product priorities

- Make the basics excellent. Pan and zoom smoothly, find addresses and nearby places, and get clear walking, cycling, and driving directions.
- Make privacy the default. Browsing needs no account, saved places stay on the device, and the project ships without telemetry. Self-hosters can serve map assets, search, and routing from their own machine.
- Show what the map knows. Places and layers should identify their sources and data snapshot. Where the data supports it, routes should explain useful tradeoffs such as a longer ride with more separated bike paths.
- Make the map useful with a poor connection. Work toward downloadable regions, starting with map display and adding local search and routing as separate milestones.
- Give back to OpenStreetMap. Start with links for reporting issues or editing a place upstream. Explore in-app contributions later.

## Platforms

The website is the first release. Android and iOS are separate native apps, built with Kotlin and Swift respectively. Linux is the first desktop target. macOS and Windows are possible follow-ons. All clients should be able to connect to a compatible self-hosted instance.

## Run the Calgary pilot

The pilot includes a locally served vector basemap, named-place search, browser-local bookmarks, map pins, CTrain line overlays, and links to OpenStreetMap. Map coverage includes Calgary, Airdrie, Chestermere, Cochrane and Okotoks. With MOTIS running, it also supports address search, walking, cycling and driving directions, scheduled Calgary Transit trips, departures near stops, and GPX route export.

Use **Share** in a place preview to copy a link that reopens the same place. The link uses the local place index and includes a coordinate fallback for dropped pins and places missing from another instance's data.

On Linux x64 or arm64, install Node.js 22.12 or newer, `curl`, and `tar`. The tool installer verifies the pinned PMTiles and MOTIS release archives and writes both executables into `.data/tools`.

```sh
npm ci
npm run tools:install
npm run data:prepare
npm run dev
```

Open the local URL printed by Vite. You can also install the [PMTiles CLI](https://github.com/protomaps/go-pmtiles/releases) and [MOTIS 2.11.4](https://github.com/motis-project/motis/releases/tag/v2.11.4) manually. Set `PMTILES_BIN` or `MOTIS_BIN` if the executables are outside your path. The map preparation tries a dated [Protomaps v4 build](https://maps.protomaps.com/builds) and then the [Source Cooperative archive](https://source.coop/protomaps/openstreetmap). Set `PMTILES_SOURCE` to use another compatible build or a local archive. Generated map data lives in `public/maps` and is excluded from Git.

### Add building POIs and place photos

Install [Osmium](https://osmcode.org/osmium-tool/) or set `OSMIUM_BIN`, then run the place and photo import.

```sh
npm run data:prepare -- --pois --photos
```

`--pois` reads named OpenStreetMap features and places the icon inside a building or area when its tags are on the outline. The import uses the wider Calgary extract when available. `--photos` follows exact file references in the feature's `image` or `wikimedia_commons` tags or in the linked Wikidata item's image property. Commons supplies the referenced file and its license. Each photo carries its source and license in the preview. During map browsing, thumbnails are served from the same host as Wayline. The offline download includes the place index. [OpenStreetMap photo linking](https://wiki.openstreetmap.org/wiki/Photo_linking)

### Refresh place reviews

Wayline imports public [Mangrove reviews](https://mangrove.reviews/) for the Calgary map during data preparation. Reviews are served from the same host and included in the offline download. Place details link to Mangrove for contributions and show the source and license for each imported review.

```sh
npm run data:prepare -- --reviews
```

The importer matches reviews by OpenStreetMap ID or by a unique name match within 50 metres. Refresh the snapshot to pick up edits and new reviews. [Mangrove licensing and attribution](https://mangrove.reviews/terms#8-licensing-of-content)

### Add private routing and address search

Run the following from the project directory. The import downloads the Calgary OSM extract and City of Calgary GTFS, and builds the local search, street and timetable indexes. Keep the Vite process running in another terminal.

```sh
npm run data:prepare -- --routing
npm run routing
```

MOTIS listens on `127.0.0.1:8097`. Vite proxies the app's search, route and stop-time requests to that address. Run `npm run data:prepare -- --routing --refresh-routing` to fetch new street and schedule inputs before reimporting. Stop MOTIS before replacing its indexes, then restart it. Reimport periodically so transit queries continue to use an active timetable. [Calgary Transit Scheduling Data](https://data.calgary.ca/Transportation-Transit/Calgary-Transit-Scheduling-Data/npk7-z3bj)

For address search and street directions across the wider map, install [Osmium](https://osmcode.org/osmium-tool/) or set `OSMIUM_BIN`, then run the regional import. It downloads an Alberta extract and cuts a buffered graph for the map area. The usual and wider MOTIS profiles use the same port, so run one at a time. The transit schedule comes from Calgary Transit in both profiles. [Geofabrik Alberta extract](https://download.geofabrik.de/north-america/canada/alberta.html)

```sh
npm run data:prepare -- --routing --metro-routing
npm run routing -- --metro-routing
```

### Show live transit vehicles

Run `npm run transit:vehicles` alongside the web server and turn on **Show live transit vehicles** from the map controls. The host fetches one City of Calgary feed at a time and serves a same-origin GeoJSON snapshot to all browsers. The layer suppresses positions more than 90 seconds old. Use `npm run transit:vehicles -- --once` to fetch a single snapshot. Trip planning and stop departures currently use the published timetable. [Calgary Transit Realtime Vehicle Positions](https://data.calgary.ca/d/am7c-qe3u)

### Self-host

Run `npm run check` and `npm run build` after preparing the data. Use `npm run preview` to inspect the production build locally. To self-host, serve `dist/` through an HTTP server with byte-range support. For full functionality, proxy the three MOTIS paths in the [Caddy example](config/Caddyfile) to your local MOTIS instance. You can run the example locally with `caddy run --config config/Caddyfile --adapter caddyfile` from the project directory. Set your own HTTPS hostname for a deployed instance.

For a local session, `npm start` launches the production preview and starts MOTIS when routing data is prepared. It prefers the wider profile when available. Use `npm start -- --map-only` for a map-only session.

Open **Data sources** in a production build to download Calgary and nearby towns for offline map browsing, named-place search, and CTrain line display. The current pack is about 57 MB and can be removed from the same dialog. Use HTTPS or localhost for browser offline storage. Supported browsers can also install Wayline as a standalone web app from their app menu.

Wayline uses MapLibre when WebGL 2 is available. If that renderer cannot start, the map switches to a 2D canvas view using the same local tiles.

Browser search suggestions and bookmarks stay on the device. Address searches, trip planning and departure lookups go to the same-origin server. The project uses a self-hosted MOTIS instance, with no requests to the public Transitous API. [MOTIS](https://github.com/motis-project/motis), [Transitous API policy](https://transitous.org/api/)

Project code is available under the [MIT license](LICENSE). Map data and bundled assets carry their own licenses. The map and place index use OpenStreetMap data, the basemap comes from Protomaps, and Calgary Transit data comes from the City of Calgary. [OpenStreetMap licensing](https://www.openstreetmap.org/copyright), [Protomaps attribution](https://github.com/protomaps/basemaps#licensing-and-attribution-guidelines), [City of Calgary open data terms](https://data.calgary.ca/d/Open-Data-Terms/u45n-7awa)

See the [architecture plan](docs/architecture.md) for the design options, mobile and desktop paths, and release milestones.
