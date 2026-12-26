# Wayline

Wayline is a proof of concept showing that a map built exclusively on free and open data can deliver a fast, modern, user-first experience—without a centralized gatekeeper or surveillance business model. It brings together open ecosystems (OpenStreetMap, Protomaps, Wikimedia Commons, Panoramax, MOTIS, and Valhalla) behind one polished interface that works privately by default, supports offline regions, and makes it easy to send fixes straight back to OpenStreetMap.

Instead of one giant cloud server hosting the entire planet, Wayline is designed around a decentralized network of small, independent regional servers working together. Smaller servers let communities update their own regions independently—so local map edits, places, and transit stay fresh—and when coverage overlaps, clients can automatically prioritize whichever server has the most recent data.

The demo is available here: [Wayline](https://phobos-station.uk/wayline/)

## What it does

- **Map and search:** a vector map in light and dark, place and address search, and category browsing with filters.
- **Place pages:** hours, contact details, photos from Wikimedia Commons and Panoramax, and short overviews.
- **Directions:** driving, cycling, walking and transit routes, with spoken turn-by-turn guidance in the browser.
- **Editing:** people can suggest fixes, add missing places, or edit the map, and every change goes to OpenStreetMap.
- **Offline:** the configured region can be downloaded for browsing and place search without a connection.
- **Phone apps:** native apps for [Android](android/README.md) and [iOS](ios/README.md) draw the same map and talk to the same server.

## Run it locally

New to the code? [Finding your way around](docs/code-tour.md) runs Wayline on a made-up town with no map downloads, and says where things are.

You need Node.js 22.18 or newer (the build alone works on 20.19+ or 22.12+).

```sh
npm ci
npm run tools:install   # PMTiles and MOTIS, on Linux x64 and arm64
wayline data sync       # build wayline first (below); map data, fonts and icons from the server's data settings
npm run data:prepare    # place data not built by sync
wayline serve           # in a second terminal: API, accounts and search
npm run dev
```

`wayline` is the server program: run `cargo build --release --locked --bin wayline` in `server/` with [Rust](https://rustup.rs) and put `target/release/wayline` on your `PATH`. Its settings are in [Running a Wayline server](server/RUNNING.md).

Add `-- --routing` to the `data:prepare` step to build the MOTIS graph that address search and directions use.

On other platforms, install the [PMTiles](https://github.com/protomaps/go-pmtiles/releases) and [MOTIS](https://github.com/motis-project/motis/releases/tag/v2.11.4) releases yourself. Some data steps also need [Osmium](https://osmcode.org/osmium-tool/). To use another city, change [`config/region.json`](config/region.json); nothing else in the code names a city.

For a production build, run `npm run build` and then `npm start`. Before a pull request, run `npm run check`, `npm test` and `npm run build`.

To run a public Wayline server with the one `wayline` program, follow [Running a Wayline server](server/RUNNING.md). The `stable` branch is the newest release and `unstable` is the continuous one ([releases](docs/backend/releases.md#branches)).

The [live visual checks](.github/workflows/live-visual.yml) run against the deployed site; run them locally with `npm run test:visual`.

The browser checks run on every pull request against a made-up town (`tests/visual/fixtures`) that `wayline serve` serves from a debug build: search suggestions, the place page photo, the right-click menu, Save to a list, the account menu, Escape and the copy message, at desktop and phone size. Run them with `cargo build -p wayline-server` in `server/`, `WAYLINE_DATA=server WAYLINE_BASEMAP=world npm run build`, then `npm run test:browser`.

The same job adds up what a first visit downloads before the app starts, gzipped, and fails when it goes over the limit in `config/startup-size.json`. Check a build with `node scripts/startup-size.mjs`. Code that the first screen doesn't need can load later with `import()`; raise the limit only on purpose.

## Documentation

- [Vision](docs/vision.md): what Wayline is for and the principles behind it.
- [Architecture](docs/architecture.md): how Wayline builds its data, draws and labels the map, ranks places, and updates offline downloads.
- [Preparing map and place data](docs/data.md): place overviews, area outlines, traffic lights and parking, and search filters.
- [Place contributions](docs/contributions.md): suggesting edits, adding places, and the full map editor.
- [Place photos](docs/commons-photos.md): Wikimedia Commons and Panoramax photos, and photo uploads.
- [Accounts](docs/accounts.md): Wayline accounts and OpenStreetMap sign-in.
- [Wayline server](docs/backend/README.md): the plan for one Rust backend that every client uses, and how to port Wayline onto it.
- [Transit](docs/transit.md): trip planning, Transitous, and departure boards.
- [Turn-by-turn navigation](docs/navigation.md): Valhalla routes and spoken guidance.
- [Moving a server](docs/migration.md): steps a live server needs after a change.
- [Native apps](docs/native-apps.md): Android and iOS feature parity status.
- [Google Maps reference](docs/google-maps/README.md): how Google Maps behaves, and where Wayline matches it.
- [Contributing](CONTRIBUTING.md): how to report bugs, suggest ideas and send pull requests.
- [Rules for changes](AGENTS.md): rules for anyone changing the code, people and coding agents alike.

## License

Copyright (c) 2026 Wayline contributors.

Wayline is under the [GNU General Public License, version 3](LICENSE) or, at your option, any later version (`GPL-3.0-or-later`). Notices for the data and code it builds on are in [licenses/](licenses/).
