# wayline-places

The `places` module: place and area pages. Layer 2. It answers from the place store, the read-only SQLite file `wayline-build` writes as `places.sqlite` in its work folder, so a page needs no call to another service and works the same for any city the build covers. The store's tables and version are defined here, beside the reader, and the build writes them from this crate, so the two can't drift apart. The [port plan](../../../docs/backend/port-plan.md) sets out the rest of phase 4: photos, reviews and moving the apps over.

## Endpoints

Under `/api/wayline/v1/`. Each answer carries `source` and an `attribution` list, and none of them needs an account. Answers may be cached for an hour, since the data changes only with a new build, except a place page that says whether the place is open now, which may be cached for a minute. An id the store doesn't have is a `not-found` problem.

| Endpoint | What it does |
| --- | --- |
| `GET /places/{id}` | One place by the id `/search` gives (`osm:node:123`): `name`, `other_names`, `kind`, `lat` and `lon`, `address`, `areas` (smallest first, each with `id`, `name` and `level`), `contact` (`website`, `phones`, `email`), `opening_hours` as written in OpenStreetMap, `time_zone` (the place's own, found from where it is when the data was built), `open` (whether it is `open`, `closed` or `unknown`, `changes_at` when that next changes, within eight days, and the hours' own `comment`), `wheelchair`, `cuisine`, `religion`, `check_date`, `last_edited`, `wikidata`, and every map tag in `tags`. The tags are OpenStreetMap's own public tags, as the data build read them |
| `GET /places/{id}?at=` | The same page, with `open` worked out for another moment, given as a time with an offset (`2026-12-17T12:00:00Z`). Public holidays aren't counted yet |
| `GET /areas/{id}?outline=` | One country, region, city or neighbourhood (`osm:relation:62422`): `name`, `other_names`, `level` (OpenStreetMap's `admin_level`, 2 for a country), `lat` and `lon`, `wikidata`, `parents` (smallest first) and its `outline` as a GeoJSON `MultiPolygon`. `outline=false` leaves the outline out, since a country's can be large |

Not built yet: `/places/{id}/photos`, `/places/{id}/reviews`, `POST /places/{id}/refresh`, a subtitle and related places.

## Where things are

- `lib.rs`: the `Places` module and its `Module` implementation
- `config.rs`: its section of `wayline.toml`
- `store.rs`: the place store's tables, its version and the reader
- `hours.rs`: whether a place is open at a moment, in its own time zone
- `routes.rs`: handlers and their OpenAPI descriptions
- `tests/api.rs`: the endpoint tests, over a small store written by the test

## Depends on

`wayline-kit` and `wayline-model`, `sqlx` for the store, and `opening-hours`, `chrono` and `chrono-tz` to read opening hours. `wayline-build` depends on this crate for the store's tables.

## Settings

Off unless `wayline.toml` has a `[modules.places]` section. See [`server/config/wayline.example.toml`](../../config/wayline.example.toml).

| Key | Default | Meaning |
| --- | --- | --- |
| `store` | none, needed | The place store (`work/places.sqlite` in the build's work folder). Opened read-only when the server starts, which fails if it is missing or has another version. A new build takes effect when the server restarts |

## Tests

`cargo test -p wayline-places`. The `wayline-build` tests also read a freshly built store through this crate's reader.

## Common changes

- [Add an endpoint](../../../docs/backend/extending.md#add-an-endpoint)
- Changing the store's tables: change `STORE_SCHEMA`, raise `STORE_SCHEMA_VERSION`, and raise the `place-store` stage's version so the next build writes it again
- [Extending the server](../../../docs/backend/extending.md) for the rest
