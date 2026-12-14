# wayline-kit

Shared plumbing for the server's modules. Layer 1: it may depend only on `wayline-model`, and modules depend on it instead of on each other. It holds no feature logic.

Today it holds the privacy wrapper. The `Module` trait, configuration loading, the shared HTTP client, caches, rate limiting and telemetry arrive in the next steps of the [foundation phase](../../../docs/backend/port-plan.md#phase-0-foundation-m).

## Endpoints

None.

## Where things are

- `lib.rs`: the public list of types
- `private.rs`: `Private<T>`, which prints `[private]` in logs, so search text, coordinates and IDs never reach them

## Depends on

`wayline-model`.

## Settings

None yet.

## Tests

`cargo test -p wayline-kit`

## Common changes

- [Extending the server](../../../docs/backend/extending.md) lists the extension points that will live here.
