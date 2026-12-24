# Decision records

Why the server is built the way it is. Each record is short: the context, the decision, the alternatives and the cost. The full comparisons are in [options weighed](../options.md).

To change a decision, add a new record that replaces the old one and say so in both, so the history stays readable. Number records in order.

| Record | Decided |
| --- | --- |
| [0001: Rust for the server](0001-rust.md) | 14 December 2026 |
| [0002: One process made of modules](0002-one-process.md) | 14 December 2026 |
| [0003: axum for HTTP](0003-axum.md) | 14 December 2026 |
| [0004: REST and JSON, described code-first with OpenAPI](0004-rest-openapi-code-first.md) | 14 December 2026 |
| [0005: Wayline's own search index on tantivy](0005-search-on-tantivy.md) | 14 December 2026 |
| [0006: SQLite now, PostgreSQL with PostGIS on a bigger server](0006-sqlite-now-postgresql-later.md) | 14 December 2026, replaced by 0014 |
| [0007: Valhalla for streets and MOTIS for transit, behind traits](0007-routing-and-transit-engines.md) | 14 December 2026 |
| [0008: Static PMTiles for the map](0008-static-tiles.md) | 14 December 2026 |
| [0009: WebSocket and snapshot endpoints for live data](0009-live-updates.md) | 14 December 2026 |
| [0010: Logic shared with the apps through a Rust core](0010-shared-rust-core.md) | 14 December 2026 |
| [0011: A NixOS module, a container image and a static binary](0011-deployment.md) | 14 December 2026, extended 16 December 2026 |
| [0012: Wayline as a federated system](0012-federation.md) | 16 December 2026 |
| [0013: Generators for modules and endpoints](0013-module-generators.md) | 16 December 2026 |
| [0014: SQLite by default, PostgreSQL as an option for bigger servers](0014-sqlite-default-postgresql-option.md) | 18 December 2026, replaces 0006 |
| [0015: The browser reads a pack's places with SQLite](0015-packs-in-the-browser.md) | 23 December 2026 |
