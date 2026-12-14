# Docs and agent workflow

The server should be easy to pick up cold, whether by a new contributor or a coding agent that has only the repository. That means short docs in predictable places, one command that runs every check, generators for repeated work, and pull requests sized so one person or agent can finish one in a sitting.

## Contents

- [Where the docs live](#where-the-docs-live)
- [What each crate's guide holds](#what-each-crates-guide-holds)
- [Server rules for contributors and agents](#server-rules-for-contributors-and-agents)
- [Commands](#commands)
- [Picking up a phase cold](#picking-up-a-phase-cold)
- [Decision records](#decision-records)
- [Keeping docs true](#keeping-docs-true)

## Where the docs live

| What | Where | Who reads it |
| --- | --- | --- |
| Rules for every contributor and agent | [AGENTS.md](../../AGENTS.md) at the root (`CLAUDE.md` and the Copilot instructions point to it) | Everyone, first |
| Server rules and commands | `server/AGENTS.md`, linked from the root `AGENTS.md` | Anyone changing the server |
| The plan and the design | `docs/backend/` (these pages) | Anyone choosing what to build |
| How one crate works | `server/crates/<crate>/README.md` | Anyone changing that crate |
| Code-level reference | Doc comments, built with `cargo doc` | Anyone reading the code |
| API reference | `server/openapi.json`, served as a browsable page | Client developers |
| Why a decision was made | `docs/backend/decisions/` | Anyone tempted to change it |
| Steps a live host needs | [Moving a server](../migration.md) | Whoever deploys |

Each piece of information lives in one place, and the others link to it.

## What each crate's guide holds

Every crate's `README.md` follows the same template, kept short enough to read in a minute:

```markdown
# wayline-places

One paragraph: what this crate does and what it doesn't.

## Endpoints
Table of the endpoints it serves, with one line each.

## Where things are
- `routes.rs`: handlers and OpenAPI descriptions
- `service.rs`: the logic
- `store.rs`: reading the place store
- `upstream/`: OpenStreetMap, Wikidata, Wikipedia, Mangrove adapters

## Depends on
Traits it needs from wayline-kit, and who provides them.

## Settings
Its section of wayline.toml, with a link to the example config.

## Tests
How to run just this crate's tests, and where its fixtures are.

## Common changes
Links to the walkthroughs in docs/backend/extending.md that apply here.
```

## Server rules for contributors and agents

`server/AGENTS.md` is created in phase 0. Its first version will hold:

- **Read first:** the root `AGENTS.md`, then the guide of the crate you're changing, then [extending the server](extending.md) for the kind of change you're making.
- **Run before every pull request:** `cargo xtask check`. It runs everything CI runs on the server.
- **Boundaries:** modules never depend on each other; `wayline-core` has no I/O; handlers hold no logic. The check enforces these.
- **Privacy:** hold queries, coordinates, addresses and tokens in `Private<T>`. Never log or label metrics with input.
- **API:** changes inside v1 are additive. Run `cargo xtask spec` and `cargo xtask clients` after changing a type or endpoint, and commit the results.
- **Tests and docs ride along:** every new endpoint, setting, error or adapter comes with its tests and an update to its crate's guide in the same pull request.
- **Fixtures, not live services:** tests never call real engines or public services. Record an answer into `server/fixtures/`.
- **Any city:** no city-specific code, defaults or fixtures that only make sense for one place.
- **Size:** one pull request does one step of a phase. If it grows past that, split it.

## Commands

All server commands go through `cargo xtask`. Beyond Rust and, for clients, Node, the only thing to have is a local PostgreSQL with PostGIS, which the Nix development shell provides and `cargo xtask db` starts:

| Command | What it does |
| --- | --- |
| `cargo xtask check` | Format, lints, tests, boundaries, spec, breaking-change check, example config, privacy test, doc links |
| `cargo xtask spec` | Regenerate `server/openapi.json` |
| `cargo xtask clients` | Regenerate the TypeScript types and check the Kotlin and Swift generation |
| `cargo xtask new-module <name>` | Create a module crate from the template |
| `cargo xtask new-endpoint <module> <method> <path>` | Add a handler, router entry and snapshot test stub |
| `cargo xtask db` | Start a local PostgreSQL with PostGIS for development and tests, and run the migrations |
| `cargo xtask new-migration <module> <name>` | Add a numbered migration to a module |
| `cargo xtask db-prepare` | Refresh the committed offline query data after changing a query |
| `cargo xtask fixtures` | Build the small fixture data release used by tests |
| `cargo xtask search-quality` | Run the search quality cases and print scores |
| `cargo xtask compare <feature>` | Compare a new endpoint with the old path it replaces |
| `cargo xtask bench` | Run benchmarks and compare with `main` |
| `cargo run -p wayline-server -- --config server/config/dev.toml` | Run the server locally on the fixture data |

The web and Android checks in [AGENTS.md](../../AGENTS.md#verification-before-merging) stay as they are.

## Picking up a phase cold

Each step of [the port plan](port-plan.md#phases) is written up as a work item before anyone starts it, with:

1. **Goal:** one sentence on what changes for the person using Wayline, or for the next phase.
2. **Read:** the pages and crate guides that apply.
3. **Scope:** the endpoints, crates and files to add or change, and what is out of scope.
4. **Acceptance criteria:** checks that pass or fail, such as "`/routes` matches direct Valhalla answers within 1% on the comparison set" or "the Node accounts service is stopped on the live host".
5. **Commands** to prove it: usually `cargo xtask check` plus the phase's comparison.
6. **Live host steps**, if any, for [moving a server](../migration.md).

With that, the plan pages, the crate guides and the generators, an agent can start from a clean checkout and finish a step without asking for context.

## Decision records

Each choice in [options weighed](options.md) becomes a short record in `docs/backend/decisions/` once approved, numbered in order (`0001-rust-and-axum.md`): the context, the decision, the alternatives and the cost. Changing a recorded decision means adding a new record that replaces it, so the history stays readable.

## Keeping docs true

- `cargo xtask check` fails on a broken link in `docs/backend/` or a crate guide, and when `wayline.example.toml` and the config types disagree.
- Examples in the API reference come from the snapshot tests, so they can't drift from real answers.
- The endpoint tables in [API](api.md) and each crate guide are checked against the spec's list of operations.
- When a phase lands, its pages here change from "plan" to "how it works", and the status line at the top of [the overview](README.md) is updated.
