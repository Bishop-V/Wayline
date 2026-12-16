# Logic shared with the apps through a Rust core

**Decided:** 14 December 2026. **Status:** in force.

## Context

Search normalisation, ranking, filters and pack reading must give the same answers online and offline on every platform.

## Decision

Keep that logic in `wayline-core`, with no I/O, and ship it to the apps through UniFFI and WebAssembly.

## Alternatives

Rewriting it per platform, Kotlin Multiplatform.

## Cost

The WebAssembly size and start time must stay acceptable for the web.

More: [the comparison](../options.md#logic-shared-with-the-apps).
