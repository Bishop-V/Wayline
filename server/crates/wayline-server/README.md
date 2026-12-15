# wayline-server

The program that serves the Wayline API. Layer 3: it reads the settings, builds the modules that are switched on, puts the middleware around them and serves. It holds no feature logic.

## Endpoints

| Endpoint | What it does |
| --- | --- |
| `GET /healthz` | Answers `ok` while the process can serve requests |
| `GET /readyz` | `200` when every module is ready, `503` with the modules that aren't and why |
| `GET /api/wayline/v1/meta` | Server and API versions, the modules switched on and the limits |
| `GET /metrics` | Prometheus metrics, on the separate metrics address only |

Every error answer is a problem body from the catalogue in `wayline-model`, with the request id. Every answer carries `x-request-id`, and API answers carry `RateLimit` and `RateLimit-Policy`.

## Where things are

- `main.rs`: arguments, logging, listening on the API and metrics addresses, background tasks, stopping cleanly on Ctrl-C or SIGTERM
- `lib.rs`: the routes and the middleware stack, in order
- `middleware.rs`: request id, logs and metrics, problem bodies, timeout, rate limit, CORS
- `modules.rs`: `build_modules`, where each module crate is added with one line
- `routes.rs`: `/healthz`, `/readyz`, `/meta`, `/metrics`
- `logging.rs`: JSON log lines
- `tests/`: behaviour (`server.rs`), the privacy test (`privacy.rs`) and the example settings (`settings.rs`)

## Depends on

`wayline-model` and `wayline-kit`. Later, every module crate.

## Settings

`--config PATH` reads a TOML settings file; without it, every setting is at its default. `--check-config` checks the file and stops. All settings, with their defaults and meanings, are in [`server/config/wayline.example.toml`](../../config/wayline.example.toml), and a test keeps that file in step with the code. `WAYLINE_LOG` sets the log level (default `info`).

## Tests

`cargo test -p wayline-server`. Run it with `cargo run -p wayline-server` and try `curl 127.0.0.1:8100/api/wayline/v1/meta` and `curl 127.0.0.1:8101/metrics`.

## Common changes

- [Add a module](../../../docs/backend/extending.md#add-a-module): one `modules.add::<…>()` line in `build_modules`.
- A new middleware goes in `middleware.rs` and in the stack in `lib.rs`, with a test in `tests/server.rs`. Anything it logs goes through the privacy test.
