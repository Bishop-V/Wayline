# Static PMTiles for the map

**Decided:** 14 December 2026. **Status:** in force.

## Context

The basemap changes only when the data is rebuilt.

## Decision

Serve the map as static PMTiles from Caddy or a CDN; the same files work offline.

## Alternatives

Martin or another tile server.

## Cost

Live tile layers would need a tile server beside the static basemap.

More: [the comparison](../options.md#map-tiles).
