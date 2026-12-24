# The browser reads a pack's places with SQLite

**Decided:** 23 December 2026. **Status:** in force.

## Context

A pack holds its places as a SQLite database, the same tables as the server's place store with a text index. The phone apps can read that file as it is. A browser has no SQLite of its own, so the plan left open whether it would get a second, more compact file.

## Decision

The web app reads the same file with [SQLite's own WebAssembly build](https://sqlite.org/wasm) (`@sqlite.org/sqlite-wasm`), in a worker. A small read-only file system hands SQLite the parts of the saved file it asks for, so a large city is never loaded whole. It loads only when the site can't be reached and an area is saved.

## Alternatives

A compact file of our own, which would need a second build stage and a second set of queries, and would hold the same data twice on the server. Loading the whole database into memory, which is simpler but too much for a phone with a large city. SQLite's own storage in the browser's private file system, which only one tab can hold open at a time.

## Cost

About 0.5 MB more to save with the first area. Ranking is written again in TypeScript and is simpler than the server's: no wrong letters, and SQLite's own text score. It goes when the shared core can rank a pack's matches.

More: [the plan](../data.md#offline-packs).
