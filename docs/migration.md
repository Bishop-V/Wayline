# Moving a server to a newer Wayline

A new server needs none of this: [Running a Wayline server](../server/RUNNING.md#the-short-path) sets one up with the `wayline` program alone.

This guide is for a server that already runs Wayline 0.2.0 or later. Each section says which release it belongs to; do the ones after the release you run, in order, and read the **Upgrade steps** in the [changelog](../server/CHANGELOG.md) too.

| Moving to | What changes on the server |
| --- | --- |
| 0.3.0 | [`wayline data sync`](#building-the-data-with-wayline-data-sync) builds the data in place of `wayline-build`. Optional: [accounts](#accounts-in-the-rust-server), [the site](#serving-the-site-from-the-wayline-server-optional), and [routing and transit](#routing-and-transit-from-the-data-release-030) from the Wayline server. |
| 0.4.0 | On NixOS, [updates come through Nix again](#back-to-updates-through-nix-040). |
| 0.5.0 | [Transit](#transit-in-the-rust-server) and [live vehicles and alerts](#live-vehicles-and-alerts-in-the-rust-server) come from the Wayline server only, so its `transit` and `live` modules have to be on. On NixOS, [moving to 0.5.0](#moving-to-050-on-nixos) does both in one switch. |
| `unstable` | A server that follows the [continuous release](backend/releases.md#branches) also does the dated **Upgrade steps** under **Unreleased** in the [changelog](https://github.com/Bishop-V/Wayline/blob/unstable/server/CHANGELOG.md). To move a NixOS host onto a branch, see [following a branch](#following-a-branch-on-nixos). |

Steps for a server older than 0.2.0, or one that still serves the site with Node, are in [older moves](migrations-old.md).

## Building the data with `wayline data sync`

From the release after 0.2.0, `wayline data sync` replaces running `wayline-build` by hand. It reads the extract and the data folder from the settings, rebuilds only what changed, and points `current` at a finished release folder, so the server never reads a half-built index. These steps follow [Search and place pages from the Wayline server](migrations-old.md#search-and-place-pages-from-the-wayline-server).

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

**Check:** `ls -l /var/lib/wayline-data/current` shows a link into `releases/`, and the searches under [Search and place pages](migrations-old.md#search-and-place-pages-from-the-wayline-server) still answer `"found_in": "index"`.

## Accounts in the Rust server

The Rust server's accounts module reads the same `.data/accounts.db` that the Node service used, and serves both `/api/account/*` (for the current web app) and `/api/wayline/v1/account` (the versioned API). It stays off until `[modules.accounts]` is added to `wayline.toml` (or `"accounts"` is added to `services.wayline.roles` on NixOS). To move a live server off the Node accounts service, which this version no longer includes:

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

## Serving the site from the Wayline server (optional)

From the release after 0.2.0, `wayline serve` can serve the site itself, built by Nix rather than on the server, which replaces `wayline-web.service` (`vite preview`) and the build steps in [5. Build the site](migrations-old.md#5-build-the-site). The package has no map files: `wayline data sync` makes every map file the site reads (the basemap, main roads, street markings, map details, indoor floors, transit lines, area outlines, reviews, fonts and icons), the server answers for places, and the app reads photos through the server and overviews from Wikipedia as it needs them. These steps follow [Building the data with `wayline data sync`](#building-the-data-with-wayline-data-sync).

Before you start:

- **Room for the data.** A continent's basemap is about 36 GB, and sync keeps the release being built beside the current one. Put the `[data] folder` on a disk with room for that, such as `/srv/wayline-data` on a data disk, not necessarily the root disk.
- **Search and places on.** The site leans on the server for search and place pages, so turn on both modules and point them at the data release: `roles = [ "search" "places" ];` on NixOS, or `enabled = true` under `[modules.search]` and `[modules.places]`, with `modules.search.index` at `<data folder>/current/search` and `modules.places.store` at `<data folder>/current/places.sqlite`.
- **Areas to keep on a device, if you want them.** The download of one regional map, built into the site, is gone. A server now offers as many areas as its settings name under `[data.packs]`, with the `packs` module on: [Areas to keep on a device](../server/RUNNING.md#areas-to-keep-on-a-device). People who had the old download get the map from the site again until they download an area.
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

   	@journeys path /wayline/api/v1/geocode /wayline/api/v1/reverse-geocode /wayline/api/v6/plan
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

- New versions: `nix flake update wayline` (after changing the tag in `inputs.wayline.url`, on a host that pins one) and `sudo nixos-rebuild switch`. `sudo nixos-rebuild switch --rollback` goes back.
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

## Moving to 0.5.0 on NixOS

These steps move a NixOS host on 0.4.0 that runs `wayline-routing` and `wayline-transit` (the setup in [Routing and transit from the data release](#routing-and-transit-from-the-data-release-030)) to 0.5.0 in one switch. They do the two sections above in Nix, and the data sync that the new data stages need.

1. **Point the host's flake at 0.5.0 or later:** `inputs.wayline.url = "github:Bishop-V/Wayline/stable";` (or `/unstable`, or `/v0.5.0` to pin it), then `nix flake update wayline`.
2. **Switch the transit and live modules on** in the host's configuration:

   ```nix
   services.wayline = {
     roles = [ /* the roles already here */ "transit" "live" ];
     settings.modules.transit = {
       mode = "local";                        # or "hybrid", with `contact` set; see docs/transit.md
       motis_url = "http://127.0.0.1:8097";   # wayline-transit
     };
     # One entry per agency. Its name is the timetable's name in settings.data.transit.feeds,
     # since MOTIS starts every stop, route and trip ID with it.
     settings.modules.live.feeds.calgary = {
       name = "City of Calgary";
       website = "https://data.calgary.ca/d/am7c-qe3u";
       vehicles = "https://data.calgary.ca/download/am7c-qe3u/application%2Foctet-stream";
       alerts = "https://data.calgary.ca/download/jhgn-ynqj/application%2Foctet-stream";
       versioned_route_ids = true;
     };
   };
   ```

   Use your own agency's feeds outside Calgary. In Caddy, keep the MOTIS routes (`/api/v1/*`, `/api/v6/*`), which address search and older phone apps still use. Remove any `/api/vehicles` or `/api/transit-alerts` blocks, along with a Transitous gateway or live-vehicle poller service if the host still has one. The new routes are all under `/api/wayline/`, which already goes to the server, and Caddy passes the live WebSocket on as it is.
3. **Build and compare** before switching: `sudo nixos-rebuild build`, then `diff /etc/wayline/wayline.toml result/etc/wayline/wayline.toml`. Only the new `[modules.transit]` and `[modules.live]` sections should differ.
4. **Copy the accounts database, then switch.** 0.5.0 moves the accounts database to schema version 6 when it starts, and 0.4.0 won't open it after that, so going back needs a copy from before. Skip the first two lines if accounts are off. The file is `modules.accounts.database` in `/etc/wayline/wayline.toml`, `/var/lib/wayline/.data/accounts.db` by default. Stop `wayline` first, so the copy has everything the server has written:

   ```sh
   sudo systemctl stop wayline
   sudo cp -p /var/lib/wayline/.data/accounts.db /var/lib/wayline/.data/accounts.db.0.4.0
   sudo nixos-rebuild switch
   ```

   `wayline` starts on 0.5.0. `wayline-routing` and `wayline-transit` keep serving the same data release.
5. **Build the new data:** `sudo wayline data sync`. 0.5.0 changes the `addresses` stage (house numbers between the ones OpenStreetMap has) and the `rail-lines` stage (the file is now `maps/rail-lines.geojson`, with the old name kept for a release). The search index also changes, so whole names come first. So sync rebuilds those stages and the place store that reads them, and keeps the others. Finding the missing house numbers hasn't yet run on a whole country's extract, so this sync may take longer than usual. `wayline data sync` logs each stage's time and memory, and the server keeps serving the current release until the new one is finished. If the settings have a `data.stages` list, it needs `"rail-lines"` for the transit lines layer.
6. **Check:**

   ```sh
   wayline version                                     # 0.5.0 or later
   sudo wayline doctor
   curl -s http://127.0.0.1:8100/api/wayline/v1/trips -H 'content-type: application/json' \
     -d '{"from": [-114.0719, 51.0447], "to": [-114.1300, 51.0782]}' | head -c 300
   curl -s 'http://127.0.0.1:8100/api/wayline/v1/live/vehicles?bbox=-114.4,50.8,-113.8,51.3' | head -c 600
   curl -s http://127.0.0.1:8100/api/wayline/v1/transit/alerts | head -c 300
   ls /var/lib/wayline-data/current/site/maps/rail-lines.geojson   # your data.folder in place of /var/lib/wayline-data
   ```

   Trips should come back with `"answered_by":"local"`. The live feed should say `"stale":false`, with vehicles, while buses are running. Live vehicles have so far been tested only on made-up feeds, so this is the first check of a real one: if it stays stale, `journalctl -u wayline | grep wayline::live` says why. On the site, check a transit trip, a station's departure board and the live buses layer.

`sudo nixos-rebuild switch --rollback` goes back to 0.4.0. With accounts on, 0.4.0 then won't start: its log says the accounts database was "made by a newer wayline". Put the copy back:

```sh
sudo systemctl stop wayline
sudo rm -f /var/lib/wayline/.data/accounts.db-wal /var/lib/wayline/.data/accounts.db-shm
sudo cp -p /var/lib/wayline/.data/accounts.db.0.4.0 /var/lib/wayline/.data/accounts.db
sudo systemctl reset-failed wayline
sudo systemctl start wayline
```

Anything people did with their accounts on 0.5.0 is lost that way, such as sign-ins, new devices and synced lists.

## Following a branch on NixOS

A host that pins a release tag can follow `stable` (the newest release) or `unstable` (the newest `main` commit that passed every check) instead, so updating needs no change to its flake ([the branches](backend/releases.md#branches)). `unstable` is at 0.5.0 or later, and so is `stable` once 0.5.0 is published, so from 0.4.0 do [moving to 0.5.0](#moving-to-050-on-nixos) in the same switch.

1. **Change the input** in the host's `flake.nix`: `inputs.wayline.url = "github:Bishop-V/Wayline/unstable";`, or `/stable`.
2. **Read the Upgrade steps** between the version the host runs and the branch, in the [changelog](../server/CHANGELOG.md).
3. **Update and switch:** `nix flake update wayline`, then `sudo nixos-rebuild switch`.

Each later update is steps 2 and 3, or [the machine that deploys it can do them by itself](../server/RUNNING.md#updating-a-server-by-itself-from-the-machine-that-deploys-it). To go back, run `sudo nixos-rebuild switch --rollback` and put the old `flake.lock` back. To pin a release again, name its tag in place of the branch.

## Removing the old Wikimedia sign-in route from Caddy

For a site with photo uploads behind Caddy. The `/api/wikimedia/oauth2/access_token` route passed any app's sign-in on to Wikimedia, and `config/Caddyfile` no longer has it. The Wayline server does this for your app only.

1. Set `wikimedia_client_id` under `[modules.context]` to your Wikimedia app's client ID, if it isn't set ([photo uploads](commons-photos.md)), and restart `wayline`.
2. Remove the `@wikimediaToken` block from your Caddy settings, including any copy in a public-facing Caddy, and reload or restart Caddy.
3. Open a place and choose **Add photo** to check the sign-in finishes.

## Removing two unused paths from Caddy

Nothing asks for `/api/geocode` or `/api/v6/stoptimes` through Caddy any more: the web app searches through `/api/wayline/v1/search`, and departure boards come from the Wayline server. The server no longer answers `/api/geocode`.

1. Reload Caddy if it reads `config/Caddyfile` from the checkout. In settings of your own, including any copy in a public-facing Caddy, remove `/api/geocode` and `/api/v6/stoptimes` from their path lists, and reload Caddy.
2. Search for a city outside your region and check it's listed.

## Correcting MOTIS time zones

For a server that builds its own transit data (`data.transit.enabled`). MOTIS carries its own copy of the time zone rules, so trips can be an hour out after a government changes its clocks. `wayline data sync` now corrects the timetables it gives MOTIS, which needs one sync after upgrading:

1. `sudo wayline data sync` (on NixOS, or start the sync service or timer you already use). The transit data is rebuilt even though the timetables haven't changed, and MOTIS is restarted as after any sync.
2. `sudo wayline doctor` says which zones MOTIS had wrong, and whether the timetables were corrected.

## Finding places by the couriers they handle

The search index and the offline areas now hold the couriers and posts each place handles, from OpenStreetMap's `post_office:*` tags.

1. `sudo wayline data sync` (on NixOS, or start the sync service or timer you already use). The search index is rebuilt, and offline areas too where `[data.packs]` names any.
2. Search for a courier that a shop near you takes parcels for, and check the shop is listed.

Until that sync, searches work as before.

## Road alerts

A new stage, `road-alerts`, gathers the railway crossings, speed bumps and school zones on roads, for alerts while driving. After upgrading:

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). The new stage runs by itself. If the settings have a `data.stages` list, it needs `"road-alerts"`.
2. **Check:** the sync's log has a line `wrote road alert cells` with how many of each it found. `/maps/road-alerts/cells.json` on your site lists the cells.

Until then guidance works as before, without these alerts.

## Entrances to parking garages

From December 28, 2026 on the `unstable` branch, the web map shows where a car goes into an underground or multi-storey car park: a small parking sign at the wall, and the driveway going on under the building, faint with a dashed line down each side. The `street-markings` stage reads the entrances from the extract, so run `wayline data sync` once after upgrading (on NixOS, `sudo wayline data sync`). Until then nothing changes.

## Parking spots and paved squares

From December 28, 2026 on the `unstable` branch, the web map draws each parking spot that is mapped by itself, and squares by what they are paved with. The `street-markings` stage reads them from the extract, so run `wayline data sync` once after upgrading. Until then lots have their new colour, without spots, and squares stay plain.

## Finding streets by name

Search finds a street by its name, above the shops named after it. A new stage, `streets`, gathers the named streets and paths, and the `search-index` stage adds them to the index. After upgrading:

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). Both stages run by themselves. If the settings have a `data.stages` list, it needs `"streets"`.
2. **Check:** the sync's log has a line `streets read` with how many it found. Search for a street near you and check it is listed first.

Until then a search for a street gives only places and addresses with its name in theirs.

## Streets with two names

A street with two names has both in one OpenStreetMap tag, as in `8 Avenue SW;Stephen Avenue`. The `addresses`, `places` and `search-index` stages now split them, so an address shows the first name and searches find it by either. After upgrading, run `wayline data sync` (on NixOS, `sudo wayline data sync`); the new versions of the stages run by themselves. Until then those addresses show the tag as written.

## Names with apostrophes

The search index now also holds each name that has an apostrophe written without it.

1. `sudo wayline data sync` (on NixOS, or start the sync service or timer you already use). The search index is rebuilt.
2. Search for a place near you that has an apostrophe in its name, typed without it, and check it is listed.

Until that sync, searches work as before.

## Marks inside buildings and toilet details

The `indoor` stage now adds a point for each thing marked inside a building, and the `map-details` stage adds details to public toilets. After upgrading:

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). The new versions of the two stages run by themselves. If the settings have a `data.stages` list, it needs `"indoor"` and `"map-details"`.
2. **Check:** `indoor.geojson` under `/maps/` has a `facilities` list.

## Micro-details on the map

A new stage, `micro-details`, gathers manhole covers, planters, fountains and public bike parking in small `0.05°` grid cells so the web map draws tag-driven graphics close to street level. After upgrading:

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). The new stage runs by itself. If the settings have a `data.stages` list, it needs `"micro-details"`.
2. **Check:** the sync's log has a line `wrote micro detail cells` with how many of each it found. `/maps/micro-details/cells.json` on your site lists the cells.

## Speed bumps on the map

The `micro-details` stage now gathers speed bumps (`traffic_calming=*`) with style and road-bearing properties so the web map draws matching pavement-aligned graphics (plus ground shapes for mapped tables and calming strips). The stage version bumped from `1` to `2`. After upgrading:

1. **Rebuild the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). The `micro-details` stage reruns automatically.
2. **Check:** the sync's log line `wrote micro detail cells` includes a `speed_bumps` count.

## Speed bumps as bands on the road

The `street-markings` stage now keeps the nodes that slow traffic (`traffic_calming`), and the street tiles draw each as a band from curb to curb in place of the earlier icon. The stage version bumped from `10` to `11`. After upgrading, run `wayline data sync` (on NixOS, `sudo wayline data sync`); the stage reruns automatically. Until then the web map shows no mark for bumps mapped as points.

## Railway tracks close in

The `street-markings` stage now writes each railway track with a bed of its own (what it stands on, its gauge and whether it is a siding) and the embankments mapped as lines. The stage version bumped to `12`. After upgrading, run `wayline data sync` (on NixOS, `sudo wayline data sync`); the stage reruns automatically. Until then tracks draw as before.

## Clipped-corner parking spot lines

The `street-markings` stage now detects the two opposite-facing long sides on parking spots with five or more corners, so spots with a clipped corner stop drawing painted lines across their open ends and clipped edges and orient their wheelchair sign along the stall. The stage version bumped from `8` to `9`. After upgrading, run `wayline data sync` (on NixOS, `sudo wayline data sync`); the `street-markings` stage reruns automatically.

## Explicit pedestrian kerbs in the street markings

The `street-markings` stage now writes explicitly mapped lowered and flush pedestrian kerbs (`barrier=kerb` or `highway=crossing` with `kerb=lowered` or `kerb=flush`), along with `tactile_paving=yes`. After upgrading, run `wayline data sync` (on NixOS, `sudo wayline data sync`); the new version of the stage runs by itself. Until then, no pedestrian curb ramps are drawn on crosswalks.

## What paths are made of

The `street-markings` stage now writes the sidewalks and footpaths whose `surface` tag gives them a look of their own. After upgrading, run `wayline data sync` (on NixOS, `sudo wayline data sync`); the new version of the stage runs by itself. Until then they draw as plain slabs and dotted bands.

## One-way arrows out of junctions

The `street-markings` stage now marks the junctions on one-way roads, so the web map keeps its arrows out of them. After upgrading, run `wayline data sync` (on NixOS, `sudo wayline data sync`); the new version of the stage runs by itself.

## Station exits in transit trips

The `map-details` stage now adds the station entrances OpenStreetMap numbers or names, so a transit trip that ends with a walk can say which exit to take. After upgrading:

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). The new version of the stage runs by itself. If the settings have a `data.stages` list, it needs `"map-details"`.
2. **Check:** plan a transit trip that ends at a station with numbered exits and open its details. Where the walking path doesn't go through one of them, nothing is added.

## Main roads by route number

The `main-roads` stage now keeps primary roads that have no route number apart, so a zoomed-out city shows its routes over paler streets.

1. `sudo wayline data sync` (on NixOS, or start the sync service or timer you already use). Only the `main-roads` stage runs again for it.
2. Zoom out over a city until its whole region is in view, and check that the numbered routes are blue and other big streets pale.

With `data.main_roads.source` set to a finished `.pmtiles` file, the sync only copies that file. Build it again from its `.osm.pbf` with this release to get the paler streets. Until then every primary road is blue, but thinner than before.

## Wider streets close in

The web app draws streets at close to their real width, and the `street-markings` stage places crosswalks, arrows and tagged sidewalks to match. After upgrading, run `wayline data sync` (on NixOS, `sudo wayline data sync`); the new version of the stage runs by itself.

## Crosswalks and sidewalks in the street markings

The `street-markings` stage now writes every crosswalk, with what is painted on it, and the sidewalks noted only on their road. After upgrading:

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). The new version of the stage runs by itself. If the settings have a `data.stages` list, it needs `"street-markings"`.
2. **Check:** reload the site and look at a junction with crossings close up.

The cells are larger than before: about twice the size for a city centre where crossings are mapped as footways.

## Crediting your timetables

For a server that plans transit trips and serves the web app. The app used to credit the City of Calgary's timetables whatever the server used. It now shows only what the server states, so a licence that asks for a credit needs it set.

1. Add it to the settings file, for Calgary Transit's for example:

   ```toml
   [server.identity]
   transit_credit = "Contains information licensed under the Open Government Licence – City of Calgary."
   ```

2. Restart `wayline`, then check **About** on the site.

## Parking bays beside streets

The `street-markings` stage now reads parking beside a street that is mapped as its own area (`amenity=parking` with `parking=street_side` or `lane`), and the street tiles draw it as part of the road. The `map-details` stage no longer draws it as a parking lot. After upgrading:

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). The `street-markings` stage version bumped to `14` and `map-details` to `4`, and both rerun automatically.
2. **Check:** reload the site and zoom in to zoom 17+ on a street with mapped street-side parking.

## Paint on bike lanes and paths

The `street-markings` stage now reads what is painted on bike paths and on-street lanes: the line that splits a path into walking and cycling sides (`segregated=yes`), a lane or path painted green, red or blue (`surface:colour`, `cycleway:right:surface:colour`), and a buffer or barrier beside an on-street lane (`cycleway:right:buffer`, `cycleway:right:separation`). After upgrading:

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). The `street-markings` stage version bumped to `13` and reruns automatically.
2. **Check:** reload the site and zoom in to zoom 17+ on a path mapped with `segregated=yes`.

## On-street bike lanes in the street markings

The `street-markings` stage now reads on-street bike lane tags (`cycleway=*`, `cycleway:left=*`, `cycleway:right=*`, `cycleway:both=*`) on roads, so the web map draws dedicated green-tinted bike lane bands flush inside the road edge from zoom 17 (and highlights them in the Biking layer). After upgrading:

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). The `street-markings` stage version bumped to `10` and reruns automatically.
2. **Check:** reload the site and zoom in to zoom 17+ along a street mapped with `cycleway=lane` or `cycleway:right=lane`.

## Bike paths drawn by their tags

The `street-markings` stage now also reads what a `highway=cycleway` is made of, whether people on foot share it and whether lane lines are painted on it (`surface`, `foot`, `lane_markings`), so that a path that is no lane of a street is drawn as its tags say. After upgrading:

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). The `street-markings` stage version bumped to `15` and reruns automatically.
2. **Check:** reload the site and zoom in to zoom 17+ on a cycleway tagged with a surface such as `surface=gravel`.

## Lane arrows out of bike paths

The `street-markings` stage keeps each lane arrow in its own lane and clear of a `highway=cycleway` that runs inside the road, narrowing it or leaving it out where the path takes most of the lane. After upgrading:

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). The `street-markings` stage version bumped to `16` and reruns automatically.
2. **Check:** reload the site and zoom in to zoom 17+ on a street with `turn:lanes` and a protected bike lane beside them.

## Finding places from their reviews

The `search-index` stage now indexes positive and unrated Mangrove review text (rating 60/100 or higher, or unrated) so search can match terms reviewers mention and return a short `review_snippet` on results. The `place-reviews` stage runs before `search-index` during `wayline data sync`, and the `search-index` stage version bumped to `7`.

1. **Build the data:** `wayline data sync` (on NixOS, `sudo wayline data sync`). Existing indexes without the new fields still open cleanly until the sync finishes.
2. **Check:** search for a word mentioned only in a place's Mangrove reviews and confirm the result includes `review_snippet` and credits Mangrove in `attribution`.
