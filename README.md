# Wayline

Wayline is a privacy-first, open-source web map built for worldwide use. The current pilot covers Calgary and nearby communities, where you can search for places, get directions, plan transit trips, and download the area for offline browsing.

## How Wayline works

Wayline uses Google Maps as a reference for where search, results, map controls, and place details belong. Its colors, icons, and map styling are its own. On wide screens, you can browse a category, open a place, and keep the results and the map in view. The Overview tab puts the address, hours, website, and phone together when those details are available.

The browser draws the map from vector tiles and reads just the parts of the archive needed for the current view. MapLibre GL JS uses WebGL, with a Leaflet and Canvas fallback. The worldwide design pairs an online basemap with regional downloads and services. In the current Calgary pilot, place suggestions and category filters run locally, the Calgary download supports offline browsing and place search, and directions and departure boards use the local MOTIS service.

See the [architecture guide](docs/architecture.md) for how Wayline builds its data, draws and labels the map, ranks places, and updates offline downloads.

## Tools

- TypeScript, Vite, and Node.js for the web app and build tools.
- MapLibre GL JS and Leaflet for map rendering, with OpenStreetMap data from Protomaps and [PMTiles](https://github.com/protomaps/go-pmtiles/releases).
- [MOTIS](https://github.com/motis-project/motis/releases/tag/v2.11.4) for address search and routing with Calgary Transit data.
- Osmium for OpenStreetMap data preparation, Lucide for icons, and Caddy for self-hosting.

## Place overviews

Run `npm run data:prepare -- --pois --overviews` to rebuild the place catalog and import English blurbs for landmarks and localities with OpenStreetMap Wikidata tags. Use `--overviews` alone to refresh blurbs against the existing catalog. The place panel uses the OpenStreetMap description when available, then checks for a Wikivoyage lead, a Wikipedia lead, or a Wikidata description. The generated `public/maps/place-overviews.json` is served locally and included in the offline map pack. Article excerpts are credited under CC BY-SA 4.0 and Wikidata descriptions under CC0.

## Area outlines

Run `npm run data:prepare -- --areas` to extract area boundaries from OpenStreetMap with Osmium. Rebuilding the place catalog also refreshes these outlines. Wayline uses the local boundaries to name dropped pins and outline neighbourhoods, including while offline.

## Search filters

Category and cuisine searches use the offline place index. Rating filters use imported Mangrove reviews. To make known price tiers searchable, add a `priceLevel` from 1 to 4 under the place’s OSM type and ID in `config/search-overrides.json`. The Price control is available when matching places have price tiers.

## Transit departures

Station departure boards use the local MOTIS service. Run `npm run transit:vehicles` to keep Calgary Transit vehicle positions and departure-board service alerts up to date. Append `-- --once` to fetch both feeds once.

## Turn-by-turn navigation

Driving, cycling and walking routes come from Valhalla when the server runs it, with spoken turn-by-turn guidance in the browser. Without Valhalla, these routes use MOTIS and show no Start button. Add `?simulate=1` to the address to try guidance on a desktop. See the [navigation guide](docs/navigation.md) for setup and limits.
