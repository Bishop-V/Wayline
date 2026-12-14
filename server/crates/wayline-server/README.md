# wayline-server

The program that serves the Wayline API. Layer 3: it wires things together and holds no feature logic. Today it serves `GET /healthz`. The next steps of the [foundation phase](../../../docs/backend/port-plan.md#phase-0-foundation-m) add the settings file, the middleware stack, `/meta`, `/readyz` and the module wiring.

## Endpoints

| Endpoint | What it does |
| --- | --- |
| `GET /healthz` | Answers `ok` while the process can serve requests |

## Where things are

- `main.rs`: arguments, listening and shutting down cleanly on Ctrl-C or SIGTERM
- `lib.rs`: the routes

## Depends on

`wayline-model` and `wayline-kit`. Later, every module crate.

## Settings

`--listen ADDRESS`, default `127.0.0.1:8100`. Replaced by `server.listen` in `wayline.toml` once the settings file arrives.

## Tests

`cargo test -p wayline-server`. Run it with `cargo run -p wayline-server` and try `curl 127.0.0.1:8100/healthz`.

## Common changes

- [Add a module](../../../docs/backend/extending.md#add-a-module) wires the new module in here.
