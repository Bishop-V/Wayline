---
layout: default
title: Getting started
section: setup
---

# Getting started

Clone [Bishop-V/Wayline](https://github.com/Bishop-V/Wayline) and run the commands below from the checkout. Use Node.js 24.22.3 or newer, npm, Git, curl, and tar. The tool installer supports Linux on x64 and arm64.

## Start the map

```sh
npm ci
npm run tools:install
npm run data:prepare
npm run dev
```

Open the local URL printed by Vite. The first data preparation downloads and extracts the regional map. To serve a production build with the map and offline download assets, run:

```sh
npm run build
npm start -- --map-only
```

## Add routing and richer place data

- Install Osmium and run `npm run data:prepare -- --pois --overviews` to prepare tagged places and optional descriptions. Add `--photos` to import licensed thumbnails.
- Run `npm run data:prepare -- --routing --metro-routing` to build the wider regional MOTIS routing data. Use `npm start` to serve the built app and start the prepared local MOTIS service.
- Run `npm run transit:vehicles` separately if you want live vehicle positions. Scheduled departures use the prepared transit timetable.

Before changing the app, confirm the map loads and local search works. Use `npm run check` for TypeScript checks and `npm run build` to validate the production bundle and offline assets.

[Repository README](https://github.com/Bishop-V/Wayline/blob/main/README.md) · [Data preparation script](https://github.com/Bishop-V/Wayline/blob/main/scripts/prepare-data.mjs)
