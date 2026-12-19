# Wayline server: plan for one Rust backend

**Status: approved plan, implementation underway, December 2026.** The server is being built in phases; [the port plan](port-plan.md) tracks the work, and these pages become the server's documentation as each part is built.

Wayline will move from today's mix of services (Caddy routes, Node scripts, MOTIS, Valhalla and prebuilt files read by the browser) to one Rust program, `wayline-server`, with one versioned API that the web app, the Android app, the iOS app and, much later, desktop apps all use. The goals are the same three for every decision on these pages: **fast, stable and extendable**.

## What is implemented today

The repository has a runnable Rust server with five feature modules: context, routing, accounts, search and places. It also serves health, readiness, metadata, OpenAPI and metrics routes. See the [operator guide](../../server/RUNNING.md) to run it. This is still a partial implementation of the plan: transit, live updates, packs, account sync, `wayline-core` and `wayline-ffi` are not yet in the workspace. The architecture pages below describe the target for these features; the [port plan](port-plan.md) tracks the work.

## Reading order

| Page | What it answers |
| --- | --- |
| [The finished system](design.md) | What Wayline looks like when the port is done: processes, crates, modules, request flow, data stores, configuration, and what the server owns, wraps or leaves alone |
| [API](api.md) | The rules every endpoint follows, versioning, the endpoint list, errors, auth and the route shapes |
| [Data, packs and shared code](data.md) | The data build, storage, worldwide coverage, offline packs and the Rust core shared with the apps |
| [Port plan](port-plan.md) | Every feature today and where it goes, the phase order, how the web app keeps working during the move, and how each switch is checked and rolled back |
| [Options weighed](options.md) | The alternatives considered for each big choice, with costs, and why the plan picks what it picks |
| [Extending the server](extending.md) | Extension points, conventions and boundaries, with step-by-step walkthroughs for a new endpoint, module, data source, upstream service and client |
| [Running on many small servers](many-servers.md) | How the server spreads over several small hosts by role and by area, where data and accounts live, and what that adds to the phases |
| [Decentralising Wayline](decentralising.md) | Options for depending less on one server or operator (the device, self-hosted instances, mirrors, peer to peer, federation, people keeping their own data), compared, with an order. Not decided yet |
| [Many community servers](community-servers.md) | How apps could find and trust very many servers run by others (a campus, a shopping centre, a city): the options for discovery, trust, privacy and browser limits, and the federation plan the port follows |
| [Building the federated system](federation.md) | The build plan for federation: modules per server, the server document, per-module discovery, the `wayline` command and ways to install for other operators, the build order, and a review of the plan |
| [Accounts across servers](accounts-across-servers.md) | How a person's account works with many servers: the Wayline address, home servers, signed passes for other servers, private saved places and lists, and one Mangrove reviewer per account. Proposed |
| [Releases and updates](releases.md) | What has a version, what the numbers mean, the changelog, how a release is made and published, and how each kind of server updates to it |
| [Running and checking it](operations.md) | Deployment on NixOS, observability without personal data, performance budgets, stability rules, testing and CI |
| [Docs and agent workflow](agent-workflow.md) | How the server's docs are laid out, what each crate's guide holds, the check commands, and how a contributor or coding agent picks up a phase with no other context |

## The plan in brief

- **One process, many modules.** `wayline-server` is a modular monolith built on axum and tokio. Each feature area (search, places, routing, transit, live, packs, accounts, sync, context) is a module behind one `Module` trait, and can be switched off in configuration. Splitting modules into separate processes later needs no code changes inside them.
- **One API, generated clients.** Everything lives under `/api/wayline/v1/`, described by an OpenAPI 3.1 spec generated from the Rust types. The web, Android and iOS clients use code generated from that spec. CI blocks breaking changes inside v1.
- **Own the product logic, wrap the engines.** Wayline owns search, reverse lookup, place details, accounts, sync, live transit and the pack catalog. It wraps Valhalla for street routing and MOTIS for transit behind traits, so another engine can be added later. Map tiles stay static PMTiles files.
- **Embedded storage.** A tantivy index and a read-only SQLite place store, built elsewhere and swapped in atomically, serve search and places. One SQLite file holds accounts and sync. No database server is needed, and SQLite stays the default. PostgreSQL with PostGIS is planned as an option for big servers, such as a public one with many accounts or one running several copies at once, and the storage code is written so adding it is small ([long term](port-plan.md#long-term-after-the-port)).
- **One shared core.** Text normalisation, ranking, filters, opening hours and pack reading live in `wayline-core`, built for the server, for Android and iOS through UniFFI, and for the browser through WebAssembly, so offline answers match online ones.
- **Private by design.** Types that hold queries and locations can't be logged by accident. Metrics use route templates only. Upstream calls never carry the visitor's address.
- **Built for agents and people to extend.** Every crate has a short guide, every extension point has a walkthrough, and one command (`cargo xtask check`) runs everything CI runs.
- **Small hosts, not one big one.** The same binary with different modules switched on can spread over several small servers on a private network, with engines split by role first and by area when their data outgrows a host ([many small servers](many-servers.md)).
- **Decentralising, later.** The options beyond one operator's hosts are compared in [Decentralising Wayline](decentralising.md); signed data releases are the first step any of them needs.
- **Port in small, reversible steps.** Today's paths keep working until every client has moved. Each switch is checked against the old answer first, sits behind a client setting, and can be undone by changing that setting.

## Decisions needed before work starts

These are the choices the plan makes that are worth a deliberate yes or no. [Options weighed](options.md) has the reasoning for each.

1. **Rust with axum** for the server, rather than keeping Node or using Go.
2. **REST with OpenAPI** as the API style, rather than gRPC, Connect or GraphQL.
3. **Wayline's own search on tantivy**, with Photon kept as an optional worldwide fallback until the planet build is measured, rather than running Meilisearch, Photon or Nominatim as the main search. Self-hosting Photon is a [long-term item](port-plan.md#long-term-after-the-port), because it needs more disk and memory than the live host has.
4. **SQLite by default, PostgreSQL with PostGIS as a later option.** SQLite for accounts, sync and the place store on every server. PostgreSQL is an option for servers that outgrow it, chosen by that server's operator ([decision 0014](decisions/0014-sqlite-default-postgresql-option.md)).
5. **One process** by default, rather than separate services as Catenary runs.
6. **Phase order**: foundation, then small services, routing, transit, search and places, shared core and packs, native apps and sync, several regions, desktop much later.
7. **Web app during the port**: it keeps today's code paths as fallbacks behind a per-feature setting until the new endpoint has passed its comparison checks, then the old path is removed.

## Related docs

- [Architecture](../architecture.md): how the web app, map, search and offline downloads work today.
- [Accounts](../accounts.md), [Transit](../transit.md), [Navigation](../navigation.md), [Moving a server](../migration.md).
- [Contributor rules](../../AGENTS.md), which apply to the server too.
