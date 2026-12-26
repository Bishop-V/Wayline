# wayline-transit

The `transit` module: transit trip planning (with optional Transitous fallback), stop pages, departure boards with lines grouped by kind of service, and trip details. Layer 2: it depends on `wayline-model` and `wayline-kit` only.

## Endpoints

| Endpoint | What it does |
| --- | --- |
| `POST /api/wayline/v1/trips` | Plan transit trips with **Leave now**, **Depart at** or **Arrive by**, returning Wayline's trip model, the answering source (`local` or `transitous`), and per-stop time zones |
| `GET /api/wayline/v1/transit/departures` | One board for a station: every `stop` named (it may repeat, up to 24), or the stops within `radius` metres (100, at most 500) of `lat` and `lon`, optionally of one `kind` of service. A stop that fails doesn't empty the board. `alerts` holds the service alerts about it when the [`live`](../wayline-live/README.md) module reads the agency's |
| `GET /api/wayline/v1/transit/stops?q=` | Stops and stations of the server's own timetables whose names match `q` (nearer `lat` and `lon` first; `lang`; `limit` 10, at most 20), each with its stop `id`, position, kinds of service and areas. Asks the local MOTIS in every mode, so what someone types never goes to Transitous |
| `GET /api/wayline/v1/transit/stops/{id}` | A stop or station with its lines grouped by kind of service |
| `GET /api/wayline/v1/transit/stops/{id}/departures` | Departure board for the next two hours (at least 24 departures), with live estimates, platforms and lines grouped by kind of service |
| `GET /api/wayline/v1/transit/trips/{id}` | One transit trip's legs, stops, times and time zones |

Trip requests name transit modes only, so a plan never turns into a street route. Stop pages and trip details always come from the local MOTIS, in every mode. So does `/transit/departures`, except that in `hybrid` and `transitous` modes a stop the local MOTIS doesn't have is asked of Transitous by its `lat` and `lon` ([stops outside your timetables](../../../docs/transit.md#stops-outside-your-timetables)). The answer then has `answered_by: "transitous"`, or `no_timetable: true` when neither has the stop.

Every answer names this server as its `source` and credits the engines and data sources in `providers`.

## Transitous rules

When `mode` is `hybrid` or `transitous`, requests to Transitous follow its [usage policy](https://transitous.org/api/):

- `local` (default): only the local MOTIS server is queried. No trip details leave the server.
- `hybrid`: local MOTIS is queried first. If it returns no itineraries (or fails), Transitous is queried.
- `transitous`: all transit trip plans go to Transitous.
- Requests send `User-Agent: Wayline/<version> (+<contact>)`, never the visitor's IP address, cookies or headers.
- Departure boards count towards the daily limit, take at most half of it, and have their own hourly allowance per visitor. They're cached for a minute (ten when Transitous has no stop there).
- Daily limit of 700 Transitous trip plans per UTC day by default (`transitous_daily_limit`).
- Per-visitor hourly limit of 30 Transitous trip plans by default (`transitous_client_limit`), tracked in memory using a keyed hash rotated daily.
- At most 4 concurrent requests to Transitous (`transitous_max_concurrent`).
- Responses are cached in memory (up to `cache_entries`, default 500): 1 minute for "Leave now" and 10 minutes for chosen times. Visitors who ask for the same trip at the same moment share one request. Errors are never cached.

## Privacy

- Stop name searches, coordinates, stop IDs, trip IDs and visitor addresses are never logged.
- Trip answers are sent with `Cache-Control: no-store`.
- Upstream calls use `wayline_kit::Upstream`, which strips all visitor headers.

## Settings

`[modules.transit]`, with the defaults in [`config/wayline.example.toml`](../../config/wayline.example.toml): `mode`, `motis_url`, `transitous_url`, `contact`, `transitous_daily_limit`, `transitous_client_limit`, `transitous_max_concurrent`, `cache_entries`, and `[modules.transit.http]`.

## Where things are

- `lib.rs`: the module, its endpoints and its part of the OpenAPI description
- `config.rs`: settings, validation and Transitous `User-Agent` formatting
- `budget.rs`: UTC daily limit, per-visitor hourly limit and concurrency cap
- `engine.rs`: the `TransitEngine` trait, typed MOTIS response models and the `Motis` HTTP adapter
- `convert.rs`: converting MOTIS answers into `wayline-model` types, including per-stop time zones
- `lines.rs`: service kind mapping, contrast-checked line colours, platform labels and line grouping
- `polyline.rs`: converting MOTIS polylines to precision 6
- `gateway.rs`: `local` / `hybrid` / `transitous` planning, caching and budget enforcement
- `tests/`: gateway rules tests and recorded multi-city MOTIS fixture replay tests

## Depends on

`wayline-model`, `wayline-kit`, `axum`, `chrono`, `chrono-tz`, `futures-util`, `serde`, `serde_json`, `tokio`, `url` and `utoipa`.
