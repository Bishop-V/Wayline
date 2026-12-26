# Transit

Transit trips and departure boards come from the Wayline server's `transit` module ([its README](../server/crates/wayline-transit/README.md)), which asks [MOTIS](https://github.com/motis-project/motis) on the same host, using the timetables of the region in `config/region.json`. It can also ask [Transitous](https://transitous.org/) for trips the local timetables can't answer, and for departures from stops they don't have.

## Turning it on

Run MOTIS (`npm run routing`, or the service that serves the `transit` stage of `wayline data sync`), then switch the module on in `wayline.toml`:

```toml
[modules.transit]
enabled = true
mode = "local"
motis_url = "http://127.0.0.1:8097"
contact = "https://maps.example.org/"
```

`npm run dev` and `npm run preview` pass `/api/wayline/` to a `wayline serve` on `127.0.0.1:8100` (`WAYLINE_SERVER`), so start one with this section to see trips and boards while you work on the web app. Without the module the rest of the app works, and Transit and departure boards say they're unavailable.

## Trip planning

`POST /api/wayline/v1/trips` plans with **Leave now**, **Depart at** or **Arrive by**. Walking, cycling and driving routes never go through it. `mode` says who plans:

- `local` (default): only the MOTIS on this host. No trip details leave your server.
- `hybrid`: MOTIS first. If it finds no trips, for example because the trip is outside the area it has timetables for, ask [Transitous](https://transitous.org/).
- `transitous`: send every transit plan to Transitous.

Transitous is a community-run, non-commercial service. Its [usage policy](https://transitous.org/api/) asks apps to send a `User-Agent` with a contact, to link to its [data sources](https://transitous.org/sources/), and to talk to its maintainers before sending more than 720 trip plans a day. The server follows that policy:

- Requests carry `Wayline/<version> (+<contact>)`. Set `contact` to your own website or `mailto:` address.
- `transitous_daily_limit` (default 700) caps plans sent each UTC day, and `transitous_client_limit` (default 30) caps plans per visitor each hour. Raise the daily limit only after agreeing a higher one with the Transitous maintainers.
- Identical requests are cached for a minute ("Leave now") or ten minutes (a chosen time), and at most four requests run at once.
- The route panel credits Transitous and links to its sources whenever a trip came from it.
- The directions tabs show every mode's time, so planning a walk, bike or drive also asks for one transit plan once that route is shown. The answer is reused if you then open the Transit tab, so it doesn't add a second plan, and nothing is asked again until an end, the time or the options change (or, for "Leave now", after a minute and a half).
- The server sends route endpoints and times to Transitous, but not the visitor's IP address or browser headers.

**Finding a stop by name.** `GET /api/wayline/v1/transit/stops?q=` answers the stops and stations of your own timetables with the stop IDs departure boards take ([module README](../server/crates/wayline-transit/README.md)). It asks your MOTIS in every mode, never Transitous.

**Time zones.** Each stop carries its own time zone. The web app shows a trip on the clock where it starts, and when a stop or the destination is on another clock it shows that stop's own time with the zone's name ("09:31 GMT – 12:57 CET").

## Hosting Transitous data yourself

To plan trips across North America without depending on the public Transitous API, run your own MOTIS with the feeds Transitous has already cleaned up. Transitous publishes its processed GTFS files at <https://api.transitous.org/gtfs/> and lists every feed, with its licence, in the [`feeds` folder](https://github.com/public-transport/transitous/tree/main/feeds) of its repository (`ca.json` and `us-*.json` for North America). Its [local instance guide](https://transitous.org/doc/) generates a MOTIS configuration for the feeds you download. Import it with a matching OpenStreetMap extract, serve it at the address in `motis_url`, and keep `mode = "local"`. Keep each feed's attribution visible, as the Transitous sources page does. A continent-wide import needs far more memory and disk than a single region's graph, so try one province or state first.

## Clock changes

MOTIS carries its own copy of the time zone rules and reads no other, so when a government changes its clocks, a MOTIS from before puts trips there an hour out. `wayline data sync` asks MOTIS what it makes of noon in each time zone the timetables name. Where that isn't noon by the system's rules, and the zone keeps one whole-hour offset for the 90 days of data, the copy of the timetable MOTIS gets names a fixed-offset zone (`Etc/GMT+6`, say) instead. `wayline doctor` reports what was found. Once MOTIS has the new rules, nothing is changed. A zone that was changed and still moves its clocks during the year can't be corrected this way, and the sync warns about it.

This covers only your own MOTIS. Transitous plans with its own rules, and its answers give each time as an instant with the zone's name, not the offset it used, so Wayline can't tell a wrong time from a right one and shows what it's given.

## Departures

Station departure boards use the MOTIS on the server's own host first. `GET /api/wayline/v1/transit/departures` answers one board for a station with several stops, or for the stops around a position. The server groups the lines that stop there by kind of service, using each departure's transit mode (or its GTFS `route_type`) and each line's own `route_color` and `route_text_color` from the feed, and gives the platform from the feed's `platform_code` (MOTIS `track`) when there is one. The page asks for every departure in the next two hours (at least 24), so a line that runs once an hour still shows beside frequent buses, and each kind's tab lists its own next 24. A station with known stop ids gets every kind that serves those stops; a stop found only by position keeps to its own kind so neighbouring stops don't join its board. Feeds without colours or platforms still work: chips fall back to the plain style, or to the `lightRail.lines` colours in `config/region.json`, and rows show no platform. An open board drops departures as they leave and reads the times again every minute, or every five minutes when they come from Transitous, to keep within its limits.

### Stops outside your timetables

In `hybrid` and `transitous` modes, a board for a stop the server's own MOTIS doesn't have asks Transitous for what leaves within `radius` metres (100 by default) of the stop's position. In `local` mode Transitous is never asked. A stop your timetables have stays with them, even when nothing is coming.

- Only the position, time window and kind of service go to Transitous. Stop ids aren't sent, because they belong to a timetable feed and may mean another stop there. Nothing about the visitor is sent.
- The board needs the position as well as any `stop` ids. The web app sends both; the Android and iOS apps don't yet send a position beside stop ids.
- Answers are kept for a minute, and "no timetable here" for ten, and shared between visitors.
- Board lookups count towards `transitous_daily_limit` and use at most half of it, so trips keep the rest. Each visitor's hourly `transitous_client_limit` is counted separately for boards and for trips.
- The board credits Transitous and links to its sources.
- With no timetable from either source the board says "Wayline has no timetable for this stop." If Transitous fails or a limit is reached, it says departures are unavailable.
- Live updates over `/live` cover only the server's own stops.

## Station exits

When a trip ends with a walk from a train, tram or metro, its details say which exit to take, such as "Leave the station by exit B4". The transit engine's walking legs carry no exit, so the web app matches the walking path against the station entrances in the map detail files (`railway=subway_entrance` and `train_station_entrance` with a `ref` or `name`). It works in any city where they're mapped.

Nothing is said unless the path goes through exactly one of them, within 400 m of where the walk starts. That leaves out stations whose entrances aren't joined to the footways the engine walks on. Matching happens in the browser, on files from this site, so nothing about the trip is sent anywhere new. The rules are in [`station-exit.ts`](../src/station-exit.ts); the phone apps don't have this yet.

## Live vehicles and service alerts

The server's `live` module ([its README](../server/crates/wayline-live/README.md)) reads GTFS-Realtime feeds from any number of agencies. Most agencies that publish a GTFS timetable list the live feeds beside it. Add one section per agency to `wayline.toml`:

```toml
[modules.live]
enabled = true

[modules.live.feeds.city-bus]                         # the timetable's name in [data.transit.feeds]
name = "City Transit"                                 # credited beside the vehicles
website = "https://transit.example.org/open-data"
vehicles = "https://transit.example.org/vehicles.pb"  # leave out what the agency doesn't have
alerts = "https://transit.example.org/alerts.pb"
area = [-1.6, 50.1, -1.1, 50.6]                       # optional: west, south, east, north
```

- **The name has to match.** MOTIS starts every stop, route and trip ID with the timetable's name, so alerts reach the right departures only when the section has that name.
- **Line numbers and destinations** come from the feed, or from the timetable `wayline data sync` downloaded under the same name when the feed sends only a trip ID ([what a vehicle carries](../server/crates/wayline-live/README.md#what-a-vehicle-carries)).
- **Vehicles** show with **Layers → Transit → Live vehicles**, which appears in the web app once the module is on. They're drawn as seen from above, turned to the direction the feed gives: a bus, or a train for a rail kind (a vehicle with no direction, or of another kind such as a ferry, is a dot). They show from zoom 13, trains from 12.5; further out the app asks for nothing and the legend says to zoom in. Picking a vehicle, or a departure on a board, draws its trip's route and lists the stops. The app holds a WebSocket open (`GET /api/wayline/v1/live`) and gets each new report as soon as the server has read it, a few seconds after the agency publishes it. Where a WebSocket can't get through, it asks for `GET /api/wayline/v1/live/vehicles` every 10 seconds instead.
- **Vehicle feeds are read only while someone is watching**, just before the agency's next report is due. With `area` set, only people looking at that area count.
- **Picking a vehicle** (hover for its line and destination; click, tap or choose it from the legend's list) draws its whole route, zoomed to fit, with its stops and times in the panel, and follows the vehicle along it until the page is closed. The picked vehicle stays drawn and ringed at any zoom, though the others are hidden that far out. This needs the server to know the vehicle's timetabled trip; without it the page says the route can't be shown.
- **Old positions are never shown as live.** After 90 seconds without a new report (`stale_after_secs`) a feed's vehicles disappear and the map says so.
- **Alerts** are read every minute and sit on top of the departure boards they are about. They come with the board (`alerts` in `/transit/departures`), in every app.
- Some agencies add a version to their route IDs, such as `201-20724`, that differs between the timetable and the live feeds. Set `versioned_route_ids = true` for those.
- An agency learns only that this server reads its feed. No visitor's address, position or headers are sent on.
