# Transit

Wayline plans transit trips and shows departure boards with [MOTIS](https://github.com/motis-project/motis), using the timetables of the region in `config/region.json`. A small gateway can also ask [Transitous](https://transitous.org/) for trips the local timetables can't answer.

## Trip planning

Transit trip plans go through a small gateway that chooses where each plan comes from. Walking, cycling, and driving routes always use the local MOTIS service. Set `WAYLINE_TRANSIT` before you run `npm run dev`, `npm start`, or `npm run transit:gateway`:

- `local` (default): use only the local MOTIS service. No trip details leave your server.
- `hybrid`: ask the local MOTIS service first. If it finds no trips, for example because the trip is outside the area it has timetables for, ask [Transitous](https://transitous.org/).
- `transitous`: send every transit plan to Transitous.

Transitous is a community-run, non-commercial service. Its [usage policy](https://transitous.org/api/) asks apps to send a `User-Agent` with a contact, to link to its [data sources](https://transitous.org/sources/), and to talk to its maintainers before sending more than 720 trip plans a day. The gateway follows that policy:

- Requests carry `Wayline/<version> (+<contact>)`. Set `WAYLINE_CONTACT` to your own website or `mailto:` address and `WAYLINE_VERSION` to your release.
- `TRANSITOUS_DAILY_LIMIT` (default 700) caps plans sent each UTC day, and `TRANSITOUS_CLIENT_LIMIT` (default 30) caps plans per visitor each hour. Raise the daily limit only after agreeing a higher one with the Transitous maintainers.
- Identical requests are cached for a minute ("Leave now") or ten minutes (a chosen time), and at most four requests run at once.
- The route panel credits Transitous and links to its sources whenever a trip came from it.
- The directions tabs show every mode's time, so planning a walk, bike or drive also asks for one transit plan once that route is shown. The answer is reused if you then open the Transit tab, so it doesn't add a second plan, and nothing is asked again until an end, the time or the options change (or, for "Leave now", after a minute and a half).
- The gateway sends route endpoints and times to Transitous, but not the visitor's IP address or browser headers.

In development and `npm start`, Vite runs the gateway for you. Behind Caddy, trip plans go straight to MOTIS by default, so no gateway is needed. To use Transitous there, run `npm run transit:gateway` beside MOTIS with `WAYLINE_TRANSIT=hybrid`; it listens on `127.0.0.1:8098` (`TRANSIT_GATEWAY_PORT`). Then send `/api/v6/plan` to it with the commented block in [config/Caddyfile](../config/Caddyfile). Use `TRANSITOUS_ORIGIN` to point at another MOTIS server with the same API, and `MOTIS_ORIGIN` for the local one. The server steps are in [Adding Transitous later](#using-transitous-behind-caddy).

### Using Transitous behind Caddy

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

Other settings are in [Trip planning](#trip-planning).

## Hosting Transitous data yourself

To plan trips across North America without depending on the public Transitous API, run your own MOTIS with the feeds Transitous has already cleaned up. Transitous publishes its processed GTFS files at <https://api.transitous.org/gtfs/> and lists every feed, with its licence, in the [`feeds` folder](https://github.com/public-transport/transitous/tree/main/feeds) of its repository (`ca.json` and `us-*.json` for North America). Its [local instance guide](https://transitous.org/doc/) generates a MOTIS configuration for the feeds you download. Import it with a matching OpenStreetMap extract, serve it on the port in `MOTIS_ORIGIN`, and set `WAYLINE_TRANSIT=local`. Keep each feed's attribution visible, as the Transitous sources page does. A continent-wide import needs far more memory and disk than a single region's graph, so try one province or state first.

## Departures and live vehicles

Station departure boards use the local MOTIS service. A station page groups the lines that stop there by kind of service, using each departure's transit mode (or its GTFS `route_type`) and each line's own `route_color` and `route_text_color` from the feed, and the board shows the platform from the feed's `platform_code` (MOTIS `track`) when there is one. The page asks for every departure in the next two hours (at least 24), so a line that runs once an hour still shows beside frequent buses, and each kind's tab lists its own next 24. A station with known stop ids gets every kind that serves those stops; a stop found only by position keeps to its own kind so neighbouring stops don't join its board. Feeds without colours or platforms still work: chips fall back to the plain style, or to the `lightRail.lines` colours in `config/region.json`, and rows show no platform. Run `npm run transit:vehicles` to keep the region's transit vehicle positions (feeds in `transit` in `config/region.json`) and departure-board service alerts up to date. Append `-- --once` to fetch both feeds once.

## Wayline server transit API

The Rust server exposes the same transit planning and station board capabilities under `/api/wayline/v1/` (see `server/crates/wayline-transit/README.md`):

- `POST /api/wayline/v1/trips` — plans trips with **Leave now**, **Depart at** or **Arrive by**, returning Wayline's trip model, the answering source (`local` or `transitous`), precision-6 polylines, and per-stop IANA time zones (trips crossing zones report both).
- `GET /api/wayline/v1/transit/stops/{id}` — stop details with lines grouped by kind of service on the server.
- `GET /api/wayline/v1/transit/stops/{id}/departures` — upcoming departures with live estimates, platform labels/changes and lines grouped by kind of service.
- `GET /api/wayline/v1/transit/departures` — one board for a station with several stops, or for the stops around a position.
- `GET /api/wayline/v1/transit/trips/{id}` — a single trip's legs, intermediate stops, times and time zones.

The module enforces the same Transitous rules as `scripts/transit-gateway.mjs` (`local` / `hybrid` / `transitous` modes, contact `User-Agent`, daily limit defaulting to 700, per-visitor hourly limit, caching, max 4 concurrent requests, and never forwarding visitor IP or headers). The existing `/api/v6/*` routes and `scripts/transit-gateway.mjs` remain available until clients move over.
