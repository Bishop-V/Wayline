# API

One versioned HTTP API for every Wayline client. The OpenAPI spec generated from the server's types is the contract: these pages explain it, the spec defines it.

## Contents

- [Rules every endpoint follows](#rules-every-endpoint-follows)
- [Versioning and deprecation](#versioning-and-deprecation)
- [Endpoints](#endpoints)
- [Errors](#errors)
- [Authentication](#authentication)
- [Routing and navigation](#routing-and-navigation)
- [Live updates](#live-updates)
- [Generated clients and docs](#generated-clients-and-docs)

## Rules every endpoint follows

- **Base path.** `/api/wayline/v1/`, under whatever prefix the site lives at (for example `/wayline/api/wayline/v1/`). This doesn't clash with MOTIS's own `/api/v1/` paths while both run.
- **JSON, UTF-8, SI units.** Distances in metres, durations in seconds, times in RFC 3339 with the local offset plus the IANA time zone name. Clients format units and clocks for the person.
- **Coordinates.** `[longitude, latitude]` in GeoJSON bodies, `lat` and `lon` in query strings, `bbox` as `west,south,east,north`. Route shapes use encoded polylines with precision 6.
- **Names.** Paths use plural nouns and kebab-case (`/air-quality`). JSON fields use snake_case. Enums are lowercase strings, and clients treat an unknown value as "other" instead of failing.
- **Stable IDs.** Places use OpenStreetMap IDs (`osm:node:123`, `osm:way:45`, `osm:relation:6`). Transit uses `feed:stop_id` and `feed:trip_id`. A server's own features use `{server-id}:{local-id}`, where the server id is a lower-case domain name with at least one dot (`maps.example.org:room-101`), so ids from many servers never collide and never look like `osm` or `feed`.
- **Language.** `Accept-Language` picks names and instructions where the data has them.
- **Reads are `GET`, actions with bodies are `POST`.** Route and trip requests are `POST` because their bodies are structured and can be long, and so stop lists don't end up in access logs.
- **Paging** uses an opaque `cursor`, never page numbers (no endpoint pages yet).
- **Coverage is explicit.** An answer that depends on regional data says when a place or route is outside coverage, instead of returning nothing.
- **Caching.** Read-only answers send `Cache-Control`; `ETag` and `If-None-Match` are planned, apart from account pictures, which have them. Answers that depend on the visitor's account send `no-store`.
- **Limits** are returned in `RateLimit` and `RateLimit-Policy` headers, and a refusal is `429` with `Retry-After`.
- **Attribution.** Answers carry the sources they used in an `attribution` list, so every client shows the right credits.
- **Source.** Every result, place and layer says which server it came from in a `source` field (`server` id and `name`), so apps can label and merge answers from several servers.
- **Any origin for public reads.** Public, read-only endpoints answer any web origin with no cookies or credentials. From a browser, endpoints that need a sign-in work only on the site that serves the API. The `server.cors.allowed_origins` setting is accepted but has no effect.
- **Every endpoint has an example** (planned): at least one request and response example per operation, taken from tests so they can't go stale.

## Versioning and deprecation

- **The major version is in the path.** `v2` would run beside `v1` until every client has moved.
- **Inside v1, changes are additive only.** New endpoints, new optional parameters and new response fields are fine. Removing or renaming anything, tightening validation, or changing a field's meaning waits for v2. Clients ignore fields they don't know.
- **CI enforces this.** A breaking-change check compares the new spec with the one on `main` and fails the pull request on a breaking change inside v1 ([options](options.md#api-contract-code-first-or-spec-first)).
- **Deprecation is announced in the response.** A deprecated endpoint or field is marked `deprecated` in the spec and sends `Deprecation` and `Sunset` headers with the date, so the apps can warn in debug builds.
- **`GET /meta`** reports the server version, the API versions it serves, the data release, enabled modules and limits, so a client can adapt to a host that has some modules switched off.

## Endpoints

| Area | Endpoint | What it does |
| --- | --- | --- |
| Server | `GET /meta` | Server and API versions, data release, enabled modules, limits, and the server document |
| | `GET /.well-known/wayline-server` | The server document on its own, outside the versioned path: who runs the server, its kind (`region` or `overlay`), coverage, the modules it offers (each with its own coverage when smaller), the credit its timetables ask for, access and privacy promise. [Federation](federation.md) explains how apps use many servers |
| | `GET /openapi.json` | This API's OpenAPI description |
| Search | `GET /search` | Text search (`q`) with optional focus point, `bbox`, category, filters (open now, cuisine, price) and `cursor` |
| | `GET /search/suggest` | Search as you type: places, addresses, categories. Kept small and fast |
| | `GET /search/categories` | Category list with icons and filter options, so every client shows the same chips |
| | `GET /reverse` | What's at a point: nearest address, the place under the pin, its admin areas. `estimated` marks a house number worked out from its neighbours, here and in search |
| Places ([module](../../server/crates/wayline-places/README.md)) | `GET /places/{id}` | Full place details: names, kind, address, hours with "open now", contacts, subtitle, accessibility, "good to know", last checked date, related places |
| | `GET /places/{id}/photos` | Photos with credits and licences |
| | `GET /places/{id}/reviews` | Review summary and list from open review sources |
| | `GET /areas/{id}` | A neighbourhood, city or region with its outline and quick facts |
| | `POST /places/{id}/refresh` | Read a place again after an OpenStreetMap edit, so it shows straight away. Rate limited |
| Routing ([module](../../server/crates/wayline-routing/README.md)) | `POST /routes` | Street routes for one or more modes with stops and options (avoid tolls, highways, ferries, unpaved roads, busy roads, stairs), as Wayline routes |
| | `POST /routes/navigation` | The same request in the OSRM shape with banner and voice instructions, for turn-by-turn guidance |
| | `POST /routes/order` | The quickest order to visit a route's stops in, the start and destination staying put |
| | `POST /isochrones` | Travel time areas |
| Transit | `POST /trips` | Transit plans with **Leave now**, **Depart at** and **Arrive by**, saying which source answered |
| | `GET /transit/stops/{id}` | A stop or station with its lines grouped by kind of service |
| | `GET /transit/stops/{id}/departures` | Departure board, with realtime and platforms where available |
| | `GET /transit/departures` | One board for a station with several stops, or for the stops around a position |
| | `GET /transit/trips/{id}` | One trip's stops and times |
| | `GET /transit/alerts` | Every service alert in force. Departure boards carry their own in `alerts` |
| Live | `GET /live/vehicles` | Vehicle positions in a map view (snapshot) |
| | `GET /live` (WebSocket) | Subscribe to a map view or a stop and receive updates |
| Packs ([module](../../server/crates/wayline-packs/README.md)) | `GET /packs` | The areas people can keep on their device, with sizes and versions |
| | `GET /packs/{id}/manifest` | One pack's outline, and its files with hashes, source dates and attribution |
| | `GET /packs/files/{file}` | One file of a pack, whole or in ranges |
| | `GET /coverage` | The same areas as GeoJSON, with what each offers, versions and source dates |
| Context | `GET /weather`, `GET /air-quality`, `POST /oauth/wikimedia/token` | Cached forecasts and readings for rounded positions, and the Wikimedia sign-in token exchange ([wayline-context](../../server/crates/wayline-context/README.md)) |
| Accounts | `GET/POST/PATCH/DELETE /account`, `POST /account/sessions`, `DELETE /account/sessions/current`, `POST /account/password` | Create account, sign in, sign out, account settings |
| | `POST /account/osm`, `DELETE /account/osm` | Finish OpenStreetMap sign-in, link or unlink |
| | `POST /account/devices`, `GET /account/devices`, `DELETE /account/devices/{id}` | Tokens for native apps, one per device |
| Sync | `GET /sync/changes?since=`, `POST /sync/changes` | Saved places and lists (and Recents only if the person turns sync on) as a change log of items encrypted on the device. Built for saved places and lists, with `GET /account/sync-key` for the key and `/account/sync-privacy` for private sync with a passkey ([accounts](../accounts.md)) |
| Sign-in helpers | `POST /oauth/wikimedia/token` | Finish the Wikimedia sign-in for photo uploads |
| Operations | `GET /healthz`, `GET /readyz` | Liveness and readiness, outside the versioned path |

The first version of each endpoint returns what today's clients already show. Later fields are additions. [The port plan](port-plan.md#every-feature-today-and-where-it-goes) maps each one to the code it replaces.

## Errors

Errors use [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details. The `type` is a stable identifier from one catalogue in `wayline-model`, so the apps can show the right message without reading the text:

```json
{
  "type": "/api/wayline/v1/problems/outside-coverage",
  "title": "Routing isn't available here yet",
  "status": 422,
  "detail": "The destination is outside the areas this server routes in.",
  "coverage": "/api/wayline/v1/coverage"
}
```

The `type` is a path under the API, and the server answers it with a short description of the error, but clients compare the value and never need to load it. The first entries in the catalogue:

| Type | Status | When |
| --- | --- | --- |
| `invalid-request` | 400 | A parameter is missing or out of range. Lists each bad field |
| `not-found` | 404 | No such place, stop, trip, pack or account item, or no such path |
| `method-not-allowed` | 405 | The path exists but not for this method. Sends `Allow` |
| `too-large` | 413 | The request body is over the server's body limit |
| `outside-coverage` | 422 | The request needs data this server doesn't have for that area |
| `no-route` | 422 | The engine found no route between the points |
| `module-disabled` | 404 | This host has switched the module off |
| `rate-limited` | 429 | Too many requests. Sends `Retry-After` |
| `timed-out` | 503 | The whole request took longer than the server's request timeout |
| `upstream-unavailable` | 503 | An engine or upstream service didn't answer in time. Sends `Retry-After` |
| `unauthorized`, `forbidden` | 401, 403 | Account endpoints |
| `conflict` | 409 | The request conflicts with existing state, such as a taken username |
| `internal` | 500 | A bug. The response carries the request id and nothing else |

Adding an error means adding it to the catalogue, which puts it in the spec and the generated clients.

## Authentication

- **Most endpoints need no account.** Search, places, routing, transit, live data, packs and context are open, with per-visitor rate limits.
- **Web** keeps today's session cookie: HttpOnly, Secure, SameSite=Lax, 60 days, only a hash stored, and JSON-only requests so other sites can't post forms to it ([accounts](../accounts.md)).
- **Native apps** get a device token: random, shown once, stored only as a hash, named after the device, revocable from the account page, sent as `Authorization: Bearer`. No JWTs, so a token can be revoked at once. Built: a sign-in to `POST /account/sessions` or `POST /account/osm` with a `device_name` answers with `device_token` and sets no cookie; `GET /account/devices` and `DELETE /account/devices/{id}` list and sign out devices. A token lasts a year without use.
- **OpenStreetMap sign-in** keeps OAuth 2.0 with PKCE. Native apps use an app link as the redirect, and the server finishes the exchange with Wayline's registered client. The OpenStreetMap token goes back to the device and is never stored on the server.

## Routing and navigation

Two shapes, on purpose:

- **`POST /routes` and `POST /trips`** return Wayline's own route and trip model: summary, alternatives, legs, steps, shape, transit legs, warnings and sources. Every client draws directions from this one model, whatever engine produced it.
- **`POST /routes/navigation`** returns the OSRM-shaped route with `banner_instructions` and `voice_instructions` that [navigation](../navigation.md) already asks Valhalla for, because that is what Ferrostar reads on Android, iOS and the web. The server still adds its own checks (coverage, limits, privacy) in front.

## Live updates

`GET /live` upgrades to a WebSocket. A client sends `subscribe` and `unsubscribe` messages for a map view or some stops, and receives the vehicles in the view, or the stops' departure board with its alerts, at once and then whenever they change. Each message replaces the one before it, so a client that misses some is never wrong for long. Messages are JSON with a `type` field and are described in the spec's components (`LiveRequest` and `LiveMessage`), so the generated clients have types for them. Following a single trip can be added the same way. The snapshot endpoints stay for clients that can't hold a socket open, and for the first paint.

## Generated clients and docs

- **Spec:** `server/openapi.json`, generated by `cargo xtask spec` and committed. The server also serves it at `/api/wayline/v1/openapi.json`.
- **Browsable docs** (planned): an API reference page built from the spec.
- **TypeScript:** types generated with [openapi-typescript](https://github.com/openapi-ts/openapi-typescript) into `clients/typescript/` by `npm run api:types`, used by the typed fetch wrapper in `src/server-api.ts`. CI regenerates them and fails if the committed copy differs.
- **Breaking changes:** CI compares a pull request's spec with the target branch's using [oasdiff](https://github.com/oasdiff/oasdiff) and fails on a breaking change inside v1.
- **Kotlin** (planned): generated with [OpenAPI Generator](https://openapi-generator.tech/) (kotlinx.serialization) into `android/core`.
- **Swift** (planned): generated with [Swift OpenAPI Generator](https://github.com/apple/swift-openapi-generator) in the iOS app's build.
- **Check** (planned): `cargo xtask clients` to regenerate all three and compile the Kotlin and Swift output. Today the web CI job runs `npm run api:types` and fails on a difference.
