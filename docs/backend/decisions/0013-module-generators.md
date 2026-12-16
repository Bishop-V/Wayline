# Generators for modules and endpoints

**Decided:** 16 December 2026. **Status:** in force.

## Context

Most server changes are a new module or a new endpoint, and each touches several files in the same way.

## Decision

`cargo xtask new-module <name>` creates a module crate from the templates in `server/xtask/templates/` and registers it in the server, the workspace, the layer table and the example settings, switched off. `cargo xtask new-endpoint <module> <method> <path>` adds a handler stub with its OpenAPI description, its route and a test. They edit shared files at marker comments, and a new module passes `cargo xtask check` as generated. Each module describes its own paths, and the server merges them into its API description.

## Alternatives

Copying an existing module by hand; a macro that hides the wiring.

## Cost

The templates must follow changes to `wayline-kit`. A test checks that every placeholder is filled and every marker is present.

More: [the plan](../extending.md).
