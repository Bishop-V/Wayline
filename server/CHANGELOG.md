# Changelog

What changed in the Wayline server program, `wayline`, for people who run a server. Newest first. Versions follow [semantic versioning](https://semver.org), and [releases and updates](../docs/backend/releases.md) says what the numbers mean and how a release is made.

A pull request that changes what an operator sees (a setting, an endpoint, a command, a database change) adds a line under **Unreleased**. Its **Upgrade steps** there start with their date, for servers that follow the `unstable` branch.

## Unreleased

### Upgrade steps

- **2027-01-01:** Run `wayline data sync` once after upgrading, so that lane arrows keep out of a bike path mapped inside the road; the `street-markings` stage version bumped to `16` and reruns automatically ([Moving a server](../docs/migration.md#lane-arrows-out-of-bike-paths)).
- **2027-01-01:** Run `wayline data sync` once after upgrading, so that bike paths show the surface, sharing and lane lines that their tags give them; the `street-markings` stage version bumped to `15` and reruns automatically ([Moving a server](../docs/migration.md#bike-paths-drawn-by-their-tags)).
- **2026-12-31:** No action needed. New `wayline` options for scripts: `check --quiet|--json`, `doctor --json|--strict`, `version --json`, `config path` and `completions <shell>`.

- **2026-12-31:** Run `wayline data sync` once after upgrading, so that parking mapped beside a street shows as part of the road close in; the `street-markings` stage version bumped to `14` and `map-details` to `4`, and both rerun automatically ([Moving a server](../docs/migration.md#parking-bays-beside-streets)).
- **2026-12-31:** Run `wayline data sync` once after upgrading, so that split walking and cycling paths, painted lanes and lane buffers show close in; the `street-markings` stage version bumped to `13` and reruns automatically ([Moving a server](../docs/migration.md#paint-on-bike-lanes-and-paths)).
- **2026-12-30:** Run `wayline data sync` once after upgrading, so that railway tracks show their gravel beds, embankments and cuttings close in; the `street-markings` stage version bumped to `12` and reruns automatically ([Moving a server](../docs/migration.md#railway-tracks-close-in)).
- **2026-12-30:** Run `wayline data sync` once after upgrading, so that speed bumps show as bands on the road; the `street-markings` stage version bumped to `11` and reruns automatically ([Moving a server](../docs/migration.md#speed-bumps-as-bands-on-the-road)).
- **2026-12-30:** Run `wayline data sync` once after upgrading, so that on-street bike lanes (`cycleway=*`, `cycleway:left=*`, `cycleway:right=*`, `cycleway:both=*`) and bike crossings (`cycleway=crossing`) show close in on the web map and in the Biking layer; the `street-markings` stage version bumped to `10` and reruns automatically ([Moving a server](../docs/migration.md#on-street-bike-lanes-in-the-street-markings)).
- **2026-12-29:** Run `wayline data sync` once after upgrading, so that parking spots with clipped corners stop drawing extra lines across their open ends; the `street-markings` stage version bumped to `9` and reruns automatically ([Moving a server](../docs/migration.md#clipped-corner-parking-spot-lines)).
- **2026-12-29:** Run `wayline data sync` once after upgrading, so that speed bumps (`traffic_calming=*`) show on the web map; the `micro-details` stage version bumped to `2` and reruns automatically ([Moving a server](../docs/migration.md#speed-bumps-on-the-map)).
- **2026-12-28:** Run `wayline data sync` once after upgrading, so that the entrances to parking garages show; the `street-markings` stage runs again for it ([Moving a server](../docs/migration.md#entrances-to-parking-garages)).
- **2026-12-28:** Run `wayline data sync` once after upgrading, so that manhole covers, planters, fountains and bike parking show close to street level; the new `micro-details` stage runs for it. If your settings list `data.stages`, add `micro-details` to them ([Moving a server](../docs/migration.md#micro-details-on-the-map)).
- **2026-12-28:** Run `wayline data sync` once after upgrading, so that parking spots and paved squares show; the `street-markings` stage runs again for it ([Moving a server](../docs/migration.md#parking-spots-and-paved-squares)).
- **2026-12-28:** Run `wayline data sync` once after upgrading, so that search finds streets by name; the new `streets` stage and the `search-index` stage run for it. If your settings list `data.stages`, add `streets` to them ([Moving a server](../docs/migration.md#finding-streets-by-name)).
- **2026-12-28:** Run `wayline data sync` once after upgrading, so that guidance can warn drivers of railway crossings, speed bumps and school zones; the new `road-alerts` stage runs for it ([Moving a server](../docs/migration.md#road-alerts)).
- **2026-12-28:** Run `wayline data sync` once after upgrading, so that an address on a street with two names shows the first and is found by either; the `addresses`, `places` and `search-index` stages run again for it ([Moving a server](../docs/migration.md#streets-with-two-names)).
- **2026-12-27:** Run `wayline data sync` once after upgrading, so crosswalks with explicitly mapped lowered or flush kerbs in OpenStreetMap draw curb ramps; the `street-markings` stage runs again for it ([Moving a server](../docs/migration.md#explicit-pedestrian-kerbs-in-the-street-markings)).
- **2026-12-26:** Run `wayline data sync` once after upgrading, so that sidewalks and footpaths show what they are made of; the `street-markings` stage runs again for it ([Moving a server](../docs/migration.md#what-paths-are-made-of)).
- **2026-12-26:** Run `wayline data sync` once after upgrading, so that a search such as "joes diner" finds "Joe's Diner"; the `search-index` stage runs again for it ([Moving a server](../docs/migration.md#names-with-apostrophes)).
- **2026-12-26:** Run `wayline data sync` once after upgrading, so that one-way arrows stay out of junctions; the `street-markings` stage runs again for it ([Moving a server](../docs/migration.md#one-way-arrows-out-of-junctions)).
- **2026-12-26:** Run `wayline data sync` once after upgrading, so that crosswalks, lane arrows and tagged sidewalks match the wider streets; only the `street-markings` stage runs again for them ([Moving a server](../docs/migration.md#wider-streets-close-in)).
- **2026-12-26:** `config/Caddyfile` no longer passes `/api/geocode` or `/api/v6/stoptimes` on. Reload Caddy if you use that file; settings of your own can drop both paths ([Moving a server](../docs/migration.md#removing-two-unused-paths-from-caddy)).
- **2026-12-26:** Run `wayline data sync` once after upgrading, so that a zoomed-out city shows its numbered routes over paler streets; the `main-roads` stage runs again for it ([Moving a server](../docs/migration.md#main-roads-by-route-number)).
- **2026-12-26:** Run `wayline data sync` once after upgrading, so that transit trips can name the station exit to take; the `map-details` stage runs again for it ([Moving a server](../docs/migration.md#station-exits-in-transit-trips)).
- **2026-12-25:** Run `wayline data sync` once after upgrading, so that a search for a courier such as FedEx finds the places that take in its parcels ([Moving a server](../docs/migration.md#finding-places-by-the-couriers-they-handle)).
- **2026-12-25:** Run `wayline data sync` once after upgrading to add the marks inside buildings and the toilet details; the `indoor` and `map-details` stages run again for them ([Moving a server](../docs/migration.md#marks-inside-buildings-and-toilet-details)).
- **2026-12-25:** Run `wayline data sync` once after upgrading to draw the new crosswalks and sidewalks; only the `street-markings` stage runs again for them ([Moving a server](../docs/migration.md#crosswalks-and-sidewalks-in-the-street-markings)).
- **2026-12-25:** The web app that `wayline` serves no longer credits the City of Calgary's timetables by itself. If yours ask for a credit, set `server.identity.transit_credit` to it ([moving a server](../docs/migration.md#crediting-your-timetables)).
- **2026-12-25:** `config/Caddyfile` no longer has the old Wikimedia sign-in route, which finished sign-ins for any app. With photo uploads behind Caddy, set `wikimedia_client_id` under `[modules.context]`, then remove the route from your own Caddy settings ([Moving a server](../docs/migration.md#removing-the-old-wikimedia-sign-in-route-from-caddy)).
- **2026-12-25:** A server with its own transit data: run `wayline data sync` once after upgrading, then check `wayline doctor`. It rebuilds the data with corrected time zones where MOTIS has old rules ([Moving a server](../docs/migration.md#correcting-motis-time-zones)).
- **2026-12-24:** The download of one regional map that was built into the web app is gone. To let people keep maps on their device, name the areas under `[data.packs]`, switch on the `packs` module and run `wayline data sync`: [Areas to keep on a device](RUNNING.md#areas-to-keep-on-a-device) has the steps. They then show under **Offline maps** in the web app's menu ([#345](https://github.com/Bishop-V/Wayline/pull/345)).
- **2026-12-24:** The accounts database moves to schema version 7 at the next start, which adds a `private` column to the `sync_keys` table and a `sync_passkeys` table. It happens by itself, and going back to 0.5.0 also means going back to a copy of the file from before.
- **2026-12-23:** On NixOS, a host can follow a branch instead of changing the tag in its flake for each version: `stable` is the newest release, and `unstable` the newest commit of `main` that passed every check. [Following a branch](../docs/migration.md#following-a-branch-on-nixos) has the one change. A pinned tag keeps working. The container image has a `stable` tag too, the same as `latest`.

### Added

- The `wayline` CLI now shows live progress indicators (spinners with elapsed timers, stage `[i/N]` counters, and download progress bars with bytes, speed, and ETA) and cohesive terminal styling across `check`, `version --check`, `data sync`, `data export`, `update`, `doctor`, `data areas`, and `init`, while keeping piped, JSON, and `version` stdout formats unchanged. Respects `NO_COLOR`, `CLICOLOR`, and `CLICOLOR_FORCE`.
- `street-markings` now includes on-street bike lanes from `cycleway=*` / `cycleway:left=*` / `cycleway:right=*` / `cycleway:both=*` tags and bike crossings from `cycleway=crossing`, so the web map draws dedicated green-tinted bike lane bands flush inside the road edge and green crossrides with white dashed edges close in, and highlights on-street bike lanes when the Biking layer is enabled.
- `micro-details` now includes speed bumps (`traffic_calming=*`) with style and road-bearing properties so the web map draws matching pavement-aligned graphics and ground shapes for mapped speed tables and calming strips.
- The street markings carry the entrances to underground and multi-storey car parks that OpenStreetMap maps, and close in the web map draws each with a small parking sign and its driveway going on under the building.
- `wayline data sync` gathers manhole covers, planters, fountains and public bike parking (the `micro-details` stage) in `0.05°` grid cells beside the map, keeping tag-derived properties so the web map draws matching simple graphics close to street level.
- The street markings carry the parking spots mapped one by one, with their painted lines and the wheelchair sign of accessible ones, and the outlines of squares that say what they are paved with.
- Search finds the named streets and paths of the server's own area, each once for each town it's in and above the shops named after it. A new `streets` stage gathers them.
- `wayline data sync` gathers the railway crossings, speed bumps and school zones on roads (the `road-alerts` stage), as small static files beside the map. The log says how many of each it found.
- `[data] areas` also takes any US state, the District of Columbia, Puerto Rico, the US Virgin Islands, Mexico, Greenland and the countries of Central America and the Caribbean with downloads. `wayline data areas list` shows them all.
- `wayline data sync` builds the basemap's side streets for city zoom (the `side-streets` stage), and the web app draws them as thin lines. It takes some disk beside the basemap; `data.side_streets = false` leaves it out.
- `GET /api/wayline/v1/transit/stops?q=` finds stops and stations of the server's own timetables by name, with their stop IDs, positions, kinds of service and areas. It needs the `transit` module and no new setting.
- A transit trip that ends with a walk from a station says which exit to take, when the walking path goes through an entrance OpenStreetMap numbers or names. The map detail files carry those entrances.
- Searching for a courier or post also finds the places that handle its parcels or letters, such as a shop with `post_office:parcel_from=FedEx;DHL`, on the server and in offline areas. Search results name them in `couriers`, and the web app says what the place does for the one searched for, such as "FedEx drop-off".
- The indoor data marks stairs, lifts, escalators, information, telephones, toilets and baby changing with their floors, and says which rooms are toilets or stairs. Public toilets, inside and out, say who they are for, and whether they have wheelchair access or a changing table.
- The street markings carry every crosswalk, from crossing points and from footways mapped across the road, with the pattern OpenStreetMap says is painted, and the sidewalks noted only on their road. Unmarked crossings and sidewalks have `marking` values of their own, which an older web app doesn't draw.
- The street markings carry explicitly mapped lowered and flush pedestrian kerbs (`barrier=kerb` or `highway=crossing` with `kerb=lowered` or `kerb=flush`), along with `tactile: true` when `tactile_paving=yes`.
- `server.identity.transit_credit` names the credit your timetables ask for. `/meta` and the server document state it as `transit_credit`, and the web app shows it under **About** and in transit GPX files.
- Live vehicles carry their line, kind of service, destination, direction and trip ID, taken from the synced timetable when the feed leaves them out, so a feed that sends only trip IDs shows line numbers.
- `wayline doctor` lists modules with their own `coverage`, and warns when one reaches outside the server's, or when `data.basemap.bbox` leaves out part of the area the server covers.
- A search naming an area, such as "fedex new westminster" or "ramen in Kyoto", looks for the rest inside that area when nothing is called all of it. `GET /api/wayline/v1/search` says so in `area`, and the web app goes there. It can ask the geocoder once more than before, within the same spacing and cache, and needs no new setting.
- Search covers the whole map a server serves, not only its place data: `GET /api/wayline/v1/places` and `GET /api/wayline/v1/search` also find the places in the basemap `wayline data sync` cuts, anywhere it reaches. Those have no opening hours or ratings. `/places` says `partial` when a box is too wide to read all of. No setting is needed for a basemap the data build makes; `basemap` under `[modules.places]` and `[modules.search]` names another file, or `off`.
- `wayline data areas list`, `set`, `add` and `remove` choose the areas by name, and say what will be downloaded. `wayline init` asks for them, and takes `--areas`.
- Reviews written with a Mangrove account before linking it show as the account's own, with its picture, **Edit** and **Delete**. For this the `accounts` module now asks Mangrove about review keys; `[modules.accounts] mangrove_url` says where, and empty turns it off. No database change.
- In `hybrid` and `transitous` modes, departure boards for stops outside the server's own timetables come from Transitous, credited on the board, within the existing Transitous limits. `GET /api/wayline/v1/transit/departures` takes `lat` and `lon` beside `stop`, and can answer `answered_by` and `no_timetable`, so the web app says "Wayline has no timetable for this stop" instead of "No upcoming departures". Needs no new setting; a server in `local` mode never asks Transitous.
- `[data] areas` names the Canadian provinces, territories and cities a server covers. `wayline data sync` downloads them, joins them with `osmium` (the `osmium-tool` package, which the NixOS module brings) and states their coverage: [Change the area](RUNNING.md#change-the-area). `data.extract` and `data.extract_url` work as before.
- On NixOS, `services.wayline.follow` (off by default) on the machine that deploys a server builds it with the newest Wayline on a timer and switches it over SSH; the server runs `wayline data sync` and rolls back when `/readyz` fails: [Updating a server by itself](RUNNING.md#updating-a-server-by-itself-from-the-machine-that-deploys-it).
- Servers can offer areas for people to keep on their device, with the map and places to search. Name the areas under `[data.packs]`, switch on the new `packs` module, and `wayline data sync` cuts them out of the basemap and the place store. `GET /api/wayline/v1/packs`, `/packs/{id}/manifest` and `/coverage` list them, and `/packs/files/{file}` hands out their files. Files are named by their contents, so an update downloads only what changed. ([#344](https://github.com/Bishop-V/Wayline/pull/344))
- `POST /api/wayline/v1/routes/navigation` answers the posted speed limit along a drive, in `legs[].annotation.maxspeed`, and each step's `speedLimitUnit` and `speedLimitSign`, for apps that show it beside the driver's speed. It is there where OpenStreetMap has `maxspeed`, and needs no new setting or data.
- Private sync, which people turn on in their account settings: only their devices hold the sync key, and each passkey keeps a copy encrypted with its WebAuthn PRF secret, which the server stores but can't open. `GET /api/wayline/v1/account/sync-privacy` says whether it's on and lists the passkey copies, `PUT` turns it on with one (the server forgets its key and clears the synced items, and the device sends them again under the new key), `POST /api/wayline/v1/account/sync-privacy/passkeys` adds another, and `DELETE` hands the key back. While it's on, `GET /api/wayline/v1/account/sync-key` answers 409. ([#346](https://github.com/Bishop-V/Wayline/pull/346))

### Changed

- Search finds a postcode with or without its space: "t2p1j9" finds addresses in "T2P 1J9". The index is unchanged, so there is nothing to sync.
- Search finds a numbered street however its number is written: "17th ave" finds "17 Avenue", and "5 st" or "fifth street" finds "5th Street". The index is unchanged, so there is nothing to sync.
- In a container, `wayline data sync` now says to restart the server instead of naming `systemctl`, and `wayline data areas` says who can write a settings file it may not.
- The container image is built on Ubuntu and carries `osmium`, so `wayline data sync` can join several areas or cut out a city in a container. The image is larger, about 180 MB unpacked.
- Search finds a name whether or not its apostrophe is typed: "joes diner" finds "Joe's Diner", and "sam's club" finds "Sams Club".
- Search finds names written out when a short form is typed, such as "40 main st" for "40 Main Street" or "n birch ave" for "North Birch Avenue". The index is unchanged, so there is nothing to sync.
- `wayline init` switches the `search` and `places` modules on when it is given areas or a map extract, and says to run `wayline data sync` next. A server that starts before that says which data is missing. An existing settings file is unchanged.
- `deploy/compose.yaml` keeps map data in a `data` volume, so `wayline data sync` works in a container: [With containers](RUNNING.md#with-containers). A compose file you already have keeps working as it is.
- The web app looks names up with `GET /api/wayline/v1/search` and `/transit/stops`, and asks MOTIS's geocoder only on a server without a search index or timetables.
- The web app marks information points with a small round badge close in, in place of a named pin.
- The web app takes the address at a dropped point from `GET /api/wayline/v1/reverse`, as the phone apps do, and asks MOTIS only where the server has no search data. It now shows an address up to 60 m away (before, 80 m), and marks a house number worked out from its neighbours with "Near". A pull and a build are enough.
- The web app no longer offers **Edit the map** (the full map editor) on the live map, where it can't save yet. It still opens with `?osm=test`. Suggest an edit, adding a place and moving a pin are unchanged. A pull and a build are enough.
- A search for a name whose only local matches share a word with it, such as a shop named after a country, also lists the town, country or station called that, from the worldwide geocoder. A search such as “Central station” also finds a station mapped as just “Central”.
- On a first visit, with no saved view or location, the web app that `wayline` serves opens on the area the server states it covers instead of its wide default view.
- On the web app that `wayline` serves, departure boards no longer have a “Calgary time” label, and **About** no longer lists the built-in city's towns as what's covered. Its transit data credits are unchanged.
- The web app that `wayline` serves takes its area from the server, not from the region built into it: where directions and transit are offered and whose search results come first follow `server.identity.coverage` (filled in from `[data] areas`) and each module’s own `coverage`. A server that states none has no limit in the app. To limit it, set `server.identity.coverage`.
- A host that installs Wayline with Nix no longer runs the server's tests while building it, and an update that leaves `Cargo.lock` and the manifests alone builds only Wayline's own crates. A new Wayline version on its own, or a change only to tests or notes, no longer rebuilds more than it has to. A garbage collection removes the built libraries, so the build after one takes them again.
- The web app's account settings are a page of their own, with an address for each section, such as `#account=connections`. People can link the Mangrove account they already have there, so their reviews count as one reviewer. Neither needs a setting, a registration or a database change.
- The web app that `wayline` serves uses the server's own `osm_client_id` and `wikimedia_client_id`, so the ready-made app from a release can sign people in on any site. Before, those IDs had to be built into it ([#342](https://github.com/Bishop-V/Wayline/pull/342)).

### Fixed

- Searching a street by its whole name, such as "17 ave sw", puts the street first. It could be missing from the results, below the shops and addresses named after it.
- A live vehicle on a stretch its trip drives both ways no longer faces backwards: how it has moved decides which direction it takes.
- The old `/api/geocode` path counts toward each visitor's request limit, like the rest of the API.
- A damaged tile in the basemap is logged once, not on every request that reads it.
- Search results from the worldwide geocoder no longer give "yes" as a place's type.
- Transit times could be an hour out where a government had changed its clocks and MOTIS didn't know yet, as in Alberta and British Columbia in winter. `wayline data sync` now asks MOTIS what it makes of each timetable's time zone and corrects the copy it gets; `wayline doctor` reports it. Opening hours now follow the system's time zone rules, not a copy built into Wayline.
- With `services.wayline.follow`, the deploying machine keeps the server's built libraries through a garbage collection, so the next update doesn't build them again.
- A boundary or other area whose outline is only partly in the extract is left out, as documented, instead of being kept as whichever parts closed. Near the edge of a download, a place no longer takes a region from such a fragment. `wayline data sync` counts these in its log.
- The server limits how many password checks run at once, counts `/api/account/` requests toward each visitor's rate limit, shares one readiness check between requests that arrive together, and keeps the count of a much-tried name when it has to drop some.
- Live vehicles whose own time in the feed is more than a year before the feed's time were all left out without a word. They now show with the feed's time, and the log warns once for each such feed.
- `wayline data sync` stops before it starts when `data.stages` leaves out a stage that another needs, and names both, instead of failing part way with a missing file. `wayline doctor` reports it too.
- `wayline data sync` refuses a local basemap archive that is cut short, such as a half-copied one, instead of publishing it. The release already being served stays.
- `wayline data sync` no longer waits forever when the server it downloads the extract from stops sending. It gives up after two minutes of silence.
- Live vehicles and service alerts work with agencies whose feed address redirects to another host, as open data sites do with file storage. The server used to stop there with `the upstream answered with status 303`. It follows such redirects only from https to https and to public addresses, and the log says when it refuses one.

### Removed

- `GET /api/geocode`, the old worldwide search path. The web app now asks `/api/wayline/v1/search` only, which reaches the same worldwide geocoder.

## 0.5.0 - 2026-12-23

### Upgrade steps

- **On NixOS**, [moving to 0.5.0](../docs/migration.md#moving-to-050-on-nixos) does the transit and live steps below in one switch, then runs `wayline data sync`. Every host needs that sync for the new house numbers, search order and rail lines file. The house numbers haven't been tried on a whole country's extract yet, so the first sync may take longer than usual.
- **Switch the `transit` module on if your site offers transit.** The web app now asks this server for transit trips and departure boards, where it used to ask MOTIS, and the Node Transitous gateway is gone. [Transit in the Rust server](../docs/migration.md#transit-in-the-rust-server) has the steps.
- **Move the live feeds into `[modules.live]` if your site shows live vehicles or service alerts.** The Node poller (`npm run transit:vehicles`) and its `/api/vehicles` and `/api/transit-alerts` routes are gone, and the web app asks this server. [Live vehicles and alerts in the Rust server](../docs/migration.md#live-vehicles-and-alerts-in-the-rust-server) has the steps.
- The accounts database moves to schema version 6 at the next start, which adds a `device` column to the sessions table and the `sync_keys` and `sync_items` tables. It happens by itself. An older `wayline` refuses a file that a newer one has opened, so going back to 0.4.0 also means going back to a copy of the file from before.

### Added

- `wayline data sync` works out house numbers that OpenStreetMap leaves out between the houses it has, along `addr:interpolation` lines and in short gaps on evenly numbered streets, so address search and `GET /api/wayline/v1/reverse` find them. They are marked `estimated`, and the web app calls them an approximate location. The `addresses`, `search-index` and `place-store` stages run again at the next `wayline data sync`; the first reads the extract up to two more times ([#334](https://github.com/Bishop-V/Wayline/pull/334)).
- `POST /api/wayline/v1/places/{id}/refresh` reads one place again from OpenStreetMap, so an edit made in Wayline shows on the place page straight away instead of after the next `wayline data sync`. The server keeps what it read in memory, for 14 days or until a data build has a later edit. A visitor can refresh 20 places a minute. `osm_api` in `[modules.places]` names another OpenStreetMap server ([#326](https://github.com/Bishop-V/Wayline/pull/326)).
- Phones and other apps can sign in with a device token instead of a cookie. A sign-in to `POST /api/wayline/v1/account/sessions` or `POST /api/wayline/v1/account/osm` with a `device_name` answers with a `device_token`, shown once, which the app sends as `Authorization: Bearer`. The server keeps only its hash and the device's name. `GET /api/wayline/v1/account/devices` lists an account's devices, and `DELETE /api/wayline/v1/account/devices/{id}` signs one out at once. A token lasts a year without use, and a password change signs out every other device.
- Saved places and lists can sync between a person's signed-in devices. Devices encrypt each item before sending it to `POST /api/wayline/v1/sync/changes` and name it with an id they derive from the key, so the server stores only ciphertext. `GET /api/wayline/v1/sync/changes?since=` returns what changed since a point in the account's change log, and `GET /api/wayline/v1/account/sync-key` gives a signed-in device the key. As the accounts design decides, the server keeps that key by default so a new device gets the lists back after sign-in, which means the server's operator could read them.
- The `live` module reads GTFS-Realtime vehicle positions and service alerts from any number of agencies. `GET /api/wayline/v1/live/vehicles?bbox=` answers the vehicles in a map view, `GET /api/wayline/v1/live` sends them over a WebSocket as they are reported, along with any departure boards the app follows, and `GET /api/wayline/v1/transit/alerts` lists the alerts in force. Departure boards carry the alerts about them in `alerts`. Vehicle feeds are read only while someone is watching, and positions older than `stale_after_secs` are never shown as live. It is off until `[modules.live]` is switched on.
- The `transit` module answers transit trips, stop pages, departure boards and single trips from the MOTIS on the same host: `POST /api/wayline/v1/trips` and `GET /api/wayline/v1/transit/departures`, `/transit/stops/{id}`, `/transit/stops/{id}/departures` and `/transit/trips/{id}`. It follows Transitous's usage policy (`mode` is `local`, `hybrid` or `transitous`, with a daily, an hourly and a concurrent limit), and never passes a visitor's address or headers on. It is off until `[modules.transit]` is switched on; [Transit in the Rust server](../docs/migration.md#transit-in-the-rust-server) has the settings ([#301](https://github.com/Bishop-V/Wayline/pull/301)).

### Changed

- The `place-store` stage of `wayline data sync` writes its rows in batches and makes its indexes once the rows are in, which makes it about four times faster: 23 s down to 6 s for 300,000 places and 200,000 addresses on a test machine. The file it writes holds the same rows.
- `wayline data sync` logs each stage's peak memory next to its time (on Linux, for the `wayline` program itself, not the programs a stage runs), and ends with a line listing the stages that ran, slowest first, with both.
- `wayline doctor` says how people add photos: on Wikimedia Commons' own upload page, or in the web app when the server has its own Wikimedia app. [Register your apps](RUNNING.md#register-your-apps) is a new guide to registering the server's own OpenStreetMap and Wikimedia apps, and `wayline init` points to it ([#341](https://github.com/Bishop-V/Wayline/pull/341)).

### Fixed

- A browser that still had a session cookie from the older Node accounts service, which set it on a narrower path, sends that cookie first, and the server only read the first one, so the person looked signed out on every visit. The server now uses the first session cookie that is still live.
- Search puts a well-known place first when its whole name is typed. Its other names, such as those in other languages, used to count against it, so a museum could come after the bus station named after it. Stops and car parks also rank a little lower than other places. The `search-index` stage runs again at the next `wayline data sync`; until then a server that is already updated keeps working with the index it has ([#339](https://github.com/Bishop-V/Wayline/pull/339)).

## 0.4.0 - 2026-12-23

### Upgrade steps

- **On NixOS, Wayline is updated through Nix again.** `services.wayline.manageWithCli` is gone: remove it from the configuration, or the rebuild stops with a message saying so. The next switch puts the program, the web app and `/etc/wayline/wayline.toml` back under Nix; a settings file the `wayline` command left is moved to `/etc/wayline/wayline.toml.before-nix`, so carry any hand edits into `services.wayline.settings` first. [Back to updates through Nix](../docs/migration.md#back-to-updates-through-nix-040) has the steps for a host that had it on.
- The accounts database moves to schema version 4 at the next start, which adds a `review_keys` table. It happens by itself. An older `wayline` refuses a file that a newer one has opened, so going back to 0.3.0 also means going back to a copy of the file from before ([#252](https://github.com/Bishop-V/Wayline/pull/252)).

### Added

- Accounts keep a Mangrove review key, so every browser an account signs in on writes reviews as the same reviewer. `GET /api/wayline/v1/account/review-key` (`GET /api/account/review-key`) gives the signed-in account its keys, and `POST` gives an account its first one: a device makes it with its first review, and an account that already has one keeps it. A key has to be a whole P-256 key pair, and only one account on a server can hold it. The server keeps the key, readable by whoever runs it, but never signs with it; deleting the account deletes it ([#252](https://github.com/Bishop-V/Wayline/pull/252)).
- `GET /api/wayline/v1/places/{id}/reviews` gives each review's `kid`, the public key that names its reviewer on Mangrove, so the web app can link a name to the reviewer's page and find a signed-in person's own reviews to edit or delete ([#254](https://github.com/Bishop-V/Wayline/pull/254)).
- `PUT /api/wayline/v1/account/review-key` (`POST /api/account/review-key/use`) makes a key the person brings the one that signs the account's new reviews, and `DELETE` (`POST /api/account/review-key/retire`) stops the current one. Either way the old key stays with the account, so its reviews can still be edited or deleted ([#255](https://github.com/Bishop-V/Wayline/pull/255)).
- `POST /api/wayline/v1/reviewers/pictures` says which reviewers, named by their public keys, are accounts on this server with a picture to show on their reviews, and `GET /api/wayline/v1/reviewers/picture?kid=` serves that picture publicly. Only an account's current review key counts, so a picture stays private until the account writes a review or brings a reviewer, and stops showing when it stops using that reviewer.

### Changed

- The place store keeps each place's position in an R*Tree as well, and places in a view are found from the middle of the view outward, so a large view no longer reads every place in its band of latitude: on the benchmark's 500,000 places, a view about 200 km across around a town takes 6 ms instead of 40 ms, and one about 10 km across 6 ms instead of 8 ms. The answers are the same. The next `wayline data sync` rebuilds the store; until then the server answers from the older store as before, and a 0.3.0 server can still read the new one.
- `wayline serve` sends each answer as soon as it's written (it switches off Nagle's algorithm on its connections). Pages, scripts and other files no longer wait about 40 ms for the visitor's, or the proxy's, acknowledgement between their headers and their body: in a load test with 10 visitors at once, the web app's page went from 44 ms to 1 ms and from 235 to over 9,000 answers a second.
- The `rail-lines` stage writes the transit lines layer as `maps/rail-lines.geojson`, a name that fits every city, and also as `maps/ctrain.geojson` for one release, so web apps from 0.3.0 and before still find it. The web app asks for the new name first and falls back to the old one on a server whose data was built before. The layer no longer gives two route numbers colours of their own; a line without a `colour` from OpenStreetMap is drawn in the default purple.
- `wayline serve` sends the `.br` or `.gz` copy that the web app's build now writes beside each script, stylesheet and page, when the visitor accepts it, instead of compressing the file for every visitor. On a test machine this cut the server's time on the main script from about 10 ms to under 1 ms a request, and Brotli at its highest level makes it 14% smaller. Files without a copy are still compressed as they are sent, and every answer says it varies by `Accept-Encoding`.
- Visitors who ask for the same weather, air quality, photos or reviews at the same moment now share one call to the outside service, where each used to make its own: in a test, 40 visitors arriving together made 2 calls instead of 40. When the call fails, the others get the same answer and it's remembered for 5 seconds, so a service that is down isn't asked again by everyone.

### Removed

- `services.wayline.manageWithCli` in the NixOS module. New versions on NixOS come from a flake update and `nixos-rebuild switch`; `wayline data sync` still refreshes map, routing and transit data.

### Fixed

- The NixOS module's `wayline-routing` service starts: Valhalla reads the host's network interfaces when it starts, which needs a netlink socket, and the service's sandbox didn't allow one. Only that service gets it.
- `wayline update` on a program Nix installed changes nothing and says to update the flake input and rebuild, instead of installing a release beside the one Nix manages.

## 0.3.0 - 2026-12-22

### Upgrade steps

- None are needed to keep a server running as it does now. Moving to `wayline data sync`, serving the site from `wayline serve` and moving accounts into the server are each optional, with steps in [the migration guide](../docs/migration.md).
- **On NixOS**, to have later versions and data come from `wayline update` and `wayline data sync` with no further change to the system, set `services.wayline.manageWithCli = true` (and `routing.enable` and `transit.enable` to have it run Valhalla and MOTIS from the data release), as in [handing the server to the `wayline` command](../docs/migration.md#routing-and-transit-from-the-data-release-030) (removed again in 0.4.0).
- To update with `wayline update` from now on (without containers or Nix), install this release once with `sudo ./wayline update --to <version> --no-restart` from its archive, change the unit's `ExecStart` to `/opt/wayline/current/wayline`, as in `deploy/wayline.service`, and link `/usr/local/bin/wayline` to it. Set `update.web` and `web.root = "/opt/wayline/current/web"` to have it install the web app too.

### Added

- `wayline update` installs the latest release, or `--to` a version, into `update.folder` (`/opt/wayline`): the program and, with `update.web` set to a basemap, the web app built for it. It checks both against the release's `SHA256SUMS` and the checksums GitHub records, makes sure the new program accepts the settings, points `current` at it, restarts `update.service` and puts the last release back if the server isn't ready within three minutes. Nothing updates unless someone runs it. `wayline update --check` only says whether a newer release is out.
- `wayline data sync` reloads the running server itself when it publishes a new release and `update.service` is running under systemd; `--no-reload` leaves that to you.
- `routing` and `transit` stages in `wayline data sync`, switched on in `[data.routing]` and `[data.transit]`: Valhalla's road graph (built with Valhalla's programs from `PATH`) and MOTIS's data (`motis import`, with the GTFS timetables in `data.transit.feeds` downloaded on every sync), each served from `current`. Each can read a wider extract of its own (`source`), and `data.routing.graph` serves a graph built elsewhere where it is, with no build. `data.restart` names the units sync restarts after a new release. The NixOS module's `routing.enable` and `transit.enable` run them as `wayline-routing` and `wayline-transit`.
- The NixOS module's `manageWithCli` option hands a host to the `wayline` command: the server runs the release in `/opt/wayline/current` (the package at first), `wayline update` installs later ones, `/etc/wayline/wayline.toml` is written from `settings` once (also on a host moving over, where it was a link into the Nix store) and is then the host's, `wayline` on the PATH is the release in use, and `tools` (`pmtiles` by default) are on the PATH for data sync.
- Commands read `/etc/wayline/wayline.toml` when no `--config` is given and there is no `wayline.toml` in the current folder.
- `wayline data sync` builds the search index and place store from the new `[data]` settings: it downloads the extract when `extract_url` is set (again only when it changed), reruns only the stages whose inputs changed, writes a release folder with a `release.json` of every file's size and hash, and points `current` at it in one step. Point `modules.search.index` and `modules.places.store` at `current/search` and `current/places.sqlite` in the data folder. `wayline-build` still works as before ([#191](https://github.com/Bishop-V/Wayline/pull/191)).
- A `main-roads` stage in `wayline data sync` builds the zoomed-out highways archive that `scripts/prepare-main-roads.mjs` built, with no Osmium, and `wayline serve` serves files a data release makes for the web app (under `site/` in `current`) in front of the web app's own. Build the web app with `WAYLINE_MAIN_ROADS=server` to use it ([#197](https://github.com/Bishop-V/Wayline/pull/197)).
- A `street-markings` stage in `wayline data sync` builds the lane lines, lane arrows and crosswalks the web map loads in grid cells near street level, as `scripts/prepare-street-markings.mjs` did, with no Osmium ([#197](https://github.com/Bishop-V/Wayline/pull/197)).
- A `map-details` stage in `wayline data sync` builds the traffic lights, parking lots and aisles, and public restrooms the web map loads in grid cells near street level, as `scripts/prepare-map-details.mjs` did, with no Osmium ([#202](https://github.com/Bishop-V/Wayline/pull/202)).
- An `indoor` stage in `wayline data sync` builds the indoor floors' rooms, areas and corridors (`indoor.geojson`), as `npm run data:prepare -- --pois` did, for the whole extract ([#205](https://github.com/Bishop-V/Wayline/pull/205)).
- A `place-reviews` stage in `wayline data sync` downloads the Mangrove reviews of the extract's places (`place-reviews.json`), as `npm run data:prepare` did, so the web app's lists show star ratings. The server needs to reach `api.mangrove.reviews`; when it can't, the earlier reviews stay and the sync goes on ([#226](https://github.com/Bishop-V/Wayline/pull/226)).
- An `area-outlines` stage in `wayline data sync` builds the city, town, village and neighbourhood outlines the web app selects and lists (`areas.geojson`), as `npm run data:prepare` did with Osmium, for the whole extract. A park, reserve, garden or campus that shares an area's name and overlaps it is grouped with the area, so the map shows them as one place, and an area takes the id of its map label, so a neighbourhood's label sits in the middle of its outline ([#218](https://github.com/Bishop-V/Wayline/pull/218), [#227](https://github.com/Bishop-V/Wayline/pull/227), [#228](https://github.com/Bishop-V/Wayline/pull/228)).
- A `rail-lines` stage in `wayline data sync` builds the transit lines layer (`ctrain.geojson`) from the extract's light rail, subway and tram routes, for any city, in place of one city's open data download. The web map draws each line in its route's own `colour` when OpenStreetMap gives one ([#212](https://github.com/Bishop-V/Wayline/pull/212)).
- A `map-assets` stage in `wayline data sync` downloads the map's label fonts (every glyph range, as `npm run data:fonts` did) and icon sheets from Protomaps' basemap assets into the release, once per data folder. The server needs to reach `protomaps.github.io` and `raw.githubusercontent.com` for it ([#203](https://github.com/Bishop-V/Wayline/pull/203)).
- A `basemap` stage in `wayline data sync`, set in `[data.basemap]`: it cuts the web app's basemap out of a larger PMTiles archive, such as Protomaps' world build, with the `pmtiles` program from `PATH`, and the release serves it at `maps/basemap/<archive>`. It reruns only when its settings change ([#200](https://github.com/Bishop-V/Wayline/pull/200)).
- `SIGHUP` makes `wayline serve` load the release that `current` in the data folder points at, without a restart or dropped connections; if the new data won't open, the server keeps the old data and logs why. On NixOS, `systemctl reload wayline` sends it ([#193](https://github.com/Bishop-V/Wayline/pull/193)).
- `wayline init` now asks where to write map data and which extract to use, and can set the built web app folder and path in the generated settings file ([#199](https://github.com/Bishop-V/Wayline/pull/199)).
- `wayline doctor` asks the running server's `/readyz` too, and names each module that isn't ready with its reason.
- `wayline doctor` checks the data-sync folder, extract source, built data and required tools before a server goes public ([#196](https://github.com/Bishop-V/Wayline/pull/196)).
- `wayline serve` serves the built web app beside the API on the same port when the new `[web]` settings name its folder (`root`) and, optionally, a `base_path`: map archives answer range requests, hashed files are cached for a year, and links into the app get `index.html`. The server never builds the app ([#192](https://github.com/Bishop-V/Wayline/pull/192)).
- `web.fallback` names folders `wayline serve` tries, in order, for files that neither the data release nor the web app has, such as map files from an older build that `wayline data sync` doesn't make yet. The server won't start, and `wayline doctor` reports a problem, when one isn't a folder ([#201](https://github.com/Bishop-V/Wayline/pull/201)).
- The web app can be built for a server that serves its own map data, with `WAYLINE_DATA=server`: the build needs no map files, asks for the basemap at `maps/basemap/<archive>` and for the main roads from the data release. The Nix flake builds it as `wayline-web`, the NixOS module serves it with `services.wayline.webApp`, and each release adds a `wayline-web-<version>-<basemap>.tar.gz` for every basemap in `config/basemaps` ([#201](https://github.com/Bishop-V/Wayline/pull/201)).
- With no `areas.geojson` beside it, the web app draws the outline of a selected country, province, city or neighbourhood from the server's `GET /areas/{id}`, matched by name near the label and kept only when the label sits inside it, before it asks OpenStreetMap's Nominatim ([#215](https://github.com/Bishop-V/Wayline/pull/215)).
- With `osm_client_id` set, the accounts module finishes OpenStreetMap sign-ins itself and creates or links the Wayline account; without it, signing in to OpenStreetMap stays in the browser, for editing only ([#183](https://github.com/Bishop-V/Wayline/pull/183)).
- The accounts module limits its sign-in cookie to the configured public `cookie_path` ([#207](https://github.com/Bishop-V/Wayline/pull/207)).
- Accounts can have a picture: the first letter of their name, a picture they upload, or a copy of the picture on their linked OpenStreetMap profile. `PUT /api/wayline/v1/account/picture` (and the web app's `POST /api/account/picture`) picks the letter or copies the OpenStreetMap picture, `PUT /api/wayline/v1/account/picture/image` (`POST /api/account/picture/upload`) takes an upload, and `GET /api/wayline/v1/account/picture/image` (`GET /api/account/picture/image`) serves it to the account's owner only. v1 accounts carry `picture_source` (`letter`, `osm` or `upload`), `picture` (`letter` or `osm`, so an upload shows as `letter` to older clients) and `picture_version`; the web app's accounts carry `picture` with all three. The server keeps only its own copy of a picture: upright, square, at most 256 pixels, as PNG, with no metadata from the original. Uploads take PNG, JPEG, WebP or GIF up to 5 MB. Copying the OpenStreetMap picture needs the server to reach `api.openstreetmap.org` and its picture storage (or Gravatar) ([#232](https://github.com/Bishop-V/Wayline/pull/232), [#241](https://github.com/Bishop-V/Wayline/pull/241)).

### Changed

- The accounts database moves to schema version 3 at the next start, which adds a `picture` column to `accounts` and an `account_pictures` table. It happens by itself. An older `wayline` refuses a file that a newer one has opened, so going back to an older release also means going back to a copy of the file from before ([#232](https://github.com/Bishop-V/Wayline/pull/232)).
- With `[web] base_path` set, the API, `/.well-known/` and the health checks also answer under that path, where the web app asks for them, so a proxy no longer has to strip the path from `/<base>/api/...`.
- The systemd unit and the NixOS module give the server a writable folder, `/var/lib/wayline`, which is also its working folder, so the accounts database can live there (the default `.data/accounts.db` lands in `/var/lib/wayline/.data/`). The NixOS module's new `readWritePaths` option opens other folders.
- The rate limiter counts IPv6 visitors by their `/64` network, so one visitor can't get around the limits by changing addresses inside their own network ([#154](https://github.com/Bishop-V/Wayline/pull/154)).

### Fixed

- A street route asked for with a heading that rounds to 360 sends 0 to Valhalla ([#209](https://github.com/Bishop-V/Wayline/pull/209)).

### API

- `GET /api/wayline/v1/places?bbox=west,south,east,north` lists the places in a box from the place store, nearest its middle first, with their kind, opening hours and cuisine, optionally only some kinds (`kind=cafe,restaurant`) and up to `limit` (500), so the web app can browse places through the server ([#208](https://github.com/Bishop-V/Wayline/pull/208)).
- `/api/wayline/v1/account` creates accounts, signs in and out, changes the password, links or unlinks OpenStreetMap and deletes the account, from the accounts module, sharing the older account routes' store and session cookie ([#204](https://github.com/Bishop-V/Wayline/pull/204)).

## 0.2.0 - 2026-12-18

### Upgrade steps

- With the `places` module on, run `wayline-build` again before restarting: the place store is now version 4, and the server won't start with an older one ([#158](https://github.com/Bishop-V/Wayline/pull/158)).
- With the `context` module on, set `wikimedia_client_id` to the client id the web app is built with (`wikimedia.clientId` in `config/contribute.json`) to keep the server's Wikimedia sign-in. Without it the sign-in route is off, and the web app uses its older route ([#139](https://github.com/Bishop-V/Wayline/pull/139)).

### Added

- Place pages give the place's `time_zone` and whether it is `open` now, when that next changes and the hours' comment; `?at=` asks about another moment ([#158](https://github.com/Bishop-V/Wayline/pull/158)).
- `GET /places/{id}/photos` (freely licensed photos from Wikimedia Commons) and `GET /places/{id}/reviews` (reviews and a star summary from Mangrove), with new `wikidata_url`, `commons_url`, `mangrove_url`, `cache_entries` and `http` settings for the places module ([#158](https://github.com/Bishop-V/Wayline/pull/158)).
- The Nix package installs `wayline-build` beside `wayline` ([#161](https://github.com/Bishop-V/Wayline/pull/161)).

### Fixed

- The Wikimedia sign-in route answers only for the site's own app, set as `wikimedia_client_id`, so nobody can use the server to finish a sign-in for another app ([#139](https://github.com/Bishop-V/Wayline/pull/139)).
- The search index opens from a folder the server can't write to, as under the NixOS service ([#161](https://github.com/Bishop-V/Wayline/pull/161)).

## 0.1.0 - 2026-12-17

The first release of the Rust server.

### Added

- The `wayline` command: `init` writes a settings file, `check` checks it, `doctor` lists what to fix before going public, `serve` runs the server, `spec` prints the API description and `version` prints the program and API versions ([#130](https://github.com/Bishop-V/Wayline/pull/130), [#131](https://github.com/Bishop-V/Wayline/pull/131)).
- `wayline version --check` and `wayline doctor` say when a newer release is out.
- The server document at `/.well-known/wayline-server`, `GET /api/wayline/v1/meta`, health checks at `/healthz` and `/readyz`, and metrics on a separate local address ([#125](https://github.com/Bishop-V/Wayline/pull/125), [#129](https://github.com/Bishop-V/Wayline/pull/129)).
- The `context` module: weather, air quality and the Wikimedia sign-in for photo uploads ([#136](https://github.com/Bishop-V/Wayline/pull/136)).
- The `accounts` module: Wayline accounts and OpenStreetMap sign-in, reading the same database file as the older Node accounts service ([#135](https://github.com/Bishop-V/Wayline/pull/135)).
- The `routing` module: street routes and travel time areas through Valhalla ([#138](https://github.com/Bishop-V/Wayline/pull/138)).
- The `search` module: `/search`, `/search/suggest` and `/reverse` from the server's own index, with categories and searching by kind of place, falling back to Photon outside it ([#141](https://github.com/Bishop-V/Wayline/pull/141), [#142](https://github.com/Bishop-V/Wayline/pull/142), [#143](https://github.com/Bishop-V/Wayline/pull/143)).
- The `places` module: place and area pages at `GET /places/{id}` and `GET /areas/{id}`, read from the place store the data build writes ([#150](https://github.com/Bishop-V/Wayline/pull/150)).
- `wayline-build`, which builds the place store, administrative areas, addresses and the search index from OpenStreetMap ([#137](https://github.com/Bishop-V/Wayline/pull/137), [#140](https://github.com/Bishop-V/Wayline/pull/140), [#141](https://github.com/Bishop-V/Wayline/pull/141), [#147](https://github.com/Bishop-V/Wayline/pull/147)).
- Ways to run it: a container image with a compose file that puts Caddy in front, a systemd unit for a plain Linux server, and a Nix package with a NixOS module ([#130](https://github.com/Bishop-V/Wayline/pull/130), [#134](https://github.com/Bishop-V/Wayline/pull/134)).
- Releases: a container image for x86-64 and ARM at `ghcr.io/bishop-v/wayline`, static Linux downloads with checksums, and this changelog.
- The accounts database carries a schema version, and the server applies new database changes when it starts.

### API

- `v1`, as described in `server/openapi.json`.
