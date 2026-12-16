# Extending the server

The server is built so that common changes are additions in one place, with a generator for the boilerplate and a check that catches mistakes. This page lists the extension points, the conventions every change follows, and a walkthrough for each kind of change.

## Contents

- [Extension points](#extension-points)
- [Conventions](#conventions)
- [Add an endpoint](#add-an-endpoint)
- [Add a module](#add-a-module)
- [Add a data source](#add-a-data-source)
- [Add a table](#add-a-table)
- [Add an engine or upstream service](#add-an-engine-or-upstream-service)
- [Add a search category or ranking signal](#add-a-search-category-or-ranking-signal)
- [Add an error](#add-an-error)
- [Add a setting](#add-a-setting)
- [Add a client](#add-a-client)
- [Change something in v1 that isn't additive](#change-something-in-v1-that-isnt-additive)

## Extension points

| To add | Extend | Where | Generator |
| --- | --- | --- | --- |
| An endpoint in an existing area | A handler with `#[utoipa::path]` in that module's `routes.rs` | `server/crates/wayline-<module>/` | `cargo xtask new-endpoint` |
| A feature area | The `Module` trait | A new `server/crates/wayline-<name>/` | `cargo xtask new-module` |
| A table the server writes | A migration in the owning module | That module's `migrations/` folder | `cargo xtask new-migration` |
| A data source in the build | The `Stage` trait | `server/crates/wayline-build/src/stages/` | none |
| A routing or transit engine, geocoder, realtime feed, photo or review source | The matching trait in `wayline-kit` | An adapter file in the module that uses it | none |
| A search category or filter | The category table and filter list in `wayline-core` | `server/crates/wayline-core/src/categories/` | none |
| An error the clients can tell apart | The error catalogue | `server/crates/wayline-model/src/problems.rs` | none |
| A setting | The module's `Config` type | That module's `config.rs` and `server/config/wayline.example.toml` | none |
| A client platform | A generator configuration | `clients/<language>/` | none |

## Conventions

- **Layers.** Handler (HTTP only) → service (logic, no HTTP) → adapter or store (I/O). A handler never talks to an engine directly, and a service never builds a response.
- **Types.** Request and response types live in `wayline-model` and derive `Serialize`, `Deserialize` and `ToSchema`. Internal types stay in their module.
- **IDs.** Every new ID is a prefixed string (`osm:node:123`, `feed:stop`), parsed into a type at the edge.
- **Errors.** Services return a module error enum. Handlers map it to a catalogue problem. No `unwrap` or `expect` outside tests and startup.
- **Privacy.** Queries, coordinates, addresses, account names and tokens are held in `Private<T>`, whose `Debug` and `Display` print `[private]`. Metrics labels are route templates and fixed values, never input. The privacy log test fails a change that leaks.
- **Timeouts.** Every outside call has its own timeout from config, shorter than the request's overall timeout.
- **No city-specific code or defaults.** Coverage comes from data. Tests use fixtures from several countries and scripts.
- **No Google product names** for Wayline features, as [the contributor rules](../../AGENTS.md) say.
- **Docs in the same pull request.** A new endpoint, setting, error or extension updates its crate's guide, and the example config when it adds a setting.
- **Tests in the same pull request.** Each kind of change below says which.

## Add an endpoint

Example: `GET /places/{id}/hours`, returning a place's opening hours for the next seven days.

1. **Generate the skeleton.** `cargo xtask new-endpoint places get /places/{id}/hours` adds a handler stub, `get_places_id_hours`, with its `#[utoipa::path]` description, registers it in the module's router and API description, and adds a test. The stub answers 404 until it's written, and the test says so; change both. Path parameters use `{name}` with letters, digits and `_`.
2. **Add the types** in `wayline-model` (`PlaceHours`, `DayHours`), with doc comments, which become the spec's descriptions, and an example.
3. **Write the service function** in `wayline-places/src/service.rs`. It takes the place ID and a clock, calls `wayline-core`'s opening-hours code, and returns `PlaceHours` or a module error.
4. **Fill in the handler**: parse the ID, call the service, return JSON with `Cache-Control` for an hour.
5. **Test.** A unit test for the service with a fixed clock, and a snapshot test for the endpoint on the fixture area.
6. **Regenerate.** `cargo xtask spec` updates `openapi.json`, and `cargo xtask clients` updates the TypeScript types.
7. **Document** the endpoint in `wayline-places/README.md`.
8. **Check.** `cargo xtask check` runs everything CI runs, including the breaking-change check (a new endpoint is additive, so it passes).

## Add a module

1. `cargo xtask new-module <name>` creates `server/crates/wayline-<name>/` with `Cargo.toml`, `lib.rs` implementing `Module`, `config.rs`, `routes.rs`, `service.rs`, `README.md` from the guide template, and tests. It also does the wiring: the crate's layer in `xtask/src/boundaries.rs`, its line in `build_modules` in `wayline-server/src/modules.rs` (the one place where modules are built and the traits they need are passed in), its API description merged in `wayline-server/src/lib.rs`, the workspace and server `Cargo.toml` lines, and a commented section in `server/config/wayline.example.toml`, so it stays switched off until a server turns it on. The new crate passes `cargo xtask check` as generated.
2. Fill in its `README.md` and settings, then add endpoints with `cargo xtask new-endpoint`.
3. If it needs another module's data, add a trait in `wayline-kit` and have `wayline-server` pass the implementation in. Never depend on the other module's crate.
4. Add it to the module table in [the finished system](design.md#modules) and to `server/AGENTS.md`.

## Add a data source

Example: OpenAddresses house numbers.

1. Add a type implementing `Stage` in `wayline-build/src/stages/`, declaring its inputs (the OpenAddresses download and the `places` stage output), its outputs and a version number.
2. Record the source's licence and attribution in the `inputs` stage, so it appears in `release.json` and in API attribution.
3. Make the stages that should use it declare it as an input. Stages that don't are untouched and won't rerun.
4. Add a small sample of the source to `server/fixtures/` and a test that the stage's output on the fixture is what you expect.
5. Bump the version of any stage whose output changes, so builds rerun it.
6. Note it in [data](data.md#the-data-build).

## Add a table

Example: lists of saved places shared between people.

1. `cargo xtask new-migration accounts shared-lists` creates a numbered file in `server/crates/wayline-accounts/migrations/`. Only the owning module touches its tables.
2. Migrations only add within a release: new tables, new nullable columns or columns with defaults, new indexes. Removing something takes two releases.
3. Write SQL that both SQLite and PostgreSQL accept, so the planned move to PostgreSQL needs no rewrite: no SQLite-only types or functions, timestamps as UTC text in ISO 8601, and IDs generated in Rust.
4. Use sqlx's checked queries, and run `cargo xtask db-prepare` to refresh the committed query data so builds without a database still compile.
5. Test with a fresh database per test.
6. If the data is personal, say so in the crate's guide, and hold it in `Private<T>` in code.

## Add an engine or upstream service

Example: GraphHopper as a second routing engine.

1. Implement `RoutingEngine` in `wayline-routing/src/engines/graphhopper.rs`, converting GraphHopper's answers into `wayline-model` routes at the edge.
2. Use the shared HTTP client from `wayline-kit`: get an `Upstream` with `shared.upstream("graphhopper", &config.http)` in `Module::build`, where `http` is an `UpstreamSettings` field in the module's config with the adapter's own timeout, concurrency limit and circuit breaker settings. Never build a client of your own. The [`wayline-kit` guide](../../server/crates/wayline-kit/README.md#calling-an-outside-service) shows the calls and the privacy rules.
3. Record a few real answers as fixtures in `server/fixtures/graphhopper/`, and test the conversion against them. CI never calls the real engine.
4. Add the `kind = "graphhopper"` option to the module's config and to the example config.
5. If the service is a public one run by someone else, write down its terms (limits, contact header, credits) in the adapter's doc comment and enforce them in code, as the Photon and Transitous adapters do.

## Add a search category or ranking signal

1. Add the category to the table in `wayline-core/src/categories/`, with the OpenStreetMap tags it matches, its icon name and filter options.
2. Add search quality cases for it in `server/fixtures/search/` in at least two countries.
3. For a ranking signal, add it as a field computed in the `places` build stage and a weight in the ranking settings in `wayline-core`, then run `cargo xtask search-quality` and include the before and after scores in the pull request.

Because the same core runs on the server, phones and the web, the change reaches every client.

## Add an error

Add a variant to the catalogue in `wayline-model/src/problems.rs` with its type name, status and a one-line description. Regenerate the spec and clients. Clients that don't know the new type fall back to the status code, so adding one is additive.

## Add a setting

Add a field with a default and a doc comment to the module's `Config` type, add it with a comment to `server/config/wayline.example.toml`, and to the NixOS module's options in `nix/module.nix` if hosts are expected to change it. The server refuses to start with an unknown or invalid setting, so a typo is caught at once.

## Add a client

1. Add `clients/<language>/` with the generator's configuration and a README with the one command that regenerates it.
2. Add the generation and a compile check to `cargo xtask clients` and to CI.
3. Nothing in the API changes for a new client. If the client needs something the API doesn't offer, that's an additive change through the normal endpoint steps.

## Change something in v1 that isn't additive

Don't. Add the new field or endpoint beside the old one, mark the old one `deprecated` with a sunset date, move the clients, and remove it only in v2. If a breaking change is truly needed for a security or legal reason, the pull request says so, and the breaking-change check is overridden with a label that a maintainer adds.
