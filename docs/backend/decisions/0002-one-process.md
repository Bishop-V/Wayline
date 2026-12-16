# One process made of modules

**Decided:** 14 December 2026. **Status:** in force.

## Context

Wayline runs on one small machine today, and every extra service is another thing to deploy, monitor and keep in step.

## Decision

One program, `wayline`, built from module crates behind the `Module` trait. Each server switches modules on in its settings. Modules never depend on each other; what one needs from another is a trait in `wayline-kit`. The same binary spreads over several hosts by switching on different modules on each.

## Alternatives

Separate services, as Catenary runs.

## Cost

A crash takes every module down. The panic catcher, systemd restarts, and engines (Valhalla, MOTIS) in their own processes limit that.

More: [the comparison](../options.md#one-process-or-several-services).
