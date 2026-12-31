# wayline-places

The `places` module: place and area pages. Layer 2. It answers from the place store, the read-only SQLite file `wayline-build` writes as `places.sqlite` in its work folder, so a page needs no call to another service and works the same for any city the build covers. The store's tables and version are defined here, beside the reader, and the build writes them from this crate, so the two can't drift apart. Photos come from Wikimedia Commons and reviews from Mangrove. The [port plan](../../../docs/backend/port-plan.md) sets out the rest of phase 4: moving the apps over.

## Endpoints

Under `/api/wayline/v1/`. Each answer carries `source` and an `attribution` list, and none of them needs an account. Answers may be cached for an hour, since the data changes only with a new build and photo lists are kept for hours anyway, except a place page that says whether the place is open now, which may be cached for a minute, and reviews, for 15 minutes. An id the store doesn't have is a `not-found` problem.

| Endpoint | What it does |
| --- | --- |
| `GET /places?bbox=` | The places inside a box (`west,south,east,north`, at most 2 degrees on each side), nearest its middle first: each with `id`, `name`, `kind`, `lat` and `lon`, and `opening_hours`, `cuisine` and `wikidata` when it has them, for a map or a list to show and filter. `kind=cafe,restaurant` keeps only those kinds; `limit` is 1 to 500 (200 when missing), and `more` says whether the box held others |
| `GET /places/{id}` | One place by the id `/search` gives (`osm:node:123`): `name`, `other_names`, `kind`, `lat` and `lon`, `address`, `areas` (smallest first, each with `id`, `name` and `level`), `contact` (`website`, `phones`, `email`), `opening_hours` as written in OpenStreetMap, `time_zone` (the place's own, found from where it is when the data was built), `open` (whether it is `open`, `closed` or `unknown`, `changes_at` when that next changes, within eight days, and the hours' own `comment`), `wheelchair`, `cuisine`, `religion`, `check_date`, `last_edited`, `wikidata`, and every map tag in `tags`. The tags are OpenStreetMap's own public tags, as the data build read them |
| `GET /places/{id}?at=` | The same page, with `open` worked out for another moment, given as a time with an offset (`2026-12-17T12:00:00Z`). Public holidays aren't counted yet |
| `GET /places/{id}/photos` | Up to 24 freely licensed photos of the place from Wikimedia Commons, its main image first: each with `url` (about 960 pixels wide, on Wikimedia's image host), `page` on Commons, `author`, `license`, `license_url` and `taken`. They're found through the place's Wikidata item (its main image, its Commons category and files that depict it) and its `wikimedia_commons` tag. A photo is kept only under CC0, CC BY, CC BY-SA or a public-domain mark, and only with an author when its licence asks for credit. A named area (a country, region, city, neighbourhood and the like) shows photographs only: JPEG files that aren't named as a chart, diagram, map, flag, logo, emblem or coat of arms. A place with no such link gets an empty list. Wikimedia being down is an `upstream-unavailable` problem |
| `GET /places/{id}/reviews` | The place's reviews from [Mangrove](https://mangrove.reviews/), newest first: each with `signature`, `rating` (0 to 100), `opinion`, `nickname`, `issued`, `license` and `url` on Mangrove. `summary` gives the `average` in stars, the `count` of ratings and the count for each number of `stars`. Mangrove reviews points on the map, so the reviews kept are those that name the place's OpenStreetMap object, or that have its name within 50 metres. Only CC BY 4.0, CC BY-SA 4.0 and CC BY-SA 3.0 reviews are kept, and generated ones are left out. `write_url` opens Mangrove's page to write one. Mangrove being down is an `upstream-unavailable` problem |
| `POST /places/{id}/refresh` | Reads the place again from OpenStreetMap and answers with the page as it is now, so an edit shows straight away. From then on `/places` and `/places/{id}` give the new details too, until a data build has a later edit or the server restarts; search keeps the older name and address until that build. Areas, time zone and the middle of a building or park stay as they were built. A visitor can refresh 20 places a minute, and one place is read at most once every 3 seconds. A place that was deleted or lost its name is `not-found`, and OpenStreetMap being down is an `upstream-unavailable` problem |
| `GET /areas/{id}?outline=` | One country, region, city or neighbourhood (`osm:relation:62422`): `name`, `other_names`, `level` (OpenStreetMap's `admin_level`, 2 for a country), `lat` and `lon`, `wikidata`, `parents` (smallest first) and its `outline` as a GeoJSON `MultiPolygon`. `outline=false` leaves the outline out, since a country's can be large |

Not built yet: writing reviews from the server (apps sign and send them to Mangrove themselves), a subtitle and related places.

## Beyond the place store

The store holds what one data build covers, often a city, while the basemap usually reaches much further. `GET /places` also lists the places of [the basemap](../wayline-basemap/README.md) inside the box that the store has no record of, matched by id, so nothing is listed twice and the store stays the source wherever it has a place. Those carry `id`, `name`, `kind`, `lat`, `lon` and sometimes `cuisine`. One list reads at most 1,000 tiles from the middle of the box outwards, and says `partial: true` when the box held more. The server document's `places` coverage includes the basemap's box. A map cut across the 180th meridian, as North America's is, states a box all round the world, so boxes round the columns it has tiles in are listed instead.

A place listed this way, or found by `search`, can be opened by its id until the server restarts, unless OpenStreetMap says it was deleted. It is read from OpenStreetMap, as a refresh is, at most 30 such places a minute across all visitors; past that, when OpenStreetMap can't be reached, or when it gives a kind the place data doesn't hold, it is only what the map says, cached for a minute.

## Privacy

Photo, review and refresh lookups ask Wikimedia, Mangrove and OpenStreetMap about a place, never about a visitor: they carry Wayline's `User-Agent` and nothing else of the request, and a list is shared by everyone who opens that place.

## Where things are

- `lib.rs`: the `Places` module and its `Module` implementation
- `config.rs`: its section of `wayline.toml`
- `store.rs`: the place store's tables, its version and the reader
- `hours.rs`: whether a place is open at a moment, in its own time zone
- `photos.rs`: finding a place's photos on Wikimedia Commons, and the list kept for each place
- `tags.rs`: what a place's OpenStreetMap tags say about it, shared with the data build
- `refresh.rs`: reading a place again from OpenStreetMap after an edit, and what is kept of it
- `reviews.rs`: finding a place's reviews on Mangrove, and summing up their ratings
- `routes.rs`: handlers and their OpenAPI descriptions
- `map.rs`: the places the basemap adds
- `tests/api.rs`: the endpoint tests, over a small store written by the test

## Depends on

`wayline-basemap`, `wayline-kit` (its shared HTTP client, cache and rate limit for the Wikimedia, Mangrove and OpenStreetMap calls) and `wayline-model`, `sqlx` for the store, `url` for query strings, and `opening-hours`, `chrono` and `jiff` to read opening hours. `wayline-build` depends on this crate for the store's tables and the tag rules.

## Settings

Off unless `wayline.toml` has a `[modules.places]` section. See [`server/config/wayline.example.toml`](../../config/wayline.example.toml).

| Key | Default | Meaning |
| --- | --- | --- |
| `store` | none, needed | The place store (`work/places.sqlite` in the build's work folder). Opened read-only when the server starts, which fails if it is missing or has another version. A new build takes effect after SIGHUP |
| `basemap` | the data release's | A basemap archive to list places from where the store has none. Empty takes the one `data sync` put beside the store; `off` reads none |
| `wikidata_url` | `https://www.wikidata.org/w/api.php` | Wikidata's Action API, or a mirror of it |
| `commons_url` | `https://commons.wikimedia.org/w/api.php` | Wikimedia Commons' Action API, or a mirror of it |
| `mangrove_url` | `https://api.mangrove.reviews/reviews` | Mangrove's reviews address, or a mirror of it |
| `osm_api` | `https://api.openstreetmap.org` | OpenStreetMap's API, asked for one place at a time after someone edits it |
| `cache_entries` | 10000 | The most places whose photo lists, and separately review lists and refreshed places, are kept. A photo list is kept for six hours, an empty one for an hour, and one where a lookup failed for five minutes. A review list is kept for 15 minutes, and a refreshed place for 14 days or until a data build has a later edit |
| `http` | the usual limits | The `[modules.places.http]` limits, which apply to Wikidata, Commons, Mangrove and OpenStreetMap separately |

## Tests

`cargo test -p wayline-places`. The `wayline-build` tests also read a freshly built store through this crate's reader.

## Common changes

- [Add an endpoint](../../../docs/backend/extending.md#add-an-endpoint)
- Changing the store's tables: change `STORE_SCHEMA`, raise `STORE_SCHEMA_VERSION`, and raise the `place-store` stage's version so the next build writes it again
- [Extending the server](../../../docs/backend/extending.md) for the rest
