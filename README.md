# Wayline

Wayline is a privacy-first, open-source web map for Calgary and nearby communities. It supports place search, directions, transit, and offline map browsing.

## Tools

- TypeScript, Vite, and Node.js for the web app and build tools.
- MapLibre GL JS and Leaflet for map rendering, with OpenStreetMap data from Protomaps and [PMTiles](https://github.com/protomaps/go-pmtiles/releases).
- [MOTIS](https://github.com/motis-project/motis/releases/tag/v2.11.4) for address search and routing with Calgary Transit data.
- Osmium for OpenStreetMap data preparation, Lucide for icons, and Caddy for self-hosting.

## Place overviews

Run `npm run data:prepare -- --pois --overviews` to rebuild the place catalog and import English blurbs for landmarks and localities with OpenStreetMap Wikidata tags. Use `--overviews` alone to refresh blurbs against the existing catalog. The place panel uses the OpenStreetMap description when available, then checks for a Wikivoyage lead, a Wikipedia lead, or a Wikidata description. The generated `public/maps/place-overviews.json` is served locally and included in the offline map pack. Article excerpts are credited under CC BY-SA 4.0 and Wikidata descriptions under CC0.
