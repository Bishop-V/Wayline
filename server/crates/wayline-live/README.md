# wayline-live

The `live` module: live transit vehicles and service alerts from any number of agencies' GTFS-Realtime feeds, as snapshots and over a WebSocket. Layer 2: it depends on `wayline-model` and `wayline-kit` only.

## Endpoints

| Endpoint | What it does |
| --- | --- |
| `GET /api/wayline/v1/live/vehicles?bbox=` | The vehicles with a recent position inside `west,south,east,north`, and how fresh each feed is |
| `GET /api/wayline/v1/live` | A WebSocket: follow a map view or some stops, and get the vehicles or the departure board at once and then whenever they change |
| `GET /api/wayline/v1/transit/alerts` | Every service alert in force |

Departure boards from the [`transit`](../wayline-transit/README.md) module carry the alerts about their own stops and departures.

## What a vehicle carries

Many feeds send little more than a trip ID and a position. On a server whose `wayline data sync` builds the transit planner (`data.transit`), each vehicle is also matched to the timetable the sync downloaded under the feed's name, and gets:

| Field | Where it comes from |
| --- | --- |
| `route_id`, `line_name` | The trip's route, when the feed names none. The line's short name, when it is at most 5 characters |
| `mode` | The route's type: `bus`, `light-rail`, `rail` and the other transit modes |
| `headsign` | The trip's destination |
| `timetable_trip_id` | The ID `GET /transit/trips/{id}` takes: the service day and first departure in front of the feed's name and trip ID, from the feed's `start_date` and `start_time` when it sends them |
| `bearing` | The feed's own, else the direction of the trip's shape where the vehicle is (within 200 m; where the shape runs back along itself, the piece that agrees with the vehicle's movement), else of its last move of 20 m or more |

A trip the timetable doesn't know has only what the feed sends, and so does every vehicle on a server that doesn't build the planner's data. A timetable is read when a feed is first watched and again only after a sync replaces it.

## The live connection

Messages are JSON text. The client sends `LiveRequest` and gets `LiveMessage`, both in the API description:

```json
{"type": "subscribe", "id": "map", "view": [-9.3, 38.6, -9.0, 38.9]}
{"type": "subscribe", "id": "stop", "stops": ["city-bus_1234"]}
{"type": "unsubscribe", "id": "stop"}
```

- Subscribing again with the same `id` replaces what it followed, so a moving map sends its new view.
- Each message is complete and replaces the one before it. A client too slow to take every report gets the newest one next. Nothing is sent when nothing changed.
- A `departures` message holds the same board as `GET /transit/departures`, asked for again every 20 seconds. It needs the `transit` module.
- One connection follows up to 8 things. The server pings every 30 seconds and closes a connection that has been silent for 75.

## How feeds are read

- **Vehicles** only while someone is watching: an open connection whose view touches the feed, or a snapshot request in the last minute. Agencies publish at a steady pace, so after each new report the next look comes just before the next one is due, then every `vehicle_poll_secs` until it arrives. A feed that stops changing is asked less often, down to once a minute.
- **Alerts** every `alert_poll_secs`, whether or not anyone is looking, so a departure board never waits for one.
- Requests carry `If-None-Match` and `If-Modified-Since`, so an unchanged feed isn't sent again.
- A feed may redirect to another host, as open data sites do with file storage: up to five times, from https to https and never to a private address. The log says when a redirect was refused.
- **Stale means not live.** A feed whose last report is `stale_after_secs` old is marked `stale` and its vehicles are left out; so is a single vehicle that hasn't moved its timestamp. A vehicle's time more than a year before the feed's own time can't be its age, so the feed's time is used instead, and the log says so once for each feed. A feed with no time of its own has nothing to use instead, so such vehicles stay out, with the same warning. Alerts are dropped when their feed hasn't answered for 10 minutes.
- A feed that is down is logged once and doesn't make the server unready.
- Alert text is cut down to plain lines: agencies often paste HTML into it. English is used where there is a choice, then the text without a language, then the first.

## Privacy

- An agency sees this server's address and `User-Agent: Wayline/<version>`, and nothing of any visitor.
- Views, stops and visitor addresses are never logged. Addresses are counted in memory only while a connection is open, for `max_connections_per_visitor`.
- Licence plates and vehicle labels in the feeds are not read.

## Settings

`[modules.live]`, with the defaults in [`config/wayline.example.toml`](../../config/wayline.example.toml): `vehicle_poll_secs`, `alert_poll_secs`, `stale_after_secs`, `max_vehicles`, `max_connections`, `max_connections_per_visitor`, `[modules.live.http]`, and one `[modules.live.feeds.<name>]` section per agency with `name`, `website`, `licence`, `vehicles`, `alerts`, `area` and `versioned_route_ids`. The section's name has to be the timetable's name in MOTIS.

## Where things are

- `lib.rs`: the module, its endpoints and its part of the OpenAPI description
- `config.rs`: settings and validation
- `gtfs.rs`: the GTFS-Realtime messages it reads, written out so nothing needs `protoc`
- `feed.rs`: one agency: when to look, the newest report, and what is fresh
- `timetable.rs`: what the agency's GTFS timetable says about a trip
- `alerts.rs`: alert text, and which alerts a board gets
- `socket.rs`: the live connection
- `tests/`: made-up agencies served over HTTP, and a feed encoded by the official JavaScript bindings

## Depends on

`wayline-model`, `wayline-kit`, `axum` (with `ws`), `chrono`, `chrono-tz`, `csv`, `prost`, `serde`, `serde_json`, `tokio`, `tracing`, `utoipa` and `zip`.
