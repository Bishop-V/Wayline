# wayline-kit

Shared plumbing for the server's modules. Layer 1: it may depend only on `wayline-model`, and modules depend on it instead of on each other. It holds no feature logic.

## Endpoints

None.

## Where things are

- `lib.rs`: the public list of types
- `module.rs`: the `Module` trait every feature area implements, with `Readiness`, `BackgroundTask`, `Release` and `Shared`
- `settings.rs`: `Settings`, the whole `wayline.toml`, which refuses unknown keys and invalid values; `take_module` gives a module its own section
- `problem.rs`: `ApiProblem`, a catalogue problem as an HTTP response
- `rate_limit.rs`: per-visitor limits over one-minute windows, keyed by a keyed hash that is replaced daily
- `metrics.rs`: request counts and durations by route template and status class, as Prometheus text
- `private.rs`: `Private<T>`, which prints `[private]` in logs, so search text, coordinates and IDs never reach them
- `visitor.rs`: `Visitor`, the address a request came from, which the server puts in every request for modules with limits of their own

## Depends on

`wayline-model`, axum, serde and toml.

## Settings

Defines the `[server]` section. See [`server/config/wayline.example.toml`](../../config/wayline.example.toml).

## Tests

`cargo test -p wayline-kit`

## Common changes

- [Extending the server](../../../docs/backend/extending.md) lists the extension points that live here.
- A new server setting goes in `ServerSettings` with a default, a check in `validate` if it has a range, and a line in the example file.
