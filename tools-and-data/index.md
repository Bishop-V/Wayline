---
layout: default
title: Tools and data
section: tools
---

# Tools and data

| Component | Role |
| --- | --- |
| TypeScript, Vite, and Node.js | Web application, development server, and build and data scripts |
| MapLibre GL JS | Primary WebGL map renderer |
| Leaflet and Protomaps for Leaflet | Canvas map fallback |
| Protomaps and PMTiles | Regional vector tiles and a single archive served with HTTP range requests |
| Osmium | Extract and prepare OpenStreetMap place records for search and place panels |
| MOTIS | Address geocoding, street routing, transit itineraries, and departure data |
| Lucide | Icons for map controls, place categories, and actions |
| Caddy | Example static host and same-origin reverse proxy for local services |

[Package manifest](https://github.com/Bishop-V/Wayline/blob/main/package.json) · [Caddy configuration](https://github.com/Bishop-V/Wayline/blob/main/config/Caddyfile)

## Data sources

- **OpenStreetMap** supplies basemap features, the regional routing graph, and tagged place details. Wayline prepares a Calgary-area archive and named-place indexes. [OpenStreetMap attribution and licensing](https://www.openstreetmap.org/copyright) · [Regional configuration](https://github.com/Bishop-V/Wayline/blob/main/config/region.json)
- **Calgary Transit** supplies GTFS schedules for routing and departures. The app can also show vehicle positions when the optional live feed is running. [Static scheduling data](https://data.calgary.ca/d/npk7-z3bj) · [Vehicle position feed](https://data.calgary.ca/d/am7c-qe3u)
- **Wikimedia** supplies optional, attributed place descriptions and photos. The import can use Wikivoyage, Wikipedia, and Wikidata for text, and Wikimedia Commons for photos. [Place data preparation](https://github.com/Bishop-V/Wayline/blob/main/scripts/prepare-data.mjs)
- **Mangrove** supplies optional local copies of community reviews. Review cards link to the original and include their licence. [Review import](https://github.com/Bishop-V/Wayline/blob/main/scripts/prepare-reviews.mjs)
