# wayline-routing

The `routing` module: street routes for driving, cycling and walking, the same routes for turn-by-turn guidance, and travel time areas. Layer 2: it depends on `wayline-model` and `wayline-kit` only.

## Endpoints

| Endpoint | What it does |
| --- | --- |
| `POST /api/wayline/v1/routes` | Routes from the start through any stops to the destination, as Wayline's own route model: distance, time, line, legs and steps |
| `POST /api/wayline/v1/routes/navigation` | The same request, answered in the OSRM shape with banner and voice instructions, which Ferrostar reads for turn-by-turn guidance |
| `POST /api/wayline/v1/routes/order` | The same request, answered with the quickest order to visit the stops in, the start and destination staying put: `order` holds each position's index in `stops`, such as `[0, 2, 1, 3]` |
| `POST /api/wayline/v1/isochrones` | The area reachable from a place within up to four travel times, as GeoJSON polygons |

A route request gives `mode` (`drive`, `bike` or `walk`), `stops` (2 to 20 `[longitude, latitude]` positions), and optionally `heading`, `preference` (`fastest`, `shortest` for driving, `fewer-hills` for cycling, `accessible` for walking), `avoid` (`tolls`, `highways`, `ferries` and `unpaved` for driving, `busy-roads` for cycling, `stairs` for walking), `alternatives`, `units` (`metric` or `imperial`) and `language`. The full shapes are in the API reference.

`avoid` keeps a route away from something where it can, and never leaves a trip without a route. When a route still has stairs, busy roads or an unpaved road that it was asked to avoid, it lists them in `avoid_unmet`. To know, the module asks Valhalla which ways the route follows (`/trace_attributes`), only when one of those three was asked for. A busy road is a main road by its type in OpenStreetMap, from secondary up, with no bicycle lane; nothing here measures traffic. Stretches under 100 m in all don't count, except stairs. Valhalla only weighs roads by how busy they are, which on real streets seldom moves a ride off one, so when the best ride has a busy stretch the module leaves that stretch out and plans again, up to four times. The way round comes first if it has no busy road left, or less than half as much, and is no more than half as long again; the rides found before follow it. Where Valhalla can't trace a route, such as one over its trace limit, the list is left out.

The order comes from Valhalla's `optimized_route`, which its default settings allow. It works from travel times between each pair of places, so the route planned in that order can, rarely, be no quicker: compare the two routes before changing anything. The limits, the area and the errors are those of a route, but Valhalla holds an order to its matrix limits, which are lower than its route limits (by default 400 km driving and 200 km cycling or walking between any two places), and a trip over them is an `invalid-request`. With fewer than two stops between the ends there is one order, and Valhalla isn't asked.

Every answer names this server as its `source` and credits the engine and the map data in `providers`.

## Area and errors

- Every stop, and the centre of a travel time area, must be inside the area the module routes in: its own `coverage` in `[modules.routing]`, or else the server's `server.identity.coverage`. With neither, it routes anywhere its engine can. A place outside gets an `outside-coverage` problem naming which stop, and the engine isn't asked.
- When the engine finds no route, or a stop is too far from any road, the answer is a `no-route` problem. An engine that doesn't answer is `upstream-unavailable`. Valhalla's own error text never reaches the app, because it can repeat the request's positions.

## Privacy

- A route request carries the visitor's start and destination, so run the engine yourself, on the same machine or your own network. The engine gets Wayline's `User-Agent` and nothing else of the visitor's.
- Answers are sent with `Cache-Control: no-store`, and positions aren't logged.

## Settings

`[modules.routing]`, with the defaults in [`config/wayline.example.toml`](../../config/wayline.example.toml): `valhalla_url` (your Valhalla server), `language` (for instructions when a request names none), an optional `coverage`, and the usual `[modules.routing.http]` limits for the calls to Valhalla, with a 10 second timeout by default.

## Where things are

- `lib.rs`: the module, its settings, the four endpoints and its part of the OpenAPI description
- `engine.rs`: the `RoutingEngine` trait and the Valhalla adapter, with Valhalla's errors turned into problems
- `avoid.rs`: planning a route and marking what it was asked to avoid and still has
- `request.rs`: checking requests against the limits and the area, and building Valhalla's request bodies
- `convert.rs`: OSRM-shaped routes to Wayline's route model
- `polyline.rs`: encoded polylines with precision 6
- `tests/`: every endpoint against a fake Valhalla answering from `tests/fixtures/`, which follow Valhalla's documented answer formats

## Adding an engine

Implement `RoutingEngine` for it (routes in the OSRM shape, isochrones as GeoJSON features, readiness and credits), then let the settings choose it. The endpoints and the route model stay the same.

## Depends on

`wayline-model`, `wayline-kit`, axum, serde, serde_json and utoipa.
