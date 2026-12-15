# wayline-model

The types of the Wayline API: request and response bodies, IDs and the error catalogue. Layer 0, so it depends on nothing else in the workspace, does no I/O and holds no logic beyond small constructors. Every other crate and every generated client shares these types.

## Endpoints

None. Modules serve these types.

## Where things are

- `lib.rs`: the public list of types
- `problem.rs`: `Problem`, the RFC 9457 error body every error answer uses, and `ProblemKind`, the catalogue of error types
- `meta.rs`: `Meta`, the answer to `/meta`, and `ReadyReport`, the answer to `/readyz`

## Depends on

Only serde.

## Settings

None.

## Tests

`cargo test -p wayline-model`

## Common changes

- [Add an endpoint](../../../docs/backend/extending.md#add-an-endpoint) adds its request and response types here.
