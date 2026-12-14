# Moving a server to the new Wayline setup

This runbook takes a server that runs the Calgary pilot as it was at commit `d8a381b` to the current setup:

| Change | What it adds on the server | Guide |
| --- | --- | --- |
| Coverage areas ([#2](https://github.com/Bishop-V/Wayline/pull/2)) | Nothing new to run. `config/region.json` now has `mapBounds` and a `coverage` list. | [architecture](architecture.md) |
| Turn-by-turn navigation ([#1](https://github.com/Bishop-V/Wayline/pull/1)) | A Valhalla service on `127.0.0.1:8002`, run with Docker. | [navigation](navigation.md) |
| Transitous transit ([#5](https://github.com/Bishop-V/Wayline/pull/5), [#7](https://github.com/Bishop-V/Wayline/pull/7)) | Nothing for now. Transitous is off by default and trip plans go straight to MOTIS. See [Adding Transitous later](#adding-transitous-later). | [README](../README.md#transit-trip-planning) |
| Place contributions ([#3](https://github.com/Bishop-V/Wayline/pull/3) and later) | A rebuilt place catalog. The OpenStreetMap app is already registered. | [contributions](contributions.md) |
| Commons photos ([#4](https://github.com/Bishop-V/Wayline/pull/4)) | A Wikimedia OAuth app and a Caddy route for its sign-in. | [place photos](commons-photos.md) |
| Traffic lights and parking | A new `map-details.geojson` built from the OpenStreetMap extract. See [Adding traffic lights and parking](#adding-traffic-lights-and-parking). | [architecture](architecture.md) |
| Accounts | An accounts service on `127.0.0.1:8099` (`npm run accounts`, Node.js 22.13+) and a Caddy route. See [Adding accounts](#adding-accounts). | [accounts](accounts.md) |
| Any city | A rebuild. Optionally, traffic lights and parking from a wider extract, and a world basemap. See [Making Wayline work in any city](#making-wayline-work-in-any-city). | [architecture](architecture.md) |

Do the steps in order. Each one ends with a check, and the site keeps working between steps. The slow part is the North America routing build in step 8, which can run on its own after everything else is live.

## Before you start

### What the server needs

| Item | Needed for | Estimate |
| --- | --- | --- |
| Node.js 20.19+ or 22.12+ | Building with Vite 8 | `npm test` runs TypeScript tests directly, which needs Node 22.18 or newer. |
| Docker with the Compose plugin | Valhalla | The `valhalla-scripted` image is a few GB (not measured). |
| Osmium and the tools from `npm run tools:install` | Rebuilding the place catalog | Already installed if the pilot was built on this server. |
| Disk for Valhalla, Alberta test | Step 7 | The Alberta extract is 337 MB; tiles add a few hundred MB more. Minutes to build. |
| Disk for Valhalla, North America | Step 8 | The extract is 18.2 GB. Plan on 60–70 GB free in total for the extract, tiles and working space. |
| Memory for Valhalla, North America | Step 8 | About 16 GB during the tile build. Serving afterwards needs much less. |
| Time for Valhalla, North America | Step 8 | Several hours, plus the download. |
| Disk for backups | Step 1 | Tens of MB for `dist` and `public/maps` (the Calgary offline pack is about 64 MB). |

The extract sizes come from Geofabrik's download pages (December 2026). The disk, memory and time figures for North America are estimates and haven't been measured on a real build. Check `du -sh .data/valhalla` and the build's peak memory the first time, and lower `VALHALLA_THREADS` if the build is killed for running out of memory.

### How this runbook assumes the site is served

The repository's [Caddyfile](../config/Caddyfile) serves `dist` on `127.0.0.1:8088` and forwards the APIs to local services. The public address `https://phobos-station.uk/wayline/` is expected to sit in front of it and pass requests through with the `/wayline` prefix removed. The app uses relative addresses, so the prefix doesn't matter to it.

If your public Caddy has its own copy of the `handle` blocks instead of passing everything to `127.0.0.1:8088`, copy the new blocks from `config/Caddyfile` into it in step 6. All commands below run from the Wayline folder on the server.

## 1. Back up

```sh
cd /path/to/wayline
git rev-parse HEAD > ../wayline-before-migration.txt   # expect d8a381b…
cp -a dist ../wayline-dist-before-migration
cp -a public/maps ../wayline-maps-before-migration
cp config/Caddyfile ../wayline-Caddyfile-before-migration
git status --short   # note any local edits, for example to config files
```

Back up your public Caddy configuration too if it is a separate file. `.data` holds the MOTIS graph, the OpenStreetMap extracts and the live transit snapshots. This migration doesn't change them, so there is no need to copy them.

**Check:** the three copies exist next to the Wayline folder, and `wayline-before-migration.txt` holds the commit the site runs today.

## 2. Get the new code

```sh
git fetch origin
git switch main
git pull --ff-only
npm ci
npm run check
npm test
```

If `git pull` stops because of local edits, stash them (`git stash`) and reapply the ones you still need afterwards. The new code reads the same `config/region.json` values for Calgary, so nothing needs to change there.

**Check:** `npm run check` prints no errors, and `npm test` reports every test as passing.

## 3. Rebuild the place catalog

Place pages now show when a place was last checked and may ask whether it is still open. Those dates come from the place catalog, so rebuild it:

```sh
npm run data:prepare -- --pois
```

This reuses the OpenStreetMap extract already in `.data` and doesn't re-cut the basemap, because the map bounds haven't changed. It rewrites `public/maps/poi-catalog.json`, `areas.geojson`, `indoor.geojson` and tries to refresh the Mangrove reviews (a failure there only prints a warning). To use fresh OpenStreetMap data instead, delete `.data/calgary.osm.pbf` first (or `.data/calgary-metro.osm.pbf` with `--metro-routing`, if that is what the server uses).

**Check:**

```sh
node -e 'const c=require("./public/maps/poi-catalog.json");console.log(c.length,"places,",c.filter(p=>p.lastEdited).length,"with an edit date,",c.filter(p=>p.checkDate).length,"with a check date")'
```

Most places should have an edit date. If none do, the extract the server uses carries no timestamps. Places then show no "last checked" line or "still open" question, and everything else works; switching `osmSource` in `config/region.json` to an extract with timestamps fixes it.

## 4. Register the sign-in apps

Both client IDs are public, so they can live in the build. Neither app needs a client secret; don't put one anywhere.

**OpenStreetMap** (editing from place pages). Already done: the app is registered and its client ID is in `config/contributions.json` on main ([#10](https://github.com/Bishop-V/Wayline/pull/10)), so the build picks it up with no extra step. The registration steps are in [contributions](contributions.md#setting-up-openstreetmap-sign-in) if a new site address ever needs one.

The newer editing features, "Add a missing place", moving a place's pin and the questions that fit the kind of place, are off on the live map (`addPlaces`, `movePlaces` and `placeQuestions` in `config/contributions.json`). They can be tried with `?osm=test`, which needs a separate account and app on OpenStreetMap's test server; see [Trying edits on the test server](contributions.md#trying-edits-on-the-test-server). None of that is needed for this migration.

**Wikimedia** (Commons photo uploads). Needs your own Wikimedia account. Follow [place photos](commons-photos.md#registering-the-sign-in-app-owner-step):

- Propose an OAuth 2.0 client at `Special:OAuthConsumerRegistration/propose/oauth2` on meta.wikimedia.org.
- Callback URL `https://phobos-station.uk/wayline/`, exactly, with the trailing slash.
- Not confidential, authorization code only, project `commonswiki`, grants Basic rights, Upload new files and Edit existing pages.
- Until a Wikimedia OAuth administrator approves it, usually within a few days, only your account can sign in.

**Where the Wikimedia ID goes.** Put it in `.env.local` in the Wayline folder. Vite reads it at build time, and git ignores it, so `git pull` stays clean:

```sh
VITE_WIKIMEDIA_CLIENT_ID=<Wikimedia client application key>
```

Or put it in `wikimedia.clientId` in `config/contribute.json`. That file name differs from the OpenStreetMap one, `contributions.json`, by three letters, so check which one you're editing.

You can skip the Wikimedia app and come back to it. Without its ID, the **Add photo** button stays hidden; live photos work anyway. Rebuild (step 5) after adding it.

**Check:** `grep clientId config/contributions.json` shows the OpenStreetMap ID, and `cat .env.local` shows the Wikimedia ID if you added it.

## 5. Build the site

```sh
npm run build
```

`npm run build` writes `dist` in place, so the site serves the new version as soon as it finishes. The new app already works with the old Caddy setup: it finds no Valhalla and uses MOTIS for every route.

**Check:** `ls dist` shows `index.html`, `osm-login.html` and `offline-assets.json`. Open the site, search for a place and plan a walking route.

**North America basemap.** If the server shows the North America map, build with `WAYLINE_BASEMAP=north-america npm run build` instead. The archive must already be at `.data/basemaps/north-america-20261201.pmtiles` (`node scripts/prepare-north-america.mjs` makes it). A plain `npm run build` empties `dist` and serves the Calgary archive; the North America file itself stays in `.data/basemaps`. With this build `dist/maps` holds a hard link to that file and there is no `offline-assets.json`, because the online map has no offline pack.

## 6. Update Caddy

If your public web server sends the site to `npm start` (vite preview on `127.0.0.1:4173`) rather than to this Caddyfile, skip the Caddy changes: the preview server already forwards Valhalla, the Wikimedia token and MOTIS. Restart the service that runs `npm start` instead, then run the checks below against `http://127.0.0.1:4173`.

The new [Caddyfile](../config/Caddyfile) adds:

- `/api/valhalla/route` and `/api/valhalla/status` to Valhalla on `127.0.0.1:8002`;
- a commented-out route for the Transitous gateway, left off for now (trip plans, geocoding and departures still go to MOTIS on `127.0.0.1:8097`);
- `POST /api/wikimedia/oauth2/access_token` to Meta-Wiki for the Wikimedia sign-in.

Restart the Caddy process that serves this file so it picks up the change. The Caddyfile turns Caddy's admin API off (`admin off`), so `caddy reload` can't reach it: restart the service instead (for example `systemctl restart caddy`), or stop it and run `caddy run --config config/Caddyfile` again. Expect a second or two without the site. Carry over any blocks you added yourself.

**Check:**

```sh
curl -s -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:8088/api/v6/plan?fromPlace=51.044700,-114.071900&toPlace=51.078200,-114.130000&transitModes=TRANSIT'   # 200
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8088/api/valhalla/status   # 502 until Valhalla runs
```

Then, on the public site:

- Plan a transit trip and a walking route in Calgary. Both should work as before.
- Open a business's place page. It should show "Last checked" or "Last edited", and **Suggest an edit**.
- With the OpenStreetMap client ID set, **Sign in with OpenStreetMap** should open a popup and return you signed in. To test an edit without touching real data, use the OSM development server described in [contributions](contributions.md#setting-up-openstreetmap-sign-in).
- With the Wikimedia ID set, **Add photo** should appear on a place's Overview, and sign-in should come back to the site.

## 7. Valhalla: Alberta test

```sh
VALHALLA_PBF_URL=https://download.geofabrik.de/north-america/canada/alberta-latest.osm.pbf \
  docker compose -f config/valhalla/compose.yml up -d
docker compose -f config/valhalla/compose.yml logs -f
```

The tiles go to `.data/valhalla`. When the log says the service is running:

**Check:**

```sh
curl -s http://127.0.0.1:8002/status
curl -s http://127.0.0.1:8088/api/valhalla/status
curl -s -X POST http://127.0.0.1:8088/api/valhalla/route -H 'Content-Type: application/json' \
  -d '{"locations":[{"lat":51.0447,"lon":-114.0719},{"lat":51.0782,"lon":-114.13}],"costing":"auto"}' | head -c 300
```

The first two return JSON, and the third returns a route. Reload the site, plan a driving route in Calgary, and press **Start**. On a desktop, add `?simulate=1` to the address to drive along the route without location access.

## 8. Valhalla: North America

Check free disk (`df -h .`) and memory first: see [What the server needs](#what-the-server-needs). Routing keeps working during the build, because the app falls back to MOTIS and hides the Start button while Valhalla is down.

```sh
docker compose -f config/valhalla/compose.yml down
mv .data/valhalla .data/valhalla-alberta
VALHALLA_REBUILD=True docker compose -f config/valhalla/compose.yml up -d
docker compose -f config/valhalla/compose.yml logs -f
```

Leave `VALHALLA_PBF_URL` unset; the default is the North America extract. If your user isn't in the `docker` group, run the `docker` commands with `sudo`. If the North America extract is already on disk from [Adding traffic lights and parking](#adding-traffic-lights-and-parking), copy it into `.data/valhalla` first (`cp --reflink=auto`) so it isn't downloaded again.

**Check:** the same three commands as step 7, then a long route, such as Calgary to Vancouver, on the site. Once it works:

- delete `.data/valhalla-alberta`;
- restart without `VALHALLA_REBUILD` from then on, so a restart reuses the tiles;
- note the image that worked (`docker compose -f config/valhalla/compose.yml images`) and pin it with `VALHALLA_IMAGE`, so an image update doesn't change routing unexpectedly;
- write down `du -sh .data/valhalla` and the peak memory, so the estimates above can be replaced with real figures.

If the build is killed for running out of memory, run it again with a lower `VALHALLA_THREADS`, for example `VALHALLA_THREADS=2`.

## Keeping it running

- **Valhalla:** rebuild with `VALHALLA_REBUILD=True` every week or two for fresh OpenStreetMap edits. Expect Valhalla to stop serving while it rebuilds, so routes fall back to MOTIS and the Start button is hidden until it finishes.
- **Place catalog:** run `npm run data:prepare -- --pois` after refreshing the extract, then `npm run build`.
- **Live vehicles:** `npm run transit:vehicles` is unchanged.

## Rolling back

Each piece can be turned off on its own:

- **Valhalla:** `docker compose -f config/valhalla/compose.yml down`. The site falls back to MOTIS.
- **Wikimedia uploads:** remove the ID from `.env.local` and rebuild.
- **OpenStreetMap sign-in:** set `clientId` in `config/contributions.json` to `""` and rebuild.

To go back to the previous version entirely:

```sh
cp ../wayline-Caddyfile-before-migration config/Caddyfile   # or restore your public Caddy config
# then restart Caddy as in step 6
rm -rf dist && cp -a ../wayline-dist-before-migration dist
rm -rf public/maps && cp -a ../wayline-maps-before-migration public/maps
git switch --detach "$(cat ../wayline-before-migration.txt)"
```

Valhalla can stay stopped with the old version. Run `npm ci` again if you need to rebuild on the old commit.

## Adding Transitous later

Transitous is off by default, so trip plans stay on the server. When development is far enough along to use it:

1. Run the gateway beside MOTIS, the same way you run MOTIS (a systemd service or similar), from the Wayline folder:

   ```sh
   WAYLINE_TRANSIT=hybrid \
   WAYLINE_CONTACT=https://phobos-station.uk/wayline/ \
   WAYLINE_VERSION=2026.12 \
   npm run transit:gateway
   ```

   `hybrid` asks MOTIS first and Transitous only when MOTIS finds no trips. `WAYLINE_CONTACT` goes into the `User-Agent` that Transitous asks for; use your website or a `mailto:` address. Leave `TRANSITOUS_DAILY_LIMIT` at 700, under the 720 plans a day that Transitous asks to be told about, unless you've agreed a higher figure with its maintainers.
2. In `config/Caddyfile`, remove `/api/v6/plan` from the `@journeys` line and uncomment the gateway block above it. Start the gateway **before** restarting Caddy, because every trip plan, walking and driving included, then goes through it.
3. Check a trip outside the local timetables, for example within Edmonton:

   ```sh
   curl -s -D - -o /dev/null 'http://127.0.0.1:8088/api/v6/plan?fromPlace=53.544400,-113.490900&toPlace=53.523200,-113.526300&transitModes=TRANSIT'
   ```

   It should answer `200` with `X-Wayline-Transit-Source: transitous`, and the site should show a credit line linking to Transitous's data sources.

Other settings are in the [README](../README.md#transit-trip-planning).

## Adding accounts

1. Check `node --version` prints 22.13 or newer.
2. Run the service beside MOTIS, the same way you run MOTIS (a systemd service or similar), from the Wayline folder:

   ```sh
   npm run accounts
   ```

   It keeps accounts in `.data/accounts.db`.
3. Copy the `/api/account/*` block and the `servers { trusted_proxies … }` global option from `config/Caddyfile` into the Caddy setup that serves the site, then restart Caddy as in step 6. If the site is served by `npm start`, restart that instead; it already includes accounts.
4. Check it:

   ```sh
   curl -s -D - http://127.0.0.1:8088/api/account/me
   ```

   It should answer `200` with `X-Wayline-Accounts: 1` and `{"account":null}`. On the site, **Menu → Account** should appear, and **Sign in with OpenStreetMap** there should come back signed in.

## Adding traffic lights and parking

The map draws traffic lights from zoom 16, and parking lots, with soft diagonal stripes, and their aisles from the same zoom. The Protomaps basemap carries none of these, so they come from the OpenStreetMap extract the place catalog already uses, through Osmium. Until the file is built the map simply leaves them out.

1. Make Osmium available for this run. On a NixOS host without it installed, use `nix shell nixpkgs#osmium-tool`, or set `OSMIUM_BIN` to an Osmium binary.
2. Build the details. On its own, `--details` uses the extract already in `.data` for the region (`<region id>-metro.osm.pbf` if present, otherwise `<region id>.osm.pbf`). To cover every city on the map, give it a wider extract with `--details-extract`, a file or a URL:

   ```sh
   npm run data:prepare -- --details --details-extract=https://download.geofabrik.de/north-america-latest.osm.pbf
   ```

   It writes `public/maps/map-details/` (one small file per quarter-degree cell, plus `cells.json`) and the regional `public/maps/map-details.geojson`, and prints how many signalled junctions, parking lots and parking aisles it found. The map loads only the cells around the view. `--pois` rebuilds the regional details too, but only from the regional extract, so run `--details-extract` again after a catalog refresh to keep the wider cells current.
3. Rebuild the site: `npm run build`, or `WAYLINE_BASEMAP=north-america npm run build` for the North America map.

**Check:**

```sh
node -e 'const d=JSON.parse(require("fs").readFileSync("public/maps/map-details.geojson","utf8"));const n=k=>d.features.filter(f=>f.properties.detail===k).length;console.log(n("traffic_signals"),"junctions,",n("parking"),"lots,",n("parking_aisle"),"aisles")'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8088/maps/map-details.geojson   # 200
```

On a server that serves the site with `npm start`, use `http://127.0.0.1:4173` in place of `http://127.0.0.1:8088` here and in the other checks.

Then zoom to a signalled junction in the region and in another city the extract covers, such as Vancouver: a small traffic light should appear at zoom 16, and nearby parking lots should be hatched with grey aisles.

With `--details-extract`, the details cover the whole extract. Without it, they cover the region's extract only. The cells stay out of the offline pack.

## Making Wayline work in any city

Shared code no longer assumes Calgary. The editor, place pages, opening hours, street routing and search work wherever the basemap reaches, and everything that belongs to one city now lives in `config/region.json`.

**What changed for a running server**

- **Suggest an edit and the guided editor** now open for any place on the map, not only places in the regional catalog. Place pages outside the catalog read their address, hours, phone and website live from OpenStreetMap.
- **Opening hours and trip times** use each place's own local time zone, so Open and Closed work in every city. The lookup is a new npm dependency, so run `npm ci` before building.
- **Street directions** work wherever Valhalla has tiles. Only transit is held to the region's coverage.
- **Search** outside the region also offers named places drawn on the visible map.
- **Transit names, links and feeds** (operator, light rail lines, fares, alerts, live vehicles, line shapes) come from the new `transit` object in `config/region.json`, and featured places from `featured`. `config/motis.yml` takes `{region}` and `{feed}` placeholders, filled from the region when `.data/config.yml` is first written. An existing `.data/config.yml` is left alone.
- `scripts/prepare-north-america.mjs` is now `scripts/prepare-basemap.mjs <name>`. The old command still works.

**What almaz needs to run**

1. Get the new code and rebuild. This alone brings the editor and live place pages to every city:

   ```sh
   cd /srv/data/wayline
   git pull
   npm ci
   WAYLINE_BASEMAP=north-america npm run build
   ```

2. Optional: traffic lights and parking across North America, as in [Adding traffic lights and parking](#adding-traffic-lights-and-parking). The North America extract is about 18 GB and is the one Valhalla's step 8 already downloads; if it's on disk, give its path instead of the URL.

   ```sh
   nix shell nixpkgs#osmium-tool -c npm run data:prepare -- --details --details-extract=https://download.geofabrik.de/north-america-latest.osm.pbf
   WAYLINE_BASEMAP=north-america npm run build
   ```

3. Optional: a world basemap, so the map itself goes beyond North America. The planet archive is about 120 GB (not measured here).

   ```sh
   node scripts/prepare-basemap.mjs world
   WAYLINE_BASEMAP=world npm run build
   ```

   Valhalla still has North America tiles only, so street directions elsewhere need a wider Valhalla build.

**Check:** open a place in Vancouver and one outside Canada. Each should show **Suggest an edit**, and its address and hours if OpenStreetMap has them.

**Moving the region somewhere else.** Edit `config/region.json`: `id`, `name`, `area`, `coverage`, `mapBounds`, `timeZone`, the OpenStreetMap and GTFS sources, `transit` and `featured`. Remove `.data/config.yml` so it's written again for the new region, then run `npm run data:prepare -- --pois` and rebuild. Leave out `gtfsSource` and `transit` for a region without transit data.

## Map layers, travel time and recents

The Layers button at the bottom left now opens Google Maps-style layers and a **Map details** panel, and the side bar lists recently viewed places. Pull main and rebuild:

```sh
cd /srv/data/wayline
git pull
npm run build
```

No new packages. Most layers load straight from outside providers in the browser, so almaz has nothing to run for them. The sources are in `config/map-layers.json`; set one to `null` to turn it off, or point it at your own server.

| Layer | Where it comes from | Notes |
| --- | --- | --- |
| Satellite | EOX Sentinel-2 cloudless 2024 | Free for non-commercial use (CC BY-NC-SA 4.0). About 10 m per pixel, so it's soft at street level. |
| Terrain | Mapzen terrarium tiles on Amazon S3 | Hillshading, free. |
| Transit, Biking | The basemap's own rail and cycleway lines | Works anywhere the basemap covers. |
| Street photos | Panoramax coverage | Uses `panoramax.api` in `config/contribute.json`. A picture opens in Panoramax's viewer. |
| Wildfires | NASA GIBS (VIIRS fire hotspots) | Free. |
| Air Quality | Open-Meteo, US AQI | Free for non-commercial use. |
| Traffic | None | Shown greyed out: there's no free worldwide live traffic source. |

**Travel time** needs Valhalla (step 7 or 8). It uses a new `/api/valhalla/isochrone` route, which is already in the vite preview proxy and in `config/Caddyfile`. If Caddy serves the site from that file, restart it. Without Valhalla the travel time bar says the routing server isn't answering.

**Globe view** only switches on with a worldwide basemap.

**Check:** open the site, hover the Layers button and turn on Terrain, then open More and switch to Satellite and back. With Valhalla running, choose a place and pick Travel time:

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' \
  -d '{"locations":[{"lat":49.2827,"lon":-123.1207}],"costing":"pedestrian","contours":[{"time":15}],"polygons":true}' \
  http://127.0.0.1:4173/api/valhalla/isochrone   # 200 with Valhalla, 502 without
```

## The full map editor

"Edit the map" (in the menu and on right-click) opens a full map editor for roads, paths, buildings, parks and points, in any city. It talks to OpenStreetMap straight from the browser with the sign-in that's already set up (step 4), so almaz has nothing new to run. Pull main and rebuild:

```sh
cd /srv/data/wayline
git pull
npm run build
```

No new packages, services or Caddy routes. It is on with `fullEditor: true` in `config/contributions.json`; set it to `false` and rebuild to hide it.

**Check:** open the site, zoom in on any street, open the menu and choose Edit the map. Roads and buildings should be drawn over the map after a moment, and clicking a road should open it in the side panel. To try a save without touching the real map, open the site with `?osm=test` first (see [contributions](contributions.md#trying-edits-on-the-test-server)).

## Phone numbers in the local format

Phone numbers typed in Suggest an edit, Add a missing place and the full editor are now saved in the format OpenStreetMap uses in the place's country (for example `+1-604-873-7000` in Canada and the US, `+33 1 23 45 67 89` in France). This adds two packages, `libphonenumber-js` and `@rapideditor/country-coder`, so almaz installs them before building:

```sh
cd /srv/data/wayline
git pull
npm ci
npm run build
```

No new services, settings or Caddy routes. The "Describe your change" box in every form now starts empty and must be filled in before saving; nothing on almaz changes for that.

**Check:** open a place, choose Suggest an edit, type `(604) 873 7000` in Phone and click elsewhere. The box should change to `+1-604-873-7000`. Typing `311` should show a message under the box instead. Use `?osm=test` to try a save without touching the real map.

## Clearer map contrast

The map now reads as clearly as Google Maps: local streets are a light slate with a darker edge, main roads are white with a grey edge and a step wider, street and place names are dark slate (all pass WCAG AA), and parks and water are a little stronger. Buildings now appear at zoom 16, where Google Maps first draws them, instead of fading in from 14.5. This is the same on the 3D map, the 2D map and Android. Nothing new to install:

```sh
cd /srv/data/wayline
git pull
npm run build
```

**Check:** open the site over a residential area and zoom in until street names appear. Streets should show as clear grey-blue lines with dark names, and no building shapes yet. Zoom in about two steps more: buildings should appear.

## Search that opens places by name, and search tags

A search that is exactly a place's name, or another name it goes by, now opens that place straight away, as Google Maps does. Searches for a kind of place, such as `ATM`, still list places, are kept in Recents and turn into a tag at the top of the map while Saved or Recents is open.

The other names come from the place catalog, which now also reads `official_name`, `old_name`, `nat_name`, `reg_name`, `int_name` and the local-language `name` beside the short, alternative and local names it read before. Rebuild the catalog so they're searchable, then build:

```sh
cd /srv/data/wayline
git pull
npm run data:prepare -- --pois
npm run build
```

Without the catalog rebuild everything still works; places are only found by the names the old catalog has.

**Check:** search the full name of a well-known place, such as an airport or a university. Its page should open with no list. Search `ATM`: a list shows. Open Recents: the list makes way for a tag reading ATM at the top of the map, and pressing it brings the list back.

## Bridges as places

Named bridges (OpenStreetMap `man_made=bridge` or `building=bridge`) now read "Bridge" and get a grey bridge pin, instead of counting as plain buildings with no pin. Place pages outside the catalog pick this up from live OpenStreetMap tags with no data step. Inside the region, rebuild the catalog, then build:

```sh
cd /srv/data/wayline
git pull
npm run data:prepare -- --pois
npm run build
```

`--pois` also rebuilds the regional traffic light and parking cells from the regional extract, so run `--details-extract` again afterwards if the server uses a wider extract for those (see [Adding traffic lights and parking](#adding-traffic-lights-and-parking)).

**Check:** search a well-known bridge in the region. Its page should say Bridge, and the map should show a grey pin with a bridge icon beside its name.

## More Google-style pins

Casinos, event centres, arenas and historic places now have violet pins; golf courses, zoos, campgrounds, nature preserves and trailheads have green ones, each with its own sign. Tile pins outside the region pick this up with a build. The catalog now also reads `historic=*` and `highway=trailhead`, so rebuild it to give those places pins inside the region:

```sh
cd /srv/data/wayline
git pull
npm run data:prepare -- --pois
npm run build
```

As with bridges, run `--details-extract` again afterwards if the server uses a wider extract for traffic lights and parking.

**Check:** find a casino, a golf course and a campground on the map: a violet die, a green flag and a green tent.

## Running Cyrus for Linear

[Cyrus](https://github.com/cyrusagents/cyrus) (community edition, free and self-hosted) runs Claude Code on almaz whenever a WAY issue in Linear is assigned to it or mentions it. It uses Ash's Claude plan. Linear reaches it at `https://phobos-station.uk/cyrus`, through the same Caddy and Cloudflare tunnel as the site, so no DNS change is needed. Nothing here touches Wayline's own service.

The NixOS module is [docs/nixos/cyrus.nix](nixos/cyrus.nix). It adds a `cyrus` system user (home `/var/lib/cyrus`, readable only by that user), a `cyrus` systemd service that installs a pinned `cyrus-ai` release from npm into that home and runs it on port 3456 on localhost, and a `cyrus-cli` command for the setup steps. Cyrus keeps its settings in `/var/lib/cyrus/.cyrus/` (`.env` for secrets, `config.json` for workspaces and repositories, `repos/` for clones).

### 1. Add the module and the Caddy route (on warp)

1. Copy `docs/nixos/cyrus.nix` into the almaz host folder of the NixOS config on warp and add it to that host's `imports`.
2. In `hosts/almaz/phobos-station/site_config.nix`, next to the `/wayline/*` block, add:

   ```caddy
   handle_path /cyrus/* {
     reverse_proxy localhost:3456
   }
   ```

   `handle_path` strips `/cyrus`, so Cyrus sees `/callback` and `/linear-webhook` as it expects.
3. Deploy to almaz as usual. The first start downloads Cyrus from npm, writes an empty `config.json` and waits; it can't talk to Linear until step 3 below.

### 2. Make the three keys (Ash)

1. **Linear app.** In Linear, as a workspace admin: **Settings → API → OAuth Applications → Create new OAuth Application**.
   - Name: `Cyrus` (the name can't contain "Linear").
   - Callback URLs: `https://phobos-station.uk/cyrus/callback`
   - Turn on **Client credentials**.
   - Turn on **Webhooks**. Webhook URL: `https://phobos-station.uk/cyrus/linear-webhook`. App events: **Agent session events**, **Inbox notifications**, **Permission changes** and **Issues**.
   - Keep the app private. Save, then copy the client ID, client secret (it may only be shown once) and webhook signing secret.
2. **Claude token.** On warp, where Claude Code is already signed in to Ash's account, run `claude setup-token` and copy the token it prints. (An Anthropic API key in `ANTHROPIC_API_KEY` works instead, billed to the API account.)
3. **GitHub token.** On GitHub: **Settings → Developer settings → Fine-grained personal access tokens → Generate new token**. Repository access: only `Bishop-V/Wayline`. Permissions: **Contents: Read and write** and **Pull requests: Read and write**. Cyrus's pushes and pull requests then show as Ash's account; commits are authored as "Cyrus (Wayline)".

### 3. Put the keys on almaz (Ash, on almaz)

```sh
sudo -u cyrus mkdir -p -m 700 /var/lib/cyrus/.cyrus
sudo -u cyrus nano /var/lib/cyrus/.cyrus/.env
```

Fill in:

```sh
LINEAR_DIRECT_WEBHOOKS=true
CYRUS_BASE_URL=https://phobos-station.uk/cyrus
CYRUS_SERVER_PORT=3456
LINEAR_CLIENT_ID=
LINEAR_CLIENT_SECRET=
LINEAR_WEBHOOK_SECRET=
CLAUDE_CODE_OAUTH_TOKEN=
GH_TOKEN=
```

Then `sudo chmod 600 /var/lib/cyrus/.cyrus/.env`.

### 4. Connect Cyrus to Linear and the repository (on almaz)

Sign-in uses the same port as the service, so stop it first:

```sh
sudo systemctl stop cyrus
cyrus-cli self-auth-linear
```

It prints a `https://linear.app/oauth/authorize?...` link. Open it in a browser signed in to Linear, pick the wayline-map workspace and press **Authorize**. Linear comes back through `https://phobos-station.uk/cyrus/callback`, and the command saves the workspace tokens and exits. Then:

```sh
cyrus-cli self-add-repo https://github.com/Bishop-V/Wayline.git
sudo systemctl start cyrus
```

With one repository and no routing labels, Cyrus treats Wayline as the workspace's catch-all repository, so every issue it is given goes there.

### 5. Check it

```sh
systemctl status cyrus
journalctl -u cyrus -n 50
cyrus-cli check-tokens
```

The log should say `Server running on port 3456` and list one repository. Then, in Linear, make a small test issue in WAY and assign it to Cyrus (or mention `@Cyrus` in a comment). Cyrus should start an agent session on the issue within seconds and reply there.

**If Linear's events don't arrive:** check that `https://phobos-station.uk/cyrus/linear-webhook` reaches almaz (anything but a 404 or 502 from Caddy means the route works) and that Cloudflare's bot protection isn't blocking Linear's requests.

**If Claude Code doesn't start:** check `programs.nix-ld.enable` took effect (`ls /lib64/ld-linux-x86-64.so.2` should exist) and that `CLAUDE_CODE_OAUTH_TOKEN` is set. Running `claude setup-token` again makes a fresh token.

**Updating Cyrus:** change `cyrusVersion` in the module and deploy; the service installs the new release on its next start.

## Not covered here

- **A place index and offline pack beyond one region.** Place pages and the editor work everywhere, but the full place index and the offline pack are still cut to the region's `mapBounds`. Widening them to a province or a continent isn't tested at that size.
- **Your own Transitous data.** Running MOTIS with Transitous's processed feeds for North America is described in the [README](../README.md#hosting-transitous-data-yourself). It needs far more memory and disk than the Calgary graph and would compete with Valhalla for the same storage.

## What hasn't been verified

These steps were written from the repository, not run on the server:

- How the public site reaches `127.0.0.1:8088`, and how MOTIS is started there.
- Valhalla's disk, memory and time for North America (estimates), and the Docker image size.
- Whether the server's OpenStreetMap extract (from BBBike by default) carries timestamps for "last edited".
- Cyrus on almaz. The module was evaluated with nixpkgs and the steps were checked against Cyrus 0.2.86's code, but none of it has run on NixOS yet. The two parts most likely to need a fix are Claude Code's prebuilt binary under nix-ld and the `/cyrus` path prefix behind Caddy.
- Live calls to Transitous, Valhalla, OpenStreetMap and Wikimedia from the new code. None of these services was reachable from the machine the code was written on.
