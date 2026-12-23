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
| Rules for every contributor and agent, including server-specific rules | [AGENTS.md](../../AGENTS.md) at the root (`CLAUDE.md` and the Copilot instructions point to it) | Everyone, first |
| Server workflows and commands | This page and [Extending the server](extending.md) | Anyone changing the server |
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

The root [AGENTS.md](../../AGENTS.md) holds the contributor rules for server changes. The workflow details live in this page and [Extending the server](extending.md). For each change:

1. Read the root `AGENTS.md`, the README of the crate being changed, and the relevant walkthrough in [Extending the server](extending.md).
2. Run `cargo xtask check` in `server/`; it runs everything CI runs on the server.
3. Use fixtures rather than live services in tests.
4. Keep each pull request to one step of a phase; split it if it grows beyond that.

## Commands

All server commands go through `cargo xtask`, so there is nothing else to install beyond Rust and, for clients, Node:

| Command | What it does |
| --- | --- |
| `cargo xtask check` | Format, lints, tests, boundaries, spec, breaking-change check, example config, privacy test, doc links |
| `cargo xtask spec` | Regenerate `server/openapi.json` |
| `cargo xtask clients` | Regenerate the TypeScript types and check the Kotlin and Swift generation |
| `cargo xtask new-module <name>` | Create a module crate from the template and register it, switched off |
| `cargo xtask new-endpoint <module> <method> <path>` | Add a handler stub with its OpenAPI description, its route and a test |
| `cargo xtask new-migration <module> <name>` | Add a numbered migration to a module |
| `cargo xtask db-prepare` | Refresh the committed query data after changing a query |
| `cargo xtask fixtures` | Build the small fixture data release used by tests |
| `cargo test -p wayline-build --test search_quality` | Run the search quality cases: real places in several countries, in `tests/fixtures/cities.json`, and what should come first |
| `cargo xtask compare <feature>` | Compare a new endpoint with the old path it replaces. So far `search`: the server's search and the web app's own ranking, on the search quality cases (needs Node and `npm ci`) |
| `cargo xtask bench` | Run benchmarks and compare with `main` |
| `cargo run -p wayline-server -- serve --config server/config/dev.toml` | Run the server locally on the fixture data |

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

Each choice in [options weighed](options.md) becomes a short record in [`docs/backend/decisions/`](decisions/README.md) once approved, numbered in order (`0001-rust-and-axum.md`): the context, the decision, the alternatives and the cost. Changing a recorded decision means adding a new record that replaces it, so the history stays readable.

## Keeping docs true

- `cargo xtask check` fails on a broken link in `docs/backend/` or a crate guide, and when `wayline.example.toml` and the config types disagree.
- Examples in the API reference come from the snapshot tests, so they can't drift from real answers.
- The endpoint tables in [API](api.md) and each crate guide are checked against the spec's list of operations.
- When a phase lands, its pages here change from "plan" to "how it works", and the status line at the top of [the overview](README.md) is updated.
