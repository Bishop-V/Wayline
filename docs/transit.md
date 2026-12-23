# Transit

Transit trips and departure boards come from the Wayline server's `transit` module ([its README](../server/crates/wayline-transit/README.md)), which asks [MOTIS](https://github.com/motis-project/motis) on the same host, using the timetables of the region in `config/region.json`. It can also ask [Transitous](https://transitous.org/) for trips the local timetables can't answer.

## Turning it on

Run MOTIS (`npm run routing`, or the service that serves the `transit` stage of `wayline data sync`), then switch the module on in `wayline.toml`:

```toml
[modules.transit]
enabled = true
mode = "local"
motis_url = "http://127.0.0.1:8097"
contact = "https://maps.example.org/"
```

`npm run dev` and `npm start` pass `/api/wayline/` to a `wayline serve` on `127.0.0.1:8100` (`WAYLINE_SERVER`), so start one with this section to see trips and boards while you work on the web app. Without the module the rest of the app works, and Transit and departure boards say they're unavailable.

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

**Time zones.** Each stop carries its own time zone. The web app shows a trip on the clock where it starts, and when a stop or the destination is on another clock it shows that stop's own time with the zone's name ("09:31 GMT – 12:57 CET").

## Hosting Transitous data yourself

To plan trips across North America without depending on the public Transitous API, run your own MOTIS with the feeds Transitous has already cleaned up. Transitous publishes its processed GTFS files at <https://api.transitous.org/gtfs/> and lists every feed, with its licence, in the [`feeds` folder](https://github.com/public-transport/transitous/tree/main/feeds) of its repository (`ca.json` and `us-*.json` for North America). Its [local instance guide](https://transitous.org/doc/) generates a MOTIS configuration for the feeds you download. Import it with a matching OpenStreetMap extract, serve it at the address in `motis_url`, and keep `mode = "local"`. Keep each feed's attribution visible, as the Transitous sources page does. A continent-wide import needs far more memory and disk than a single region's graph, so try one province or state first.

## Departures and live vehicles

Station departure boards use the MOTIS on the server's own host, in every mode. `GET /api/wayline/v1/transit/departures` answers one board for a station with several stops, or for the stops around a position. The server groups the lines that stop there by kind of service, using each departure's transit mode (or its GTFS `route_type`) and each line's own `route_color` and `route_text_color` from the feed, and gives the platform from the feed's `platform_code` (MOTIS `track`) when there is one. The page asks for every departure in the next two hours (at least 24), so a line that runs once an hour still shows beside frequent buses, and each kind's tab lists its own next 24. A station with known stop ids gets every kind that serves those stops; a stop found only by position keeps to its own kind so neighbouring stops don't join its board. Feeds without colours or platforms still work: chips fall back to the plain style, or to the `lightRail.lines` colours in `config/region.json`, and rows show no platform.

Run `npm run transit:vehicles` to keep the region's transit vehicle positions (feeds in `transit` in `config/region.json`) and departure-board service alerts up to date. Append `-- --once` to fetch both feeds once.
