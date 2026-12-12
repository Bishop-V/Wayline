# Wayline

Wayline is a privacy-first, open-source web map built for worldwide use. Place pages and suggested edits work anywhere on the map. One configured region, set in `config/region.json`, adds the full place index, address search, local transit and an offline download; the current deployment's region is Calgary, but nothing in the shared code depends on it.

## How Wayline works

Wayline uses Google Maps as a reference for where search, results, map controls, and place details belong. Its colors, icons, and map styling are its own. On wide screens, you can browse a category, open a place, and keep the results and the map in view. The Overview tab puts the address, hours, website, and phone together when those details are available.

The browser draws the map from vector tiles and reads just the parts of the archive needed for the current view. MapLibre GL JS uses WebGL, with a Leaflet and Canvas fallback. The worldwide design pairs an online basemap with regional downloads and services. Inside the configured region, place suggestions and category filters run locally, the regional download supports offline browsing and place search, and directions and departure boards use the local MOTIS service. Outside it, place pages read details live from OpenStreetMap and search falls back to named places on the visible map.

The [Google Maps reference](docs/google-maps/README.md) records how Google Maps looks and behaves, with sources, and what Wayline already matches. Update it whenever a change matches Google Maps.

See the [architecture guide](docs/architecture.md) for how Wayline builds its data, draws and labels the map, ranks places, and updates offline downloads.

## Tools

- TypeScript, Vite, and Node.js for the web app and build tools.
- MapLibre GL JS and Leaflet for map rendering, with OpenStreetMap data from Protomaps and [PMTiles](https://github.com/protomaps/go-pmtiles/releases).
- [MOTIS](https://github.com/motis-project/motis/releases/tag/v2.11.4) for address search and routing with Calgary Transit data.
- Osmium for OpenStreetMap data preparation, Lucide for icons, and Caddy for self-hosting.

## Place overviews

Run `npm run data:prepare -- --pois --overviews` to rebuild the place catalog and import English blurbs for landmarks and localities with OpenStreetMap Wikidata tags. Use `--overviews` alone to refresh blurbs against the existing catalog. The place panel uses the OpenStreetMap description when available, then checks for a Wikivoyage lead, a Wikipedia lead, or a Wikidata description. The generated `public/maps/place-overviews.json` is served locally and included in the offline map pack. Article excerpts are credited under CC BY-SA 4.0 and Wikidata descriptions under CC0.

## Place photos and contributions

Place pages show Wikimedia Commons photos and nearby Panoramax street-level pictures. Once a Wikimedia sign-in app is registered, visitors can upload their own photos of a place to Commons with their own account. See [place photos](docs/commons-photos.md) for setup, privacy, and the registration steps.

## Accounts

People can make a Wayline account with a username and password, sign in with OpenStreetMap alone, link OpenStreetMap to an account, and later add a username and password to an OpenStreetMap-only sign-in. Accounts live in a small SQLite file on your server, run with `npm run accounts`. See [accounts](docs/accounts.md).

## Map menu

Right-click the map, or press and hold it on a touch screen, for the same menu Google Maps has: copy the coordinates, share the spot, get directions from or to it, see what's there, search nearby, print the map, add a missing place, report a data problem, or measure a distance. Shift+F10 opens the menu for the middle of the map from the keyboard. Measured distances show in the routing unit from `config/routing.json` first, then the other unit. When the guided "Add a missing place" editor is off, that item opens the OpenStreetMap editor at the spot instead.

## Area outlines

Run `npm run data:prepare -- --areas` to extract area boundaries from OpenStreetMap with Osmium. Rebuilding the place catalog also refreshes these outlines. Wayline uses the local boundaries to name dropped pins and outline neighbourhoods, including while offline.

Run `npm run data:prepare -- --details` to extract traffic lights, parking lots and parking aisles from OpenStreetMap with Osmium. The basemap leaves them out, so the map draws them from `public/maps/map-details.geojson` at street zooms. Rebuilding the place catalog also refreshes them.

Place pages show when each place was last checked and let people suggest edits. Reports become public OpenStreetMap Notes, and people signed in to OpenStreetMap can edit place details directly once the server's OAuth client ID is set. "Add a missing place" walks newcomers through adding a place in plain language, "Edit the map" opens a full editor for roads, paths, buildings and anything else on OpenStreetMap, with undo, warnings and a review before saving, and changes can be tried on OpenStreetMap's test server with `?osm=test`. See [place contributions](docs/contributions.md).

## Search filters

Category and cuisine searches use the offline place index. Rating filters use imported Mangrove reviews. To make known price tiers searchable, add a `priceLevel` from 1 to 4 under the place’s OSM type and ID in `config/search-overrides.json`. The Price control is available when matching places have price tiers.

## Transit trip planning

Transit trip plans go through a small gateway that chooses where each plan comes from. Walking, cycling, and driving routes always use the local MOTIS service. Set `WAYLINE_TRANSIT` before you run `npm run dev`, `npm start`, or `npm run transit:gateway`:

- `local` (default): use only the local MOTIS service. No trip details leave your server.
- `hybrid`: ask the local MOTIS service first. If it finds no trips, for example because the trip is outside the area it has timetables for, ask [Transitous](https://transitous.org/).
- `transitous`: send every transit plan to Transitous.

Transitous is a community-run, non-commercial service. Its [usage policy](https://transitous.org/api/) asks apps to send a `User-Agent` with a contact, to link to its [data sources](https://transitous.org/sources/), and to talk to its maintainers before sending more than 720 trip plans a day. The gateway follows that policy:

- Requests carry `Wayline/<version> (+<contact>)`. Set `WAYLINE_CONTACT` to your own website or `mailto:` address and `WAYLINE_VERSION` to your release.
- `TRANSITOUS_DAILY_LIMIT` (default 700) caps plans sent each UTC day, and `TRANSITOUS_CLIENT_LIMIT` (default 30) caps plans per visitor each hour. Raise the daily limit only after agreeing a higher one with the Transitous maintainers.
- Identical requests are cached for a minute ("Leave now") or ten minutes (a chosen time), and at most four requests run at once.
- The route panel credits Transitous and links to its sources whenever a trip came from it.
- The gateway sends route endpoints and times to Transitous, but not the visitor's IP address or browser headers.

In development and `npm start`, Vite runs the gateway for you. Behind Caddy, trip plans go straight to MOTIS by default, so no gateway is needed. To use Transitous there, run `npm run transit:gateway` beside MOTIS with `WAYLINE_TRANSIT=hybrid`; it listens on `127.0.0.1:8098` (`TRANSIT_GATEWAY_PORT`). Then send `/api/v6/plan` to it with the commented block in [config/Caddyfile](config/Caddyfile). Use `TRANSITOUS_ORIGIN` to point at another MOTIS server with the same API, and `MOTIS_ORIGIN` for the local one.

### Hosting Transitous data yourself

To plan trips across North America without depending on the public Transitous API, run your own MOTIS with the feeds Transitous has already cleaned up. Transitous publishes its processed GTFS files at <https://api.transitous.org/gtfs/> and lists every feed, with its licence, in the [`feeds` folder](https://github.com/public-transport/transitous/tree/main/feeds) of its repository (`ca.json` and `us-*.json` for North America). Its [local instance guide](https://transitous.org/doc/) generates a MOTIS configuration for the feeds you download. Import it with a matching OpenStreetMap extract, serve it on the port in `MOTIS_ORIGIN`, and set `WAYLINE_TRANSIT=local`. Keep each feed's attribution visible, as the Transitous sources page does. A continent-wide import needs far more memory and disk than the Calgary graph, so try one province or state first.

## Transit departures

Station departure boards use the local MOTIS service. Run `npm run transit:vehicles` to keep the region's transit vehicle positions (feeds in `transit` in `config/region.json`) and departure-board service alerts up to date. Append `-- --once` to fetch both feeds once.

## Turn-by-turn navigation

Driving, cycling and walking routes come from Valhalla when the server runs it, with spoken turn-by-turn guidance in the browser. Without Valhalla, these routes use MOTIS and show no Start button. Add `?simulate=1` to the address to try guidance on a desktop. See the [navigation guide](docs/navigation.md) for setup and limits.

## Android app

A native Android app lives in [android/](android/README.md). It uses Kotlin, Jetpack Compose and MapLibre Native, draws the same map style, and talks to the same server endpoints as the web app. Every pull request builds it on GitHub.

## Moving an existing server

To move a server running the original pilot to the current setup, with Valhalla, the transit gateway, the OpenStreetMap and Wikimedia sign-in apps and a rebuilt place catalog, follow the [migration runbook](docs/migration.md).
