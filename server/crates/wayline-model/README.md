# wayline-model

The types of the Wayline API: request and response bodies, IDs and the error catalogue. Layer 0, so it depends on nothing else in the workspace, does no I/O and holds no logic beyond small constructors. Every other crate and every generated client shares these types.

## Endpoints

None. Modules serve these types.

## Where things are

- `lib.rs`: the public list of types
- `problem.rs`: `Problem`, the RFC 9457 error body every error answer uses, and `ProblemKind`, the catalogue of error types
- `meta.rs`: `Meta`, the answer to `/meta`, and `ReadyReport`, the answer to `/readyz`
- `search.rs`: `SearchResults` and `SearchResult`, the answers to `/search` and `/search/suggest`, `SearchCategories`, the answer to `/search/categories`, and `Reverse`, the answer to `/reverse`
- `server.rs`: `ServerDocument`, what a server says about itself to apps and registries, `Source`, which server an answer came from, and `is_server_id`, the rule for server ids

## Depends on

serde, and utoipa for the OpenAPI schemas. Every public type derives `ToSchema`.

## Settings

None.

## Tests

`cargo test -p wayline-model`

## Common changes

- [Add an endpoint](../../../docs/backend/extending.md#add-an-endpoint) adds its request and response types here, deriving `ToSchema`.
- After changing a type, run `cargo xtask spec` and `npm run api:types` from the repository root, and commit both results.
