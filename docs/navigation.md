# Turn-by-turn navigation

Wayline gives spoken, turn-by-turn guidance for driving, cycling and walking. Street routes come from [Valhalla](https://github.com/valhalla/valhalla), and MOTIS keeps planning transit trips and departure boards. The web app has a working prototype of the guidance, and the Android and iOS apps have their own on the same route format ([Native apps](#native-apps)). They can move to [Ferrostar](https://github.com/stadiamaps/ferrostar) later.

## How it fits together

```mermaid
flowchart LR
  Web[Web app] --> Caddy
  Android[Android app] --> Caddy
  iOS[iOS app] --> Caddy
  Caddy -->|/api/valhalla/route| Valhalla[Valhalla: car, bike, walk]
  Caddy -->|/api/wayline/v1| Server[Wayline server]
  Server -->|routes| Valhalla
  Server --> MOTIS[MOTIS: transit, geocoding]
  Caddy -->|/api/v6/plan, geocode| MOTIS
```

- **One route format for every client.** Wayline asks Valhalla for routes with `format: "osrm"`, `banner_instructions` and `voice_instructions`. That is the response shape Ferrostar parses on Android, iOS and the web, so a move to Ferrostar in the native apps needs no separate API. [Request builder](../src/valhalla.ts)
- **Engine choice per mode.** `config/routing.json` lists the modes Valhalla handles. When the server has no Valhalla service, or Valhalla can't plan a route, the app quietly uses MOTIS as before, and routes from MOTIS show no Start button. [Engine switch](../src/routing.ts), [settings](../config/routing.json)
- **Guidance logic without the page.** Snapping a location to the route, picking the next instruction, deciding when to speak, and spotting a missed turn live in [navigation-core.ts](../src/navigation-core.ts), which has no DOM code and is covered by `npm test`. It follows Ferrostar's rules: an announcement plays once the distance left in a step falls below its `distanceAlongGeometry`, and three location fixes in a row away from the route trigger a new route from where you are.
- **The guidance screen.** [navigation.ts](../src/navigation.ts) watches the device location, shows the next maneuver and arrival time, reads instructions aloud with the browser's speech synthesis, follows your heading on the map, and reroutes through Valhalla. It asks the browser to keep the screen on.

## Routes from the Wayline server

The Wayline server can now plan street routes itself, as its routing module (see [its README](../server/crates/wayline-routing/README.md)). It answers `POST /api/wayline/v1/routes` with Wayline's own route shape, `POST /api/wayline/v1/routes/navigation` with the same OSRM-style answer that Ferrostar reads, and `POST /api/wayline/v1/isochrones` with the areas reachable in a few minutes. It checks only the stops against the area the server covers (not the road segments in between) and keeps no record of where anyone asked to go.

The web app now asks the Wayline server first (`/api/wayline/v1/routes/navigation` and `/api/wayline/v1/isochrones`), and falls back to `/api/valhalla/*` when the routing module isn't running. The phone apps do the same. `/api/valhalla/` is to be removed once no client needs the fallback.

## Using the prototype

1. Plan a driving, cycling or walking route. Routes from Valhalla show a **Start** button on the selected route and in its details.
2. Allow location access. If you start away from the route's starting point, Wayline finds a new route from where you are.
3. Use the sound button to go from all directions to alerts only (such as a new route) to muted, drag the map to look around, and **Re-centre** to follow your position again.

**Report this turn** saves the closest turn, to report after the trip ([how it works](contributions.md#while-travelling)).

To try it on a desktop, add `?simulate=1` to the address. The app then drives along the route at about city speed instead of reading your location. `?simulate=4` runs four times faster.

### Limits of the web prototype

- **Screen lock.** Browsers stop sending locations to a page when the phone locks or the tab goes to the background. Wayline uses the Screen Wake Lock API where the browser supports it, and tells you to keep the screen on where it does not. Background guidance needs the native apps.
- **Voices.** Speech uses the voices installed on the device, so quality and accent vary. iOS only allows speech that starts from a tap, which is why guidance says "Starting route" as soon as you press Start.
- **Units and language.** Instructions are in English with metric distances. Change `units` and `language` in `config/routing.json` to switch, for example to `miles` and `en-US`. The panel still shows kilometres. Speed and speed limits follow the country the road is in, whatever these settings say.
- **No traffic.** Times come from the road network alone.
- **Cycling hill profile.** MOTIS reports elevation for each step, and the cycling elevation chart uses it. Valhalla's tiles are built without elevation for now to save disk, so cycling routes from Valhalla show no chart. Remove `"BIKE"` from `config/routing.json` to keep cycling on MOTIS, or build Valhalla with `build_elevation` when there is room.

### Lanes and speed limits

While driving, the web app, Android and iOS show two things that OpenStreetMap knows about the road. Both come with the route, work in any city, and are left out where nobody has mapped them.

- **Lanes.** From about 400 metres before a turn, the banner draws every lane with its painted arrows (`turn:lanes`) and highlights the ones that lead where the route goes. When only some of them do, the voice adds which, once for each turn, such as "Use the left two lanes". Lanes come from the `lane` components of Valhalla's banner instructions.
- **Speed limit and speed.** The posted limit (`maxspeed`) stands above the bottom bar, with the speed from GPS beside it. The speed turns red above the limit. Units and the shape of the sign follow the country the road is in: Valhalla's `speedLimitUnit` and `speedLimitSign`.

Valhalla has two sources for speeds. Wayline uses `legs[].annotation.maxspeed`, the tagged limit for each stretch of road, which it asks for with the `shape_attributes.speed_limit` filter. `annotation.speed` is the speed Valhalla expects people to drive, which is a guess where a road has no tag, so it is never shown as a limit.

The logic is in [`drive-guidance.ts`](../src/drive-guidance.ts), [`DriveGuidance.kt`](../android/core/src/main/kotlin/io/github/bishop_v/wayline/core/DriveGuidance.kt) and [`DriveGuidance.swift`](../ios/Core/Sources/WaylineCore/DriveGuidance.swift), which share their test cases and one [set of recorded routes](../server/crates/wayline-routing/tests/fixtures/navigation-lanes.json).

### Alerts while driving

In the web app, a line under the next turn warns of what is ahead, with the distance to it. The voice says it once, also when it is set to alerts only.

| Alert | From |
| --- | --- |
| "Speed limit 50 ahead", when it's lower than the one before | The limits that come with the route |
| "Railway crossing ahead" | `railway=level_crossing` |
| "Speed bump ahead", or "Speed bumps ahead" for a row of them | `traffic_calming` that a car goes over: bumps, humps, tables, cushions |
| "School zone ahead" | `hazard=school_zone`. It gives no hours, so the signs say when the zone applies |

- **When.** Far enough ahead to hear it and slow down gently: about 320 m from 100 to 60 km/h, 120 m from 50 to 30, and 420 m at 100 km/h for a crossing, where the driver may have to stop. When the device gives no speed, the road's usual pace stands in for it.
- **Lower limits only when it helps.** There is no alert for someone already driving slower than the new limit, or for a limit that starts right after a turn, where everyone slows down anyway. One further along the new road is said after the turn. Limits that drop again within a few seconds are one alert, for the last of them.
- **Unmapped limits.** A stretch without a limit in OpenStreetMap is skipped. After one with nothing known before it, only a driver above the next limit is warned.
- **Only what is on the route.** A route goes through the very points of the roads it follows, so a crossing or bump counts only when it lies on one of them. That leaves out side roads, the other side of a divided road and roads under a bridge.
- **Once each.** The tracks of one crossing, the bumps along a street and the pieces of one zone are one alert. After a new route, an alert already given isn't said again.
- **No alert isn't an all-clear.** OpenStreetMap doesn't have everything, and the app never says that nothing is ahead.

Crossings, bumps and school zones need the files of the [`road-alerts` stage](data.md) on the server; without them those alerts are left out. The app matches them to the route on the device. It asks the server for whole cells of the map, about 25 km across, as the drive gets there, so this tells the server less than the map tiles do.

**Settings**, **Alerts while driving**, has a switch for each kind. The choices stay on the device. The rules are in [`drive-alerts.ts`](../src/drive-alerts.ts) and [`road-alerts.ts`](../src/road-alerts.ts); the Android and iOS apps don't have them yet.

### Landmarks at turns

In the web app, a turn to the left or right can be named by something visible there: "turn left at the lights", or "turn right at" a fuel station, shop, café or bank on the corner. The banner shows it under the instruction and the voice says it. It works wherever OpenStreetMap has the data.

A wrong cue is worse than none, so the usual wording stays when the landmark isn't clear:

- **Lights** are named only when a signalled junction is within 30 m of the turn and the route passes no other one in the 500 m before it.
- **A place** is named only when a single signed name is within 40 m of the turn and the same name isn't beside the road before it.
- Slight turns, forks, ramps and roundabouts get no landmark, and the voice adds one only to English "turn left" and "turn right" wording.

Lights come from the map detail files the map already loads, and places from the map tiles already on screen, so no route or position is sent anywhere new. Where lights haven't been mapped, a turn can be called "the lights" although an unmapped set comes first. The rules are in [`landmarks.ts`](../src/landmarks.ts); the Android and iOS apps don't have them yet.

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

Android and iOS now ship turn-by-turn guidance for driving, cycling and walking using the same OSRM-shaped route payload (`POST /api/wayline/v1/routes/navigation`, falling back to `POST /api/valhalla/route` when the server's routing module is not enabled).

- **Shared guidance core & adapter boundary:** [`android/core/.../Navigation.kt`](../android/core/src/main/kotlin/io/github/bishop_v/wayline/core/Navigation.kt) and [`ios/Core/.../Navigation.swift`](../ios/Core/Sources/WaylineCore/Navigation.swift) mirror [`src/navigation-core.ts`](../src/navigation-core.ts) with matching types, snapping, banner/voice instruction selection, `VoiceQueue`, off-route detection (three consecutive fixes past 45 m car / 30 m bike / 25 m walk plus fix accuracy up to 60 m), ETA formatting, and `GuidanceSession` state management.
- **Recorded test drive:** Both [`NavigationTest.kt`](../android/core/src/test/kotlin/io/github/bishop_v/wayline/core/NavigationTest.kt) and [`NavigationTests.swift`](../ios/Core/Tests/WaylineCoreTests/NavigationTests.swift) replay the same synthetic multi-step route with a wrong turn that triggers automatic rerouting on the third off-route fix, verifying identical instructions, spoken announcements, sound/overview buttons, and arrival detection on both platforms.
- **Ferrostar integration boundary:** Both apps define a `NavigationEngine` interface/protocol (`start`, `update`, `replaceRoute`, `reset`) implemented by `WaylineNavigationEngine` today so the UI, tests, and route client do not depend directly on a specific navigation SDK. Wrapping Ferrostar behind this adapter avoids pinning conflicting MapLibre versions (`MapLibre 13.8.0` on Android, `6.31.0` on iOS) or adding Swift macro/XCFramework resolution (`swift-syntax`, `MapLibreSwiftUI`) before it can be tested end-to-end with Xcode. To swap in Ferrostar directly later:
  - **Android:** add `com.stadiamaps.ferrostar:core:0.60.0` (and optionally `ui-compose`, `ui-maplibre`, `ui-formatters`) from Maven Central and implement `NavigationEngine`.
  - **iOS:** add `https://github.com/stadiamaps/ferrostar` via Swift Package Manager (`FerrostarCore`) and conform a wrapper class to `NavigationEngine`.
- **Native guidance UI & background operation:**
  - Tapping **Start** on a driving, cycling, or walking route opens the top maneuver banner (arrow icon, distance to turn, primary instruction, optional "Then …" cue, and the lanes when driving), the speed limit and current speed when driving, bottom bar (ETA, remaining duration and distance, sound, overview/follow toggle, and **End**), and camera follow mode tilted along the direction of travel.
  - **Android** runs [`NavigationService`](../android/app/src/main/kotlin/io/github/bishop_v/wayline/navigation/NavigationService.kt) as a `location` foreground service (`FOREGROUND_SERVICE_LOCATION`) with a persistent low-importance notification and an **End** action, and speaks instructions via `TextToSpeech`. The first trip asks to show notifications (Android 13 and later), and swiping the app away ends the trip. Of the phone's location sources, each always replaces its own last fix, and a less precise one takes over only after 5 seconds of silence.
  - **iOS** enables `UIBackgroundModes: location` and `audio` in [`Info.plist`](../ios/App/Info.plist), toggles `allowsBackgroundLocationUpdates` only while guidance is active, and speaks instructions via `AVSpeechSynthesizer`, also on silent, turning other sound down meanwhile.
  - Both keep the screen on until arrival, speak and follow the trip with the screen locked, and use an English voice because the instructions are in English.
  - Both plan again with the trip's own options and only the stops still ahead, and wait 8 seconds between tries. Beside the route, nothing is spoken and progress stands still.
- **Privacy:** location updates are used only during an active trip and sent to the server only to plan or replan the route.

Keep `navigation-core.ts`, `Navigation.kt`, and `Navigation.swift` in step so web and native guidance always agree. [Ferrostar route providers](https://stadiamaps.github.io/ferrostar/route-providers.html), [Valhalla route API](https://valhalla.github.io/valhalla/api/route/api-reference/)

