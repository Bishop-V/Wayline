# wayline-server

The `wayline` program. Layer 4: it reads the settings, builds the modules that are switched on, puts the middleware around them and serves, and runs the data build as `wayline data sync` (from `wayline-build`). It holds no feature logic.

## Endpoints

| Endpoint | What it does |
| --- | --- |
| `GET /healthz` | Answers `ok` while the process can serve requests |
| `GET /readyz` | `200` when every module is ready, `503` with the modules that aren't and why. Requests that arrive together share one check |
| `GET /api/wayline/v1/meta` | Server and API versions, the modules switched on, the limits and the server document |
| `GET /.well-known/wayline-server` | The server document on its own: who runs the server, what it covers and offers, who may use it |
| `GET /api/wayline/v1/openapi.json` | The API's OpenAPI description, the same as `server/openapi.json` |
| `GET /metrics` | Prometheus metrics, on the separate metrics address only |

Every error answer is a problem body from the catalogue in `wayline-model`, with the request id. Every answer carries `x-request-id`, and API answers carry `RateLimit` and `RateLimit-Policy`. Public reads answer any web origin with no credentials, so web apps on other sites can use any Wayline server.

## Where things are

- `main.rs`: the `wayline` command and its arguments, then for `serve`: logging, listening on the API and metrics addresses, background tasks, reloading data on SIGHUP, and stopping cleanly on Ctrl-C or SIGTERM
- `site.rs`: serves the built web app from `[web] root` beside the API, outside the API's middleware: range requests, cache headers, `index.html` for links into the app
- `streets.rs`: the map's street tiles, worked out by `wayline-streets` from the basemap being served
- `cli/`: `wayline init`, which writes a settings file, `wayline data sync`, which builds the data from the `[data]` settings, and `wayline doctor`, which says what to fix before going public
- `lib.rs`: the routes and the middleware stack, in order, and `openapi()`, which lists every path in the OpenAPI description
- `middleware.rs`: request id, logs and metrics, problem bodies, timeout, rate limit, CORS
- `modules.rs`: `build_modules`, where each module crate is added with one line, and which gives modules the server's identity for the `source` of their answers
- `routes.rs`: `/healthz`, `/readyz`, `/meta`, `/.well-known/wayline-server`, `/openapi.json`, `/metrics`, each with its `#[utoipa::path]`
- `logging.rs`: JSON log lines
- `tests/`: behaviour (`server.rs`), the privacy test (`privacy.rs`) and the example settings (`settings.rs`)

## Depends on

`wayline-model` and `wayline-kit`. Later, every module crate.

## Settings

The crate builds one program, `wayline`. `--config PATH` (or `WAYLINE_CONFIG`) names a TOML settings file; without it, `./wayline.toml` is used if it exists, and otherwise every setting is at its default. `wayline serve` (the default) starts the server, and with `[web] root` set also serves the built web app on the same port ([how](../../RUNNING.md#serving-the-web-app-too)), `wayline check` checks the settings and stops, `wayline doctor` also asks the running server which server it is and lists what to fix before going public, `wayline init` writes a short settings file (with `search` and `places` on when it has something to build from), `wayline data sync` builds the search index and place store into a new release folder and points `current` at it ([how](../wayline-build/README.md#data-sync)), and `wayline spec` prints the OpenAPI description. For scripts: `wayline check --quiet` (exit code only) and `--json`, `wayline doctor --json` (add `--strict` to exit 1 on warnings too), `wayline version --json`, `wayline config path` (which settings file is in use), and `wayline completions <bash|zsh|fish|elvish|powershell>`. [`server/RUNNING.md`](../../RUNNING.md) is the guide for people running a server. All settings, with their defaults and meanings, are in [`server/config/wayline.example.toml`](../../config/wayline.example.toml), and a test keeps that file in step with the code. `WAYLINE_LOG` sets the log level (default `info`).

## Tests

`cargo test -p wayline-server`. Run it with `cargo run -p wayline-server` and try `curl 127.0.0.1:8100/api/wayline/v1/meta` and `curl 127.0.0.1:8101/metrics`.

## Common changes

- [Add a module](../../../docs/backend/extending.md#add-a-module): one `modules.add::<…>()` line in `build_modules`.
- A new route gets a `#[utoipa::path]` and a line in `openapi()`; then `cargo xtask spec` and `npm run api:types`. A test fails while `server/openapi.json` is out of date.
- A new middleware goes in `middleware.rs` and in the stack in `lib.rs`, with a test in `tests/server.rs`. Anything it logs goes through the privacy test.
