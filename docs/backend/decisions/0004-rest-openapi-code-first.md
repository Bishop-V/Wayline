# REST and JSON, described code-first with OpenAPI

**Decided:** 14 December 2026. **Status:** in force.

## Context

Every client, and other people's apps, must be able to call the API with ordinary tools, and the clients' types must not drift from the server.

## Decision

REST and JSON under `/api/wayline/v1`, errors as RFC 9457 problems. The Rust handlers and types are the source; utoipa generates `server/openapi.json`, which is committed. CI fails when the file is stale and refuses breaking changes inside v1. Client types are generated from it.

## Alternatives

gRPC, Connect, GraphQL; a spec written first with generated server stubs.

## Cost

Compatibility is enforced by our own check, not by the protocol.

More: [the comparison](../options.md#api-style).
