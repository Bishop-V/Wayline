# Wayline's own search index on tantivy

**Decided:** 14 December 2026. **Status:** in force.

## Context

Search must rank places, categories and opening hours well in any city, and the same ranking must run offline.

## Decision

Build Wayline's own index on tantivy, embedded in the server, with Photon kept as an optional worldwide fallback. A self-hosted Photon is a long-term item, since today's host lacks the disk space.

## Alternatives

Meilisearch, Photon alone, Nominatim, Pelias.

## Cost

The largest phase of the port, and quality depends on our own tuning. Search quality cases and the comparison step come first.

More: [the comparison](../options.md#search-engine).
