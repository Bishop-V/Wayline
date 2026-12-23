# Moving a server to the new Wayline setup

A new server needs none of this: [Running a Wayline server](../server/RUNNING.md#the-short-path) sets one up with the `wayline` program alone.

This runbook takes a server that runs the Calgary pilot as it was at commit `d8a381b` to the current setup:

| Change | What it adds on the server | Guide |
| --- | --- | --- |
| Coverage areas ([#2](https://github.com/Bishop-V/Wayline/pull/2)) | Nothing new to run. `config/region.json` now has `mapBounds` and a `coverage` list. | [architecture](architecture.md) |
| Turn-by-turn navigation ([#1](https://github.com/Bishop-V/Wayline/pull/1)) | A Valhalla service on `127.0.0.1:8002`, run with Docker. | [navigation](navigation.md) |
| Transitous transit ([#5](https://github.com/Bishop-V/Wayline/pull/5), [#7](https://github.com/Bishop-V/Wayline/pull/7)) | Nothing for now. Transitous is off by default. Trip plans now go through the Wayline server; see [Transit in the Rust server](#transit-in-the-rust-server). | [transit](transit.md) |
| Place contributions ([#3](https://github.com/Bishop-V/Wayline/pull/3) and later) | A rebuilt place catalog. The OpenStreetMap app is already registered. | [contributions](contributions.md) |
| Commons photos ([#4](https://github.com/Bishop-V/Wayline/pull/4)) | A Wikimedia OAuth app and a Caddy route for its sign-in. | [place photos](commons-photos.md) |
| Traffic lights and parking | `wayline data sync` builds map-detail cells from the OpenStreetMap extract. The regional `map-details.geojson` remains for Android and offline packs. See [Adding traffic lights and parking](#adding-traffic-lights-and-parking). | [architecture](architecture.md) |
| Accounts | An accounts service on `127.0.0.1:8099` (`npm run accounts`, Node.js 22.13+) and a Caddy route. See [Adding accounts](#adding-accounts). | [accounts](accounts.md) |
| Main roads when zoomed out | `wayline data sync` builds `main-roads.pmtiles` from the OpenStreetMap extract. See [Main roads when zoomed out](#main-roads-when-zoomed-out). | [data](data.md) |
| Lane lines and crosswalks | `wayline data sync` builds street-marking cells; the regional `street-markings.geojson` remains for Android and offline packs. See [Adding lane lines and crosswalks](#adding-lane-lines-and-crosswalks). | [data](data.md) |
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

**North America basemap.** If the server shows the North America map, configure its `[data.basemap]` settings and run `wayline data sync`; sync builds the archive in the data release. Build the site with `WAYLINE_DATA=server WAYLINE_BASEMAP=north-america npm run build` so the server serves the basemap. A plain `npm run build` empties `dist` and serves the configured regional archive; the online map has no offline pack.

## 6. Update Caddy

If your public web server sends the site to `npm start` (vite preview on `127.0.0.1:4173`) rather than to this Caddyfile, skip the Caddy changes: the preview server already forwards Valhalla, the Wikimedia token and MOTIS. Restart the service that runs `npm start` instead, then run the checks below against `http://127.0.0.1:4173`.

The new [Caddyfile](../config/Caddyfile) adds:

- `/api/valhalla/route` and `/api/valhalla/status` to Valhalla on `127.0.0.1:8002`;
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
- **Live vehicles:** `npm run transit:vehicles` is unchanged. Later versions read live feeds in the Rust server; see [Live vehicles and alerts in the Rust server](#live-vehicles-and-alerts-in-the-rust-server).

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

## Transit in the Rust server

Transit trips and departure boards come from the Wayline server's `transit` module, not straight from MOTIS, and the Node Transitous gateway (`npm run transit:gateway`) is gone. A server that doesn't switch the module on loses both in the web app.

1. Keep MOTIS running as it is, and add this to `wayline.toml` (on NixOS, add `"transit"` to `services.wayline.roles`, and put other settings in `services.wayline.settings.modules.transit`):

   ```toml
   [modules.transit]
   enabled = true
   mode = "local"                 # local, hybrid, or transitous
   motis_url = "http://127.0.0.1:8097"
   ```

   `hybrid` asks MOTIS first and Transitous only when MOTIS finds no trips. For it, also set `contact` to your website or a `mailto:` address, which goes into the `User-Agent` that Transitous asks for. Leave `transitous_daily_limit` at 700, under the 720 plans a day that Transitous asks to be told about, unless you've agreed a higher figure with its maintainers. The gateway's `WAYLINE_TRANSIT`, `WAYLINE_CONTACT`, `TRANSITOUS_DAILY_LIMIT` and `TRANSITOUS_CLIENT_LIMIT` are now `mode`, `contact`, `transitous_daily_limit` and `transitous_client_limit`.
2. Restart `wayline`. `wayline doctor` and `/readyz` say when MOTIS can't be reached.
3. If the gateway ran, stop its service and remove its Caddy block. Keep the MOTIS routes (`/api/v1/*` and `/api/v6/*`): address search, the phone apps' street routes, street routes on a server without Valhalla, and phone apps from before this change still use them.

**Check** (use two places in your area):

```sh
curl -s http://127.0.0.1:8100/api/wayline/v1/trips -H 'content-type: application/json' \
  -d '{"from": [-114.0719, 51.0447], "to": [-114.1300, 51.0782]}' | head -c 300
```

It should answer with `"answered_by":"local"` and a list of trips. Other settings are in [transit](transit.md#trip-planning).

## Live vehicles and alerts in the Rust server

Live vehicles and service alerts come from the Wayline server's `live` module, and the Node poller (`npm run transit:vehicles`) is gone, with the files it wrote and the `/api/vehicles` and `/api/transit-alerts` routes. The feeds' addresses moved from `transit` in `config/region.json` to the server's settings.

1. Add the agency's feeds to `wayline.toml`. For Calgary, the region this repository comes with:

   ```toml
   [modules.live]
   enabled = true

   [modules.live.feeds.calgary]
   name = "City of Calgary"
   website = "https://data.calgary.ca/d/am7c-qe3u"
   vehicles = "https://data.calgary.ca/download/am7c-qe3u/application%2Foctet-stream"
   alerts = "https://data.calgary.ca/download/jhgn-ynqj/application%2Foctet-stream"
   versioned_route_ids = true
   ```

   On NixOS, add `"live"` to `services.wayline.roles` and put the feeds in `services.wayline.settings.modules.live.feeds.calgary`. The section's name has to be the timetable's name in MOTIS. Every setting is in [transit](transit.md#live-vehicles-and-service-alerts).
2. Restart `wayline`.
3. Stop the poller's service and remove the `/api/vehicles` and `/api/transit-alerts` blocks from Caddy. `.data/realtime` can be deleted. Caddy passes WebSockets on without any setting; another proxy in front may need them allowed for `/api/wayline/v1/live`.

**Check** (use a box around your area: west, south, east, north):

```sh
curl -s 'http://127.0.0.1:8100/api/wayline/v1/live/vehicles?bbox=-114.4,50.8,-113.8,51.3' | head -c 600
curl -s http://127.0.0.1:8100/api/wayline/v1/transit/alerts | head -c 300
```

The feed should say `"stale":false` with vehicles after it while service is running. If it stays stale, `journalctl -u wayline | grep wayline::live` says why.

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

   It should answer `200` with `X-Wayline-Accounts: 1` and `{"account":null}`. On the site, **Sign in** should appear at the top right, and **Sign in with OpenStreetMap** there should come back signed in.

### Accounts in the Rust server

The Rust server has its own accounts module, which reads the same `.data/accounts.db` and serves both `/api/account/*` (for the current web app) and `/api/wayline/v1/account` (the versioned API). It stays off until `[modules.accounts]` is added to `wayline.toml` (or `"accounts"` is added to `services.wayline.roles` on NixOS). Leave it off while the Node accounts service still answers `/api/account/*`: both can open the file at once (each waits for the other's writes), but only one should serve the site.

To move a live server off the Node accounts service:

1. **Stop and disable** the Node accounts service (`npm run accounts`).
2. **Enable the module** in the server config, pointing `database` at the same SQLite file, setting `osm_client_id` to the same registered app used by the web build, and setting `cookie_path` to the site's public path (for example, `/wayline/` when served behind a proxy under that path). Leaving `osm_client_id` empty keeps browser-only sign-in for editing, without creating or linking a Wayline account.

   On NixOS:

   ```nix
   services.wayline = {
     roles = [ "context" "routing" "accounts" ];
     settings.modules.accounts = {
       database = "/srv/data/wayline/.data/accounts.db";
       osm_client_id = "<client id>";
       cookie_path = "/wayline/";
     };
   };
   ```

   Or in `wayline.toml`:

   ```toml
   [modules.accounts]
   database = "/srv/data/wayline/.data/accounts.db"
   osm_client_id = "<client id>"
   cookie_path = "/wayline/"
   ```

3. **Restart** `wayline` (or run `nixos-rebuild switch` on NixOS).
4. **Point Caddy's `/api/account/*` route** at `127.0.0.1:8100` instead of `127.0.0.1:8099`, then reload Caddy. (`/api/wayline/` already routes to `127.0.0.1:8100`.)
5. **Check both paths:**

   ```sh
   curl -s -D - http://127.0.0.1:8100/api/account/me
   curl -s -D - http://127.0.0.1:8100/api/wayline/v1/account
   ```

   `/api/account/me` should answer `200` with `X-Wayline-Accounts: 1` and `{"account":null}`. `/api/wayline/v1/account` should answer `200` with `Cache-Control: no-store` and `{"account":null}`.


## Adding traffic lights and parking

The map draws traffic lights and public restrooms (`amenity=toilets`, leaving out private ones) from zoom 17, and parking lots, with faint diagonal stripes, and their aisles from zoom 16. The Protomaps basemap carries none of these, so they come from the OpenStreetMap extract the place catalog already uses, through Osmium. Until the file is built the map simply leaves them out.

1. Configure the extract and run `wayline data sync`. It builds the map-detail cells for the full extract, without Osmium, and serves them from the current data release.
2. To build the regional GeoJSON for Android and offline packs, make Osmium available (`nix shell nixpkgs#osmium-tool` on NixOS, or set `OSMIUM_BIN`) and run `npm run data:prepare -- --details`. To cover more than the region, pass a wider extract with `--details-extract`, a file or a URL:

   ```sh
   npm run data:prepare -- --details --details-extract=https://download.geofabrik.de/north-america-latest.osm.pbf
   ```

   It writes only the regional `public/maps/map-details.geojson` and prints how many signalled junctions, restrooms, parking lots and parking aisles it found. `--pois` refreshes this regional file from the regional extract.

**Check:**

```sh
node -e 'const d=JSON.parse(require("fs").readFileSync("public/maps/map-details.geojson","utf8"));const n=k=>d.features.filter(f=>f.properties.detail===k).length;console.log(n("traffic_signals"),"junctions,",n("toilets"),"restrooms,",n("parking"),"lots,",n("parking_aisle"),"aisles")'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8088/maps/map-details.geojson   # 200
```

On a server that serves the site with `npm start`, use `http://127.0.0.1:4173` in place of `http://127.0.0.1:8088` here and in the other checks.

Then zoom to a signalled junction in the region and in another city the extract covers, such as Vancouver: a small traffic light should appear at zoom 17, nearby parking lots should be hatched with grey aisles from zoom 16, and a park or station with a public restroom should show its round sign at zoom 17.

With `--details-extract`, the details cover the whole extract. Without it, they cover the region's extract only. The cells stay out of the offline pack.

## Main roads when zoomed out

Below map zoom 6 the Protomaps basemap carries only motorways, so the trunk and primary highways between towns disappear when the map is zoomed out. `wayline data sync` builds `main-roads.pmtiles` from the configured OpenStreetMap extract and serves it in the current data release. Without the archive, the map works as before, with those gaps.

1. Configure the widest extract the server has. With the North America basemap, use the North America extract.
2. Run sync:

   ```sh
   wayline data sync
   ```

   Sync writes `main-roads.pmtiles` into the release and `wayline serve` serves it with the site. A sync after the extract changes rebuilds it.

**Check:**

Check that `current/site/maps/main-roads.pmtiles` exists and that `wayline serve` returns it from `/maps/main-roads.pmtiles`.

Then zoom out to a province or state, around zoom 5, away from any motorway (the prairies between Calgary, Saskatoon and Regina, for example): the highways between towns should show as continuous lines, and should keep the same look when zooming in past 9.

## Adding lane lines and crosswalks

Up close, the map draws a thin line between the lanes of roads that OpenStreetMap tags with a lane count, an arrow in each turn lane before a junction, and crosswalks over the road. `wayline data sync` builds street-marking cells for the web map. The regional `street-markings.geojson` remains generated by the Node command for Android and offline packs.

1. Make Osmium available for this run, as for the traffic lights (`nix shell nixpkgs#osmium-tool` on NixOS, or `OSMIUM_BIN`). It needs `osmium getparents`, which Osmium has had since version 1.13.
2. To update the regional file for Android and offline packs, make Osmium available and run the details command from the widest extract; if the extract is already in `.data`, give its path instead of the URL:

   ```sh
   npm run data:prepare -- --details --details-extract=https://download.geofabrik.de/north-america-latest.osm.pbf
   ```

   The command writes the regional file only. Sync builds the web map's cells separately, without Osmium.

**Check:**

```sh
ls public/maps/street-markings | head -3   # cells.json and cell files such as -2285_1021.json
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8088/maps/street-markings/cells.json   # 200
```

Then zoom in to MapLibre zoom 18 or closer on a junction of two main roads whose lanes are mapped: thin lines should run between the lanes and stop before the junction, with an arrow in each turn lane.

## Making Wayline work in any city

Shared code no longer assumes Calgary. The editor, place pages, opening hours, street routing and search work wherever the basemap reaches, and everything that belongs to one city now lives in `config/region.json`.

**What changed for a running server**

- **Suggest an edit and the guided editor** now open for any place on the map, not only places in the regional catalog. Place pages outside the catalog read their address, hours, phone and website live from OpenStreetMap.
- **Opening hours and trip times** use each place's own local time zone, so Open and Closed work in every city. The lookup is a new npm dependency, so run `npm ci` before building.
- **Street directions** work wherever Valhalla has tiles. Only transit is held to the region's coverage.
- **Search** outside the region also offers named places drawn on the visible map.
- **Transit names, links and feeds** (operator, light rail lines, fares, alerts, live vehicles, line shapes) come from the new `transit` object in `config/region.json`, and featured places from `featured`. `config/motis.yml` takes `{region}` and `{feed}` placeholders, filled from the region when `.data/config.yml` is first written. An existing `.data/config.yml` is left alone.
- `wayline data sync` builds the configured basemap in the data release.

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
   wayline data sync
   ```

3. Optional: a world basemap, so the map itself goes beyond North America. The planet archive is about 120 GB (not measured here).

   ```sh
   wayline data sync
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
| Air Quality | Open-Meteo, European AQI in Europe and US AQI elsewhere | Free for non-commercial use. |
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

"Edit the map" (in the menu and on right-click) opens a full map editor for roads, paths, buildings, parks and points, in any city. It reads OpenStreetMap from the browser with the sign-in that's already set up (step 4), so almaz has nothing new to run. Saving is currently restricted to OpenStreetMap's test server with `?osm=test`; the live map won't accept saves from the full editor. Pull main and rebuild:

```sh
cd /srv/data/wayline
git pull
npm run build
```

No new packages, services or Caddy routes. It is on with `fullEditor: true` in `config/contributions.json`; set it to `false` and rebuild to hide it.

**Check:** open the site, zoom in on any street, open the menu and choose Edit the map. Roads and buildings should be drawn over the map after a moment, and clicking a road should open it in the side panel. To try saving, open the site with `?osm=test` first (see [contributions](contributions.md#trying-edits-on-the-test-server)).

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

## Search beyond the region

Search now finds cities, stations, streets and other places outside the configured region. The site's own server passes those searches to a worldwide geocoder at `/api/geocode`, sending only the search words and the map position rounded to about 10 km, never the visitor's address. It is part of the preview server, so a pull and a build are enough:

```sh
cd /srv/data/wayline
git pull
npm run build
sudo systemctl restart wayline-web.service   # wayline.service before the Wayline server took that name
```

By default it asks the public [Photon](https://photon.komoot.io/) server, which allows light use only. The server keeps answers for six hours, waits a second between requests and turns searches away when more than four are waiting, so one site stays well inside that. Two settings in the service's environment change this:

- `WAYLINE_GEOCODER`: the address of another Photon-compatible geocoder, such as a self-hosted Photon (`http://127.0.0.1:2322/api/`), or `off` to search only inside the region.
- `WAYLINE_GEOCODER_INTERVAL_MS`: the wait between requests. It defaults to 1000 for the public server and 0 for any other.

A site served by Caddy alone, without the preview server, uses the `/api/geocode` block in [config/Caddyfile](../config/Caddyfile) instead; restart Caddy after pulling (its admin API is off, so `caddy reload` won't reach it). Caddy can't cache or space requests, so that block expects a self-hosted [Photon](https://github.com/komoot/photon) at `127.0.0.1:2322` and must not be pointed at the public server. Without one, searches beyond the region find nothing there, and everything else works as before.

**Check:** with the map on the region, search `Vancouver`, `Halifax` or `Denver` (or any city outside the region). The city shows in the suggestions with its province or state, and opening it moves the map there. Search a well-known station in that city: its page opens with an address and Directions. Search a street there by name with the city after it. A credit line for Photon shows under the suggestions.

### Search beyond the region from the Rust server

The Rust server's `search` module answers `/api/geocode` the same way, with the same spacing, cache, rounding and limits, so the preview server's geocoder can stop. It stays off until a `[modules.search]` section is added to `wayline.toml`. Its settings replace the two environment variables: `photon_url` (empty turns it off) and `photon_spacing_ms` (unset means 1000 for the public server and 0 for any other). The example settings file lists them all.

When moving over, add the section and restart `wayline`. Then send `/api/geocode` to the Rust server: in [config/Caddyfile](../config/Caddyfile), replace the `/api/geocode` block with the one below; where the preview server serves the site, add it to Caddy's site block ahead of the route to the preview server. Unlike the old block, this one may use Photon's public server, since the Rust server spaces and caches its calls.

```caddyfile
handle /api/geocode {
	reverse_proxy 127.0.0.1:8100
}
```

Use the address `wayline` listens on (`listen` in `wayline.toml`). **Check:** `curl -s 'http://127.0.0.1:8100/api/geocode?q=Vancouver' | head -c 200` shows Photon's answer, and the search check above still passes on the site.

## Good to know practical details

Place pages now show a **Good to know** section on Overview whenever OpenStreetMap tags at least two practical facts (parking, wheelchair access, toilets, reservations, payment methods, takeaway or delivery, outdoor seating, Wi-Fi, dogs allowed, smoking). Places outside the regional catalog read these tags live from OpenStreetMap after a pull and build. Inside the region, rebuild the place catalog so `poi-details` carries them, then build:

```sh
cd /srv/data/wayline
git pull
npm run data:prepare -- --pois
npm run build
```

Without rebuilding the catalog everything still works; only places inside the regional catalog wait for the next `--pois` run to show facts beyond `wheelchair`. As with bridges and pins, run `--details-extract` again afterwards if the server uses a wider extract for traffic lights and parking.

**Check:** open a café outside the region (or inside it after rebuilding) that tags outdoor seating, Wi-Fi, or reservations on OpenStreetMap. Its Overview shows **Good to know** with one icon line per tagged fact when at least two are present.

## Map letters in every language

`wayline data sync` fetches every glyph range of every font stack the map style uses, so names with letters outside the Latin ranges (for example Vietnamese or Hindi in Devanagari) draw in full. On a server that already has data, run sync again to update the fonts; it does not need Osmium or a place-catalog rebuild.

```sh
cd /srv/data/wayline
git pull
wayline data sync --config /etc/wayline/wayline.toml
sudo systemctl restart wayline-web.service   # wayline.service before the Wayline server took that name
```

Sync publishes the fonts with the rest of the map assets.

**Check:** `curl -sI "https://<your site>/wayline/maps/fonts/Noto%20Sans%20Regular/7680-7935.pbf"` answers 200, and the browser console shows no glyph 404s while you pan around a city whose names use accents beyond Western European ones.

## Weather, air quality and Wikimedia sign-in from the Wayline server

The app now asks the site's Wayline server (`wayline serve`, see [server/RUNNING.md](../server/RUNNING.md)) for the weather card, the air quality layer and the Wikimedia sign-in for Commons uploads, under `/api/wayline/v1/`. The server rounds positions to about 5 km before asking MET Norway or Open-Meteo, keeps answers for as long as the provider allows, and sends nothing about the visitor. Until the server runs on a site, the app falls back to the older routes (`/api/weather`, Open-Meteo straight from the browser, `/api/wikimedia/oauth2/access_token`), so a pull and a build change nothing on their own.

To switch a site over, turn the context module on in the server's settings and start it:

```toml
[modules.context]
enabled = true
# The same client id as wikimedia.clientId in config/contribute.json, for photo uploads.
wikimedia_client_id = "<client id>"
```

The server finishes Wikimedia sign-ins only for that client id. Leave it out if the site has no Wikimedia app; the app then keeps using the older sign-in route.

```sh
wayline check --config /etc/wayline/wayline.toml
sudo systemctl restart wayline   # or however the server is run
```

The preview server passes `/api/wayline/` and `/.well-known/wayline-server` to `http://127.0.0.1:8100` (change it with `WAYLINE_SERVER`). A site served by Caddy alone gets the same from the `@wayline` block in [config/Caddyfile](../config/Caddyfile); restart Caddy after pulling. Leave the older routes in place until the server has run for a while: the app only uses them when the server doesn't answer.

**Check:** `curl -s "https://<your site>/wayline/api/wayline/v1/weather?lat=49.28&lon=-123.12"` answers JSON with `temperature_c` and the MET Norway credit, and a second call within the hour comes back at once from the server's cache, with a smaller `max-age`. On the map, the weather card shows, the air quality layer draws, and signing in to Wikimedia from a place's photos still finishes.

## Street routes from the Wayline server

The Wayline server can plan driving, cycling and walking routes through the same Valhalla service the site already runs. The web app now asks it first for street routes, turn-by-turn guidance and travel time areas, and falls back to `/api/valhalla/*` when the routing module isn't on. Keep `/api/valhalla/*` in Caddy until Android also moves over.

To turn it on, add the routing module to the server's settings. Point `valhalla_url` at the Valhalla service if it isn't on the same machine at port 8002:

```toml
[modules.routing]
enabled = true
# valhalla_url = "http://127.0.0.1:8002"
```

```sh
wayline check --config /etc/wayline/wayline.toml
sudo systemctl restart wayline   # or however the server is run
```

The server refuses routes with a stop outside the area set in `[server.identity] coverage`, or in the module's own `coverage` when it has one. With neither, it routes anywhere Valhalla can.

**Check:** a walking route between two nearby streets in the site's area answers JSON with `routes` and a Valhalla credit:

```sh
curl -s -X POST "https://<your site>/wayline/api/wayline/v1/routes" \
  -H 'content-type: application/json' \
  -d '{"mode":"walk","stops":[[<lon>,<lat>],[<lon>,<lat>]]}'
```

## The Wayline server from releases

The Wayline server (`wayline serve`) now has numbered releases ([releases](backend/releases.md)). On a NixOS host it runs from the repository's flake, pinned to a release tag, so updating the server is changing the tag and rebuilding. These steps put it on Wayline's own NixOS host; the web app, Valhalla, MOTIS and the Node accounts service stay as they are.

1. **Free the name.** The NixOS module runs the server as `wayline.service`. If the web app (vite preview on `127.0.0.1:4173`) already runs under that name, rename its unit to `wayline-web` where it is defined, rebuild, and from then on restart `wayline-web` after building the site. Caddy reaches the web app by its address, so nothing else changes.
2. **Add the flake input**, pinned to the release, in the host's `flake.nix`, and add the module and overlay to the host's modules as [server/RUNNING.md](../server/RUNNING.md#on-nixos) shows:

   ```nix
   inputs.wayline.url = "github:Bishop-V/Wayline/v0.2.0";
   ```

3. **Turn the server on** in the host's configuration. Leave `caddy.virtualHost` unset: the site's own Caddy and the preview server already pass `/api/wayline/` and `/.well-known/wayline-server` to `127.0.0.1:8100`, the server's default address.

   ```nix
   services.wayline = {
     enable = true;
     settings.server.identity = {
       id = "<the site's domain>";
       name = "<a name for the server>";
       operator = "<who runs it>";
       contact = "<how to reach them>";
     };
     roles = [ "context" "routing" ];   # weather and sign-in, and street routes through Valhalla on 127.0.0.1:8002
     # The same client id as wikimedia.clientId in config/contribute.json. Leave it out if the
     # site has no Wikimedia app: the server's sign-in route is then off and the app uses its older one.
     settings.modules.context.wikimedia_client_id = "<client id>";
   };
   ```

   Leave out `[modules.accounts]` while the Node accounts service answers `/api/account/*` ([Accounts in the Rust server](#accounts-in-the-rust-server)).
4. **Build and switch:** `nix flake update wayline`, then `nixos-rebuild switch`. A wrong setting stops the build with the message `wayline check` gives. The program builds from source for the host's own kind of processor (ARM on an Ampere host, x86-64 otherwise) the first time, which takes a few minutes.

5. **Bring the site up to date**, so visitors reach the server. The preview server passes `/api/wayline/` and `/.well-known/wayline-server` on to the server only from the site's build of Dec 16, 2026 onward; an older build answers those addresses with an error page, and the app quietly keeps using its older routes. Pull and build the site as usual, then `sudo systemctl restart wayline-web`.

Use 0.2.0 or later. 0.1.0 finishes a Wikimedia sign-in for any app that asks, and its search index can't be opened under the NixOS service.

**Check:** `systemctl status wayline` is running, `wayline version` prints the release, and `curl -s http://127.0.0.1:8100/api/wayline/v1/meta` answers JSON with that `server_version`. The same address through the site, `https://<your site>/wayline/api/wayline/v1/meta`, answers the same JSON; an error page there means the site's build is older than step 5 asks for. The checks in [Weather, air quality and Wikimedia sign-in from the Wayline server](#weather-air-quality-and-wikimedia-sign-in-from-the-wayline-server) and [Street routes from the Wayline server](#street-routes-from-the-wayline-server) then pass on the public site.

**Updating** to a later release: read its section in [server/CHANGELOG.md](../server/CHANGELOG.md) and do any **Upgrade steps**, change the tag in `inputs.wayline.url`, then run `nix flake update wayline` and `nixos-rebuild switch`. `wayline version --check` says whether a newer release is out. `nixos-rebuild switch --rollback` goes back.

## Search and place pages from the Wayline server

The Wayline server can answer search, suggestions, what's here, and place and area pages from its own data: a search index and a place store that `wayline-build` writes from an OpenStreetMap extract. Place pages also say whether a place is open now in its own time zone, and list its photos from Wikimedia Commons and its reviews from Mangrove. Once the `places` module is on, the web app reads a place's reviews and its newest Commons photos from the server, instead of the browser asking Mangrove, Wikidata and Commons. Reviews are then current rather than as of the last `--reviews` run. For places the server's data doesn't have, the app falls back to the prepared reviews and to asking Wikimedia from the browser. The app still works out open now itself, but for hours too complex for it to read, such as ones with public holidays or dates, it asks the server and shows "Open · Closes …" in place of just the hours. Search for places beyond the region's own data now asks the server's `/search` first, which reads its own index and then its worldwide geocoder, and uses the older `/api/geocode` only when the server has no search. Typing suggestions now ask `/search/suggest` first, with browser-local suggestions as a fallback; submitted searches still don't use the server's regional search yet. These steps follow [The Wayline server from releases](#the-wayline-server-from-releases) and need 0.2.0 or later, which puts `wayline-build` in the `wayline` package, opens the search index from the service's read-only system and adds open now, photos and reviews.

1. **Build the data.** Any `.osm.pbf` extract works; the one the site's map data comes from is `.data/<region id>.osm.pbf` in the site's folder. On a host that also serves the site, run it at low priority. Each stage reruns only when its input changed, so running it again after a failure, or with a newer extract, picks up where it stopped.

   ```sh
   sudo mkdir -p /var/lib/wayline-data
   sudo nice -n 19 ionice -c 3 wayline-build \
     --extract /srv/data/wayline/.data/<region id>.osm.pbf \
     --work /var/lib/wayline-data
   ```

   It writes `search/` (the index) and `places.sqlite` (the place store) there, with the files it builds them from. The server's service runs as its own user with a read-only system, so the folder must be readable by every user (the default) and outside `/home`.
2. **Turn the modules on** in the host's configuration, beside the roles already there:

   ```nix
   services.wayline = {
     roles = [ "context" "routing" "search" "places" ];
     settings.modules.search.index = "/var/lib/wayline-data/search";
     settings.modules.places.store = "/var/lib/wayline-data/places.sqlite";
   };
   ```

   Then `nixos-rebuild switch`. The server won't start with `places` on and no place store, so build the data first.
3. **After each new build**, run `sudo systemctl restart wayline`: the server reads the index and the store when it starts.

The site's Caddy and preview server already pass `/api/wayline/` to the server, so nothing else changes.

**Check:** with `<id>` a place from the first search result:

```sh
curl -s 'http://127.0.0.1:8100/api/wayline/v1/search?q=<a café in the region>' | head -c 300
curl -s 'http://127.0.0.1:8100/api/wayline/v1/places/<id>' | head -c 300
curl -s 'http://127.0.0.1:8100/api/wayline/v1/places/<id>/photos' | head -c 300
```

The search answers with results `"found_in": "index"`, the place page has its `areas` and, when it has opening hours, `open`, and the photos answer a list (empty for a place with no Wikidata item or Commons category). On the site, a place's **Reviews** tab shows the same reviews as `/api/wayline/v1/places/<id>/reviews`, and the browser's network panel shows its photos coming from `/api/wayline/v1/places/<id>/photos`, not from the browser asking Wikidata and Commons.

## Building the data with `wayline data sync`

From the release after 0.2.0, `wayline data sync` replaces running `wayline-build` by hand. It reads the extract and the data folder from the settings, rebuilds only what changed, and points `current` at a finished release folder, so the server never reads a half-built index. These steps follow [Search and place pages from the Wayline server](#search-and-place-pages-from-the-wayline-server).

1. **Add the data settings** in the host's configuration, and point the modules at `current`:

   ```nix
   services.wayline.settings = {
     data.folder = "/var/lib/wayline-data";
     data.extract = "/srv/data/wayline/.data/<region id>.osm.pbf";   # or data.extract_url = "https://...";
     modules.search.index = "/var/lib/wayline-data/current/search";
     modules.places.store = "/var/lib/wayline-data/current/places.sqlite";
   };
   ```

   Don't `nixos-rebuild switch` yet: the server won't start until `current` exists.
2. **Run the first sync.** The stages already built in `/var/lib/wayline-data` by `wayline-build` sit beside the new `work/` folder and aren't reused, so this one builds everything once. Once it finishes, the old `search/`, `places.sqlite`, `*.jsonl` and `stages.json` at the top of the folder can be removed.

   ```sh
   sudo nice -n 19 ionice -c 3 wayline data sync --config /etc/wayline/wayline.toml
   ```

   Run it with the new settings file: build the system first with `nixos-rebuild build` and pass `--config ./result/etc/wayline/wayline.toml`, or switch and accept that the server restarts on the old paths until the sync finishes.
3. **Switch and restart:** `nixos-rebuild switch`, then `sudo systemctl restart wayline`.
4. **After each later sync** that says `current now points at` a new release, the sync reloads the server itself (`systemctl reload wayline`, which sends SIGHUP; the server opens the new search index and place store without dropping requests). A sync that says the data is unchanged needs no reload. To go back, point `current` at the older folder in `releases/` and run `sudo systemctl reload wayline`.

**Check:** `ls -l /var/lib/wayline-data/current` shows a link into `releases/`, and the searches in the section above still answer `"found_in": "index"`.

## Serving the site from the Wayline server (optional)

From the release after 0.2.0, `wayline serve` can serve the site itself, built by Nix rather than on the server, which replaces `wayline-web.service` (`vite preview`) and the build steps in [5. Build the site](#5-build-the-site). The package has no map files: `wayline data sync` makes every map file the site reads (the basemap, main roads, street markings, map details, indoor floors, transit lines, area outlines, reviews, fonts and icons), the server answers for places, and the app reads photos through the server and overviews from Wikipedia as it needs them. These steps follow [Building the data with `wayline data sync`](#building-the-data-with-wayline-data-sync).

Before you start:

- **Room for the data.** A continent's basemap is about 36 GB, and sync keeps the release being built beside the current one. Put the `[data] folder` on a disk with room for that, such as `/srv/wayline-data` on a data disk, not necessarily the root disk.
- **Search and places on.** The site leans on the server for search and place pages, so turn on both modules and point them at the data release: `roles = [ "search" "places" ];` on NixOS, or `enabled = true` under `[modules.search]` and `[modules.places]`, with `modules.search.index` at `<data folder>/current/search` and `modules.places.store` at `<data folder>/current/places.sqlite`.
- **A basemap source that exists.** Protomaps keeps only its recent daily builds, so a dated `source` such as `https://build.protomaps.com/20261201.pmtiles` stops working after a while. Pick a current date from [build.protomaps.com](https://build.protomaps.com/) and set `source` to it, or download the build once and set `source` to the local file's path. When a local archive already covers or fits the configured `boundaries`/`bbox` and `max_zoom` (or none are set), `wayline data sync` hard-links or copies it directly without running `pmtiles extract` into memory and without needing `pmtiles` on `PATH`. When you build the web app again, update `source` in `config/basemaps/<name>.json` to match.

1. **No map files to keep.** Nothing from today's build is needed beside the package. If an earlier version of these steps had you copy `dist/maps` into `/var/lib/wayline-old-web` and list it in `web.fallback`, take it out of `fallback` and delete the folder once the site works without it. Countries, provinces and states have no outline in `areas.geojson`, so theirs comes from the server, or else from OpenStreetMap's Nominatim.
2. **Name the site and the basemap** in the host's configuration. The basemap the package is built with (`basemap`, a file in `config/basemaps/`) and `data.basemap.archive` must name the same archive:

   ```nix
   services.wayline = {
     webApp = inputs.wayline.packages.${pkgs.system}.wayline-web.override { basemap = "north-america"; };
     settings.web = {
       base_path = "/wayline/";   # the path the site is served under, or "/"
     };
     settings.data.basemap = {
       source = "https://build.protomaps.com/20261201.pmtiles";   # `source` in config/basemaps/north-america.json
       archive = "north-america-20261201.pmtiles";               # its `archive`
       boundaries = [
         "https://download.geofabrik.de/north-america.geojson"
         "https://download.geofabrik.de/central-america.geojson"
       ];
       max_zoom = 15;
     };
     # Optional: when data.extract is a smaller city/metro extract, point main-roads at a
     # wider-area .osm.pbf extract or a pre-built .pmtiles archive (local path or https://).
     # settings.data.main_roads.source = "/srv/data/main-roads.pmtiles";
   };
   ```

   Once `[data.basemap] source` and (when `data.extract` is a smaller city/metro extract) `[data.main_roads] source` are configured, leave `data.stages` unset so no stages are skipped.

   When `pmtiles extract` needs to run, the sync command also needs `pmtiles` on its `PATH`. On NixOS, add it to the host's packages and apply that change before syncing:

   ```nix
   environment.systemPackages = [ pkgs.pmtiles ];
   ```
3. **Sync the data.** Use the settings file generated from this configuration, including its `[data]` and `[data.basemap]` settings. After switching, that is `/etc/wayline/wayline.toml`:

   ```sh
   sudo wayline data sync --config /etc/wayline/wayline.toml
   sudo systemctl reload wayline
   ```

   If you build the NixOS configuration but haven't switched to it yet, use `./result/etc/wayline/wayline.toml` instead; see [Building the data with `wayline data sync`](#building-the-data-with-wayline-data-sync). Keep Caddy pointed at the old site until sync succeeds and `wayline` is running.
4. **Point Caddy at the server.** In the site block, keep the `handle` blocks for routes the server doesn't answer yet, copied from [config/Caddyfile](../config/Caddyfile): Valhalla's `@valhalla` and the MOTIS routes in `@journeys` (`/api/v1/*`, `/api/v6/*`). Keep any other routes for services that remain separate too; for example, `/api/account/*` must still point to the Node accounts service until accounts are moved into the Wayline server. Send everything else to the server in place of `root * dist`, the file server and the old Node routes. The server answers the API under `base_path` itself, so pass the whole path through:

   ```caddy
   {
   	servers {
   		trusted_proxies static private_ranges
   		# Behind cloudflared, the visitor's address comes from Cloudflare's header.
   		client_ip_headers Cf-Connecting-IP X-Forwarded-For
   	}
   }

   example.org {
   	@valhalla path /wayline/api/valhalla/route /wayline/api/valhalla/status /wayline/api/valhalla/isochrone
   	handle @valhalla {
   		uri strip_prefix /wayline/api/valhalla
   		reverse_proxy 127.0.0.1:8002
   	}

   	@journeys path /wayline/api/v1/geocode /wayline/api/v1/reverse-geocode /wayline/api/v6/plan /wayline/api/v6/stoptimes
   	handle @journeys {
   		uri strip_prefix /wayline
   		reverse_proxy 127.0.0.1:8097
   	}

   	handle {
   		reverse_proxy 127.0.0.1:8100 {
   			header_up X-Forwarded-For {client_ip}
   		}
   	}
   }
   ```

   Drop the `/wayline` parts for a site at `/`. The server counts each visitor by the last address in `X-Forwarded-For`; without `client_ip_headers` and `header_up X-Forwarded-For {client_ip}`, a site behind cloudflared puts every visitor in one rate-limit bucket.
5. **Run MOTIS on its own.** If MOTIS ran under the old site's service (`npm run routing` or `vite preview`), give it a unit of its own first, so stopping the old site doesn't stop transit trip plans. It runs `motis server` in the folder that `npm run data:prepare -- --routing` built (`.data`, or `.data/metro` for the metro graph):

   ```ini
   # /etc/systemd/system/motis.service
   [Unit]
   Description=MOTIS transit routing
   After=network-online.target

   [Service]
   WorkingDirectory=/srv/data/wayline/.data
   ExecStart=/srv/data/wayline/.data/tools/motis server
   Restart=on-failure
   DynamicUser=yes
   ReadWritePaths=/srv/data/wayline/.data

   [Install]
   WantedBy=multi-user.target
   ```

   On NixOS, write the same as `systemd.services.motis`. Use the paths of your checkout and of the `motis` that `npm run tools:install` put there. Start it with `sudo systemctl enable --now motis` and check that `curl -s "http://127.0.0.1:8097/api/v1/geocode?text=station"` answers.
6. **Stop the old service** once the site works through the server: `sudo systemctl disable --now wayline-web`.

**Check:** the site loads, the map draws at every zoom (the browser's network panel shows `206` answers for `maps/basemap/north-america-20261201.pmtiles` and `maps/main-roads.pmtiles`), a search works, a place page opens with its details, and reloading a place's link opens the app. Going back is starting `wayline-web` again and restoring the Caddy block.

## Routing and transit from the data release (0.3.0)

From 0.3.0, the NixOS module runs Valhalla and MOTIS itself, serving the graph and timetables that `sudo wayline data sync` builds, so new map, routing and transit data need no change to the configuration. New versions of Wayline come through Nix, as every NixOS update does. These steps follow [Serving the site from the Wayline server](#serving-the-site-from-the-wayline-server-optional).

0.3.0 itself also offered `manageWithCli`, which handed new versions to `wayline update`. The next release removes it: on a host that turned it on, follow [Back to updates through Nix](#back-to-updates-through-nix-040), and leave it out of the steps below.

1. **Write down what the old services use.** These go into the settings, so routes and trips cover what they cover now:
   - Valhalla's graph: the tile extract (`.tar`, often `valhalla_tiles.tar`) or tile folder the old Valhalla reads, and the area it covers.
   - MOTIS: the `motis` program the old unit runs, and from its `config.yml` the OpenStreetMap extract and each timetable.
   - In the current settings: any `data.stages` list, and the map files that `web.fallback` serves (the main roads and the basemap) because their stages were left out.
2. **Make the graph readable to the new service.** It runs as a user of its own, so put the graph outside `/home`, `/root` and Docker's own folders, readable by every user (for example `/srv/data/valhalla/tiles.tar`, `chmod a+r`). Check that nixpkgs' Valhalla reads it before going further, on a spare port while the old Valhalla still runs:

   ```sh
   nix shell nixpkgs#valhalla -c sh -c 'valhalla_build_config --mjolnir-tile-extract /srv/data/valhalla/tiles.tar --httpd-service-listen tcp://127.0.0.1:8902 > /tmp/valhalla-check.json && valhalla_service /tmp/valhalla-check.json 1'
   ```

   Then ask it for a route between two places far apart in the graph's area: `curl -s 127.0.0.1:8902/route -d '{"locations":[{"lat":…,"lon":…},{"lat":…,"lon":…}],"costing":"auto"}'`. A route that comes back means the graph can be served as it is. If it can't, leave out `graph` below and set `data.routing.source` to the extract it was built from: the first sync then builds a new graph, which takes hours for a continent, and routing is down meanwhile.
3. **Pin the release** in the host's flake: `inputs.wayline.url = "github:Bishop-V/Wayline/v<version>";`, then `nix flake update wayline`.
4. **Switch routing and transit over** in one change:

   ```nix
   services.wayline = {
     routing.enable = true;                       # wayline-routing: valhalla_service on 127.0.0.1:8002
     settings.data.routing.graph = "/srv/data/valhalla/tiles.tar";   # from step 2
     transit.enable = true;                       # wayline-transit: motis server on 127.0.0.1:8097
     transit.motis = "/path/to/motis";            # the program the old MOTIS unit runs
     settings.data.transit.feeds = {
       city-bus = "https://...";                  # every timetable in the old MOTIS config.yml
     };
     # settings.data.transit.source = "/path/to/wider.osm.pbf";  # only if MOTIS's extract is wider than data.extract
     # The stages that were left out now build: no data.stages list, and their sources set.
     settings.data.stages = [ ];
     settings.data.main_roads.source = "/path/to/main-roads.pmtiles";    # the file web.fallback serves, or a wider .osm.pbf
     settings.data.basemap = {
       source = "/path/to/north-america-20261201.pmtiles";               # the basemap web.fallback serves
       archive = "north-america-20261201.pmtiles";                       # the same name, as the web app asks for it
     };
     # everything else already set here (identity, roles, data, web) stays
   };
   ```

   Remove the old Valhalla container and the old MOTIS unit in the same change: the new services use the same ports, so the proxy needs no change.
5. **Switch:** `sudo nixos-rebuild switch`.
6. **Build the data:** `sudo wayline data sync`. The stages already built are kept. Routing only writes Valhalla's settings for the graph, and transit runs `motis import` for the timetables. Sync then reloads the server and starts `wayline-routing` and `wayline-transit`. Street routes and transit trips are down from the switch until it finishes.
7. **Check:** `wayline doctor`, then a street route far from the extract's area, a transit trip and a search on the site. Once the release has the main roads and basemap, `web.fallback` can go from the settings file.

From then on:

- New versions: change the tag in `inputs.wayline.url`, `nix flake update wayline` and `sudo nixos-rebuild switch`. `sudo nixos-rebuild switch --rollback` goes back.
- `sudo wayline data sync` rebuilds whatever changed and reloads or restarts what serves it. A new graph built elsewhere is picked up when its file changes.
- Settings changes go in `services.wayline.settings`, followed by `sudo nixos-rebuild switch`, which restarts the server when its settings file changes.

## Back to updates through Nix (0.4.0)

0.4.0 removes `services.wayline.manageWithCli`: on NixOS, the program, the web app and `/etc/wayline/wayline.toml` always come from Nix, and `wayline update` there changes nothing and says to update the flake instead. These steps move a host that has 0.3.0 with `manageWithCli = true`: the server runs `/opt/wayline/current` (a link to the first release), and `/etc/wayline/wayline.toml` is an ordinary file. `wayline data sync`, the data folder and the routing and transit services are untouched.

1. **Pin 0.4.0** in the host's flake: `inputs.wayline.url = "github:Bishop-V/Wayline/v0.4.0";`, then `nix flake update wayline`.
2. **Remove the lines 0.3.0 needed:**
   - `manageWithCli = true;`: the rebuild stops with a message while it is there.
   - `settings.update.web` and anything else under `settings.update`, which only `wayline update` read.
   - A host-side fix that adds `AF_NETLINK` to `wayline-routing`'s `RestrictAddressFamilies`: the module now allows it for that service.
3. **Find hand edits to the settings file.** From now on the file is written from `services.wayline.settings` again, so anything changed only on the host has to move there first. Build without switching and compare:

   ```sh
   sudo nixos-rebuild build
   diff /etc/wayline/wayline.toml result/etc/wayline/wayline.toml
   ```

   The `[update]` section and `web.root` (now the web app in the Nix store) are expected to differ. Put any other difference into `services.wayline.settings` and build again until nothing else differs.
4. **Switch:** `sudo nixos-rebuild switch`. The ordinary settings file moves to `/etc/wayline/wayline.toml.before-nix`, Nix's link takes its place, and `wayline` restarts from the Nix store.
5. **Check:**

   ```sh
   readlink /etc/wayline/wayline.toml                     # /etc/static/wayline/wayline.toml
   systemctl show -p ExecStart wayline | grep /nix/store  # the server runs the Nix package
   wayline version                                        # 0.4.0
   sudo wayline doctor
   systemctl is-active wayline-routing wayline-transit
   ```

   Then a street route, a transit trip and a search on the site.
6. **Clean up** once it works: `sudo rm -rf /opt/wayline` (the releases `wayline update` used; nothing reads them now) and `sudo rm /etc/wayline/wayline.toml.before-nix`.

`sudo nixos-rebuild switch --rollback` goes back to 0.3.0 as it was: its switch writes the settings file again and points the server at `/opt/wayline/current`, so keep `/opt/wayline` until the new version has run for a while.

## Not covered here

- **A place index and offline pack beyond one region.** Place pages and the editor work everywhere, but the full place index and the offline pack are still cut to the region's `mapBounds`. Widening them to a province or a continent isn't tested at that size.
- **Your own Transitous data.** Running MOTIS with Transitous's processed feeds for North America is described in [transit](transit.md#hosting-transitous-data-yourself). It needs far more memory and disk than the Calgary graph and would compete with Valhalla for the same storage.

## What hasn't been verified

These steps were written from the repository, not run on the server:

- How the public site reaches `127.0.0.1:8088`, and how MOTIS is started there.
- Valhalla's disk, memory and time for North America (estimates), and the Docker image size.
- Whether the server's OpenStreetMap extract (from BBBike by default) carries timestamps for "last edited".
- Live calls to Transitous, Valhalla, OpenStreetMap and Wikimedia from the new code. None of these services was reachable from the machine the code was written on.
- How the web app's unit and the host's flake are laid out on Wayline's own host, for [The Wayline server from releases](#the-wayline-server-from-releases).
- The time and memory `wayline-build` takes for a large extract, such as a continent, for [Search and place pages from the Wayline server](#search-and-place-pages-from-the-wayline-server).
