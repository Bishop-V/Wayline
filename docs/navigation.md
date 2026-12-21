# Turn-by-turn navigation

Wayline gives spoken, turn-by-turn guidance for driving, cycling and walking. Street routes come from [Valhalla](https://github.com/valhalla/valhalla), and MOTIS keeps planning transit trips and departure boards. The web app has a working prototype of the guidance. The Android and iOS apps are meant to use [Ferrostar](https://github.com/stadiamaps/ferrostar) with the same Valhalla service.

## How it fits together

```mermaid
flowchart LR
  Web[Web app] --> Caddy
  Android[Android app, Ferrostar] -.-> Caddy
  iOS[iOS app, Ferrostar] -.-> Caddy
  Caddy -->|/api/valhalla/route| Valhalla[Valhalla: car, bike, walk]
  Caddy -->|/api/v6/plan, stoptimes, geocode| MOTIS[MOTIS: transit, geocoding]
```

- **One route format for every client.** Wayline asks Valhalla for routes with `format: "osrm"`, `banner_instructions` and `voice_instructions`. That is the response shape Ferrostar parses on Android, iOS and the web, so the native apps can point Ferrostar's Valhalla route provider at `/api/valhalla/route` without a separate API. [Request builder](../src/valhalla.ts)
- **Engine choice per mode.** `config/routing.json` lists the modes Valhalla handles. When the server has no Valhalla service, or Valhalla can't plan a route, the app quietly uses MOTIS as before, and routes from MOTIS show no Start button. [Engine switch](../src/routing.ts), [settings](../config/routing.json)
- **Guidance logic without the page.** Snapping a location to the route, picking the next instruction, deciding when to speak, and spotting a missed turn live in [navigation-core.ts](../src/navigation-core.ts), which has no DOM code and is covered by `npm test`. It follows Ferrostar's rules: an announcement plays once the distance left in a step falls below its `distanceAlongGeometry`, and three location fixes in a row away from the route trigger a new route from where you are.
- **The guidance screen.** [navigation.ts](../src/navigation.ts) watches the device location, shows the next maneuver and arrival time, reads instructions aloud with the browser's speech synthesis, follows your heading on the map, and reroutes through Valhalla. It asks the browser to keep the screen on.

## Routes from the Wayline server

The Wayline server can now plan street routes itself, as its routing module (see [its README](../server/crates/wayline-routing/README.md)). It answers `POST /api/wayline/v1/routes` with Wayline's own route shape, `POST /api/wayline/v1/routes/navigation` with the same OSRM-style answer that Ferrostar reads, and `POST /api/wayline/v1/isochrones` with the areas reachable in a few minutes. It checks only the stops against the area the server covers (not the road segments in between) and keeps no record of where anyone asked to go.

The web app now asks the Wayline server first (`/api/wayline/v1/routes/navigation` and `/api/wayline/v1/isochrones`), and falls back to `/api/valhalla/*` when the routing module isn't running. Native apps move next, and `/api/valhalla/` is removed afterwards.

## Using the prototype

1. Plan a driving, cycling or walking route. Routes from Valhalla show a **Start** button on the selected route and in its details.
2. Allow location access. If you start away from the route's starting point, Wayline finds a new route from where you are.
3. Use the speaker button to mute or unmute, drag the map to look around, and **Re-centre** to follow your position again.

To try it on a desktop, add `?simulate=1` to the address. The app then drives along the route at about city speed instead of reading your location. `?simulate=4` runs four times faster.

### Limits of the web prototype

- **Screen lock.** Browsers stop sending locations to a page when the phone locks or the tab goes to the background. Wayline uses the Screen Wake Lock API where the browser supports it, and tells you to keep the screen on where it does not. Background guidance needs the native apps.
- **Voices.** Speech uses the voices installed on the device, so quality and accent vary. iOS only allows speech that starts from a tap, which is why guidance says "Starting route" as soon as you press Start.
- **Units and language.** Instructions are in English with metric distances. Change `units` and `language` in `config/routing.json` to switch, for example to `miles` and `en-US`. The panel still shows kilometres.
- **No lane guidance, speed limits or traffic yet.** Valhalla can return lane and speed-limit data; the screen does not show it yet.
- **Cycling hill profile.** MOTIS reports elevation for each step, and the cycling elevation chart uses it. Valhalla's tiles are built without elevation for now to save disk, so cycling routes from Valhalla show no chart. Remove `"BIKE"` from `config/routing.json` to keep cycling on MOTIS, or build Valhalla with `build_elevation` when there is room.

## Setting up Valhalla on a server

These steps run Valhalla next to MOTIS and Caddy. The settings live in [config/valhalla/compose.yml](../config/valhalla/compose.yml).

**What it needs.** The North America extract from Geofabrik is about 18 GB. Building tiles for it needs memory and time: plan on 16 GB of RAM, several hours, and roughly 60–70 GB of free disk for the extract, the tiles and working space. These are estimates; check the size of `.data/valhalla` after the first build. Lower `VALHALLA_THREADS` if the build is killed for running out of memory.

1. **Try a small extract first.** From the repository root, build Alberta, which takes minutes:

   ```sh
   VALHALLA_PBF_URL=https://download.geofabrik.de/north-america/canada/alberta-latest.osm.pbf \
     docker compose -f config/valhalla/compose.yml up -d
   docker compose -f config/valhalla/compose.yml logs -f
   ```

   When the log says the service is running, check it:

   ```sh
   curl http://127.0.0.1:8002/status
   ```

2. **Reload Caddy** with the updated [Caddyfile](../config/Caddyfile). It forwards `/api/valhalla/route` and `/api/valhalla/status` to `127.0.0.1:8002` and nothing else from Valhalla's API.
3. **Rebuild the web app** with `npm run build` so it includes the Start button. Plan a route on the site, and press Start.
4. **Switch to North America.** Stop the service, move the Alberta tiles out of `.data/valhalla`, and build again with the default extract and a rebuild:

   ```sh
   docker compose -f config/valhalla/compose.yml down
   mv .data/valhalla .data/valhalla-alberta
   VALHALLA_REBUILD=True docker compose -f config/valhalla/compose.yml up -d
   ```

   Once it is serving routes, delete `.data/valhalla-alberta`, and start it without `VALHALLA_REBUILD` from then on so a restart reuses the tiles.
5. **Keep it current.** Rebuild with `VALHALLA_REBUILD=True` every week or two to pick up OpenStreetMap edits. Pin `VALHALLA_IMAGE` to a release tag once a build works, so an image update doesn't change routing unexpectedly.

For local development, run Valhalla the same way and start `npm run dev`. Vite forwards the same paths to `VALHALLA_ORIGIN`, which defaults to `http://127.0.0.1:8002`.

## Native apps

Ferrostar handles location, snapping, rerouting, spoken instructions and the guidance screen on Android and iOS, and keeps working with the screen off. The apps need only the route endpoint above. Keep `navigation-core.ts` in step with Ferrostar's behaviour so the web and native guidance agree. [Ferrostar route providers](https://stadiamaps.github.io/ferrostar/route-providers.html), [Valhalla route API](https://valhalla.github.io/valhalla/api/route/api-reference/)
