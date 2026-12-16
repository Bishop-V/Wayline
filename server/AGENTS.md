# Notes for contributors and coding agents: the server

Rules for `server/`. The [root AGENTS.md](../AGENTS.md) applies here too, and the plan and conventions are in [docs/backend/](../docs/backend/README.md).

## Read first

1. The [root AGENTS.md](../AGENTS.md).
2. The `README.md` of the crate you're changing, in `crates/<crate>/`.
3. [Extending the server](../docs/backend/extending.md) for the kind of change you're making.

## Run before every pull request

```sh
cd server
cargo xtask check
```

It runs formatting, lints (warnings fail), tests and the crate boundary check, which is everything CI runs on the server.

To add a module or an endpoint, start with `cargo xtask new-module <name>` or `cargo xtask new-endpoint <module> <method> <path>`; they write the boilerplate and the wiring ([extending the server](../docs/backend/extending.md)). The generators edit shared files at lines that start `// cargo xtask new-…`; leave those lines in place.

After changing an API type or route, also run `cargo xtask spec` here and `npm run api:types` in the repository root, and commit `server/openapi.json` and `clients/typescript/`. CI fails when either is out of date, and refuses breaking changes to the API inside v1.

## Rules

- **Layers.** A crate depends only on crates in lower layers ([table](../docs/backend/design.md#crates-and-their-boundaries)). Modules never depend on each other; what one needs from another is a trait in `wayline-kit`. A new crate gets its layer in `xtask/src/boundaries.rs` and in that table.
- **No `unsafe`.** The workspace forbids it.
- **Privacy.** Search text, coordinates, place and account IDs, addresses and tokens are held in `wayline_kit::Private` and never logged ([privacy rules](../docs/backend/operations.md#privacy-rules)).
- **Any city.** No city-specific values in code, defaults or tests' expectations beyond fixtures from several places.
- **Docs ride along.** A new endpoint, setting, error or adapter comes with its tests and an update to its crate's `README.md` in the same pull request.
- **Dependencies.** Add versions in the workspace `Cargo.toml` under `[workspace.dependencies]`, commit `Cargo.lock`, and keep licences within `deny.toml`.
