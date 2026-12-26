# Finding your way around the code

For a developer new to Wayline: what each folder is for, where a request goes, and how to run the whole thing on a made-up town without downloading any map data.

## Run it on the made-up town

You need [Rust](https://rustup.rs) and Node.js 22.18 or newer. From a fresh clone:

```sh
npm ci
(cd server && cargo build -p wayline-server)
WAYLINE_DATA=server WAYLINE_BASEMAP=world npm run build
node tests/visual/demo-server.mjs
```

Then open <http://127.0.0.1:8199/#map=17/0.0006/0.001> and search for "Harbour Light". You get the real server and web app, with the town's places, search, place pages and accounts. The map behind them is blank on purpose, and routing, transit and live vehicles answer from stand-ins in [demo-server.mjs](../tests/visual/demo-server.mjs). Some things, such as satellite imagery and reviews, still come from their providers on the internet.

After a change to the web app, run the `npm run build` line again and restart the server. After a change to the server, run `cargo build` again and restart it. The browser checks use the same town: `npm run test:browser`.

For real map data, follow [Run it locally](../README.md#run-it-locally).

## The folders

| Folder | What is in it |
| --- | --- |
| [server/](../server) | The server, in Rust: one program, `wayline` |
| [src/](../src) | The web app, in TypeScript, with no framework |
| [clients/](../clients) | API types generated from the server's description; don't edit them |
| [config/](../config) | The only place for values about one region, plus web app settings |
| [tests/](../tests) | Web unit tests; `tests/visual` holds the browser checks and the made-up town |
| [scripts/](../scripts) | Build and check helpers, and the older data scripts |
| [nix/](../nix) | NixOS module and packages, with their virtual machine tests |
| [android/](../android), [ios/](../ios) | The phone apps |
| [docs/](.) | How things work and why |

## The server's crates

Each crate in [server/crates](../server/crates) has a `README.md` with its endpoints and settings. A crate may only use crates in layers below it, and modules never use each other ([boundaries](backend/design.md#crates-and-their-boundaries)).

| Crate | What it does |
| --- | --- |
| [wayline-model](../server/crates/wayline-model) | The API's request, response and error types |
| [wayline-kit](../server/crates/wayline-kit) | What modules share: settings, the HTTP client, caches, rate limits, the `Module` trait |
| [wayline-basemap](../server/crates/wayline-basemap) | Reads named places out of the map archive |
| [wayline-search](../server/crates/wayline-search) | Place and address search |
| [wayline-places](../server/crates/wayline-places) | Place and area pages, photos and reviews |
| [wayline-routing](../server/crates/wayline-routing) | Street routes and travel time areas, through Valhalla |
| [wayline-transit](../server/crates/wayline-transit) | Trips and departure boards, through MOTIS |
| [wayline-live](../server/crates/wayline-live) | Live vehicles and service alerts |
| [wayline-packs](../server/crates/wayline-packs) | Areas people keep on their device |
| [wayline-accounts](../server/crates/wayline-accounts) | Accounts, sign-in and sync |
| [wayline-context](../server/crates/wayline-context) | Weather and other things around a place that aren't map data |
| [wayline-build](../server/crates/wayline-build) | Builds the data from an OpenStreetMap extract (`wayline data sync`) |
| [wayline-server](../server/crates/wayline-server) | The `wayline` command: settings, middleware and wiring |

## The web app (`src/`)

`src/` is flat except for [editor/](../src/editor). Start from the row for the feature you're changing:

| Area | Files |
| --- | --- |
| Shell & state | `main.ts` (startup & wiring), `ui.ts`, `address.ts` (URL hash), `region.ts`, `region-time.ts`, `server-api.ts` |
| Map & style | `map-view.ts` (MapLibre instance), `map-style.ts`, `map-palette.ts`, `map-detail.ts`, `map-renderer.ts` (pin placement & overlays), `map-pin-layer.ts`, `map-layers.ts`, `map-overlays.ts`, `side-streets.ts`, `street-markings.ts`, `indoor.ts` |
| Search & places | `search-panel.ts`, `places.ts`, `place-search.ts`, `world-search.ts`, `areas.ts`, `place-sheet.ts`, `place-rows.ts`, `place-hours.ts`, `place-photos.ts`, `place-reviews.ts`, `photo-viewer.ts` |
| Directions & transit | `directions-panel.ts`, `route-suggestions.ts`, `routing.ts`, `valhalla.ts`, `motis.ts`, `transit.ts`, `departure-board.ts`, `live-transit.ts`, `vehicle-trips.ts`, `navigation.ts` |
| Accounts & lists | `account.ts`, `account-api.ts`, `account-settings.ts`, `saved-lists.ts`, `saved-lists-ui.ts`, `list-sync.ts`, `recents.ts` |
| Editing & contributions | `place-editor.ts`, `contribute.ts`, `hours-editor.ts`, `osm-api.ts`, `osm-login.ts`, `editor/` (full map editor) |
| Offline | `offline.ts`, `offline-map.ts`, `offline-places.ts`, `offline-db.ts`, `offline-store.ts` |

## Generated files

Don't edit these by hand; rebuild them with the command listed:

| Files | Rebuilt by |
| --- | --- |
| `src/editor-presets.json` | `node scripts/build-editor-presets.mjs` |
| `src/place-types.json` | `node scripts/build-place-types.mjs` |
| `server/openapi.json`, `clients/typescript/schema.d.ts` | `(cd server && cargo xtask spec) && npm run api:types` |
| `android/app/src/main/assets/styles/*.json` | `npm run android:style` |

## Where a request goes

Take a search typed into the web app:

1. The app calls `/api/wayline/v1/search/suggest` through [src/server-api.ts](../src/server-api.ts).
2. `wayline serve` runs it through its middleware ([middleware.rs](../server/crates/wayline-server/src/middleware.rs)): request id, logs, time limit, rate limit.
3. The router built in [modules.rs](../server/crates/wayline-server/src/modules.rs) hands it to the search module's handler ([api.rs](../server/crates/wayline-search/src/api.rs)).
4. The handler reads the search index ([index.rs](../server/crates/wayline-search/src/index.rs)) that `wayline data sync` built.
5. The answer is a type from `wayline-model`, so the web app's copy of the type always matches.

Anything that isn't an API path is a file of the web app, served by [site.rs](../server/crates/wayline-server/src/site.rs). A few older paths the web app still calls, such as MOTIS address search, go through a proxy straight to the engine ([Caddyfile](../config/Caddyfile)).

## Good first places to look

- **One endpoint from end to end:** weather. It is small: [weather.rs](../server/crates/wayline-context/src/weather.rs) and its crate's README.
- **A data stage:** [rail_lines.rs](../server/crates/wayline-build/src/stages/rail_lines.rs) reads the extract and writes a map file.
- **A web feature with its logic apart from the page:** [station-exit.ts](../src/station-exit.ts) and its [test](../tests/station-exit.test.ts).
- **Adding something new:** [Extending the server](backend/extending.md) walks through a new endpoint, module and data source.

Before a pull request, read [CONTRIBUTING.md](../CONTRIBUTING.md) and [AGENTS.md](../AGENTS.md).
