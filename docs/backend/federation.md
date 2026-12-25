# Building Wayline as a federated system

The build plan for federation: many Wayline servers, run by Wayline's operator and by others, that the apps find and combine on their own. [Many community servers](community-servers.md) compares the ways to find and trust servers and picks the approach; this page says exactly what gets built, in what order, how someone else runs a server, and what a review of the plan found. **Status: decided in December 2026, being built.**

## Contents

- [In short](#in-short)
- [One program, modules chosen per server](#one-program-modules-chosen-per-server)
- [What a server tells others](#what-a-server-tells-others)
- [How apps use many servers](#how-apps-use-many-servers)
- [Running your own server](#running-your-own-server)
- [Build order](#build-order)
- [How it extends later](#how-it-extends-later)
- [Choices made](#choices-made)
- [Review of the plan](#review-of-the-plan)

## In short

- **Every server is the same program**, installed as one command, `wayline`. Its settings pick which modules run (search, routing, transit, a campus's indoor map and so on), so a campus can run only what it has while a region server runs everything.
- **Every server describes itself** in one document at `/.well-known/wayline-server`, also inside `/meta`: who runs it, whether it is a `region` or an `overlay`, the area it covers, each module it offers (with a narrower area where a module covers less), who may use it and its privacy promise.
- **Apps ask per module.** Search can go to a campus server while routing goes to the region server. Every answer carries a `source`, so the app labels it and merges answers from several servers.
- **Running a server is a few commands:** `wayline init` writes the settings, `wayline doctor` checks the setup, and `wayline serve` runs it. It ships as a container image and a single static binary for Linux, beside the NixOS module.
- **Built in steps.** The API types now; the `wayline` command and deploy files next; signing keys with signed releases; discovery in the shared core in phase 5; the registry and `wayline register` in phase 7.
- **Accounts across servers** are proposed in [accounts across servers](accounts-across-servers.md): a Wayline address such as `sam@maps.example.org`, accounts only on home servers, and short-lived signed passes for other servers.
- **Left open on purpose:** a discovery standard other apps could share. It is written so the present design doesn't block it.

## One program, modules chosen per server

There is one server program. A server's settings file (`wayline.toml`) lists the modules it runs, each in its own `[modules.<name>]` section. A module with no section, or with `enabled = false`, is off. Modules never depend on each other, so any subset runs on its own.

| Server | Kind | Modules on | Leaves to others |
| --- | --- | --- | --- |
| Wayline's own region server | `region` | Everything | Nothing in its area |
| A community region server for a city | `region` | Search, places, routing, transit, packs for its area | Places outside its area |
| A campus | `overlay` | Its indoor map layer and indoor search, its shuttle's live times | Base map, street routing, worldwide search |
| A transit agency | `overlay` | Live vehicle positions and alerts for its own feed | Everything else |

**Rules for overlays**, checked when the settings are read once the modules exist:

- An overlay must state its coverage, because apps only ask it about that area.
- An overlay may not offer base tiles or street routing. Those come from one region server at a time, so the map style and turn instructions stay consistent. It may offer search, places, its own layers, transit and live data, which apps merge.

## What a server tells others

The server document, served at `/.well-known/wayline-server` and as `server` in `GET /api/wayline/v1/meta`:

| Field | What it holds | Set by |
| --- | --- | --- |
| `id` | A lower-case domain name with a dot, normally the server's own domain. It starts the ids of the server's own features (`campus.example.edu:room-101`) | Settings |
| `name`, `operator`, `contact` | Shown to people as the source of answers | Settings |
| `kind` | `region` or `overlay` | Settings |
| `coverage` | The area the server has data for, as a GeoJSON `MultiPolygon` | Settings, later from the data release |
| `floors` | For an overlay inside a building, the lowest and highest floor | Settings |
| `modules` | The modules running, by name | The running server |
| `module_coverage` | The area of each module that covers less than the server, by module name; absent when none does | Each module's `coverage` setting |
| `api` | The API versions answered, such as `v1` | The running server |
| `data_date` | When the served data was built | The data release, once there are releases |
| `access` | `public`, or `sign-in` with where to sign in | Settings |
| `privacy` | A link to the privacy policy and whether the operator follows Wayline's privacy rules | Settings |
| `key`, `signature` | The server's public key and a signature over the document | `wayline key`, once servers sign documents |

The document changes rarely, so apps and registries cache it. Health stays in `/readyz`.

## How apps use many servers

1. **Know the servers for the view.** The app keeps server documents for a large area around the person. At first that is one entry, Wayline's own server; in phase 7 it comes from the signed registry and from servers the person added by link. Checking which documents cover the view happens on the device, so panning sends nothing anywhere.
2. **Pick per module.** For each kind of question (search, routing, transit, a layer), the app takes the servers whose module covers the view: one region server for tiles and street routing, and every overlay with that module for search, places, layers and live data.
3. **Rank.** Trust tier first (Wayline's own, reviewed, unreviewed, added by the person), then the smallest coverage that fits, then the newest data, then speed.
4. **Ask and merge.** Overlays answer next to the region server; results keep their `source`; results with the same OpenStreetMap id are joined, and OpenStreetMap's values win where both have a field.
5. **Label and fall back.** Every place and result shows its source. A server that fails is skipped for a while, and Wayline's own server is always the last fallback.

This logic lives in `wayline-core`, so the web app (through WebAssembly) and the native apps behave the same. Before phase 5, the web app uses one server through the typed client in `src/server-api.ts`, and every answer already carries its source.

## Running your own server

The aim: someone with one small server and a domain has Wayline answering in under fifteen minutes, without reading the code.

### The `wayline` command

One program, with subcommands:

| Command | What it does |
| --- | --- |
| `wayline init` | Writes a short, commented `wayline.toml`. Asks for the domain, name, operator, contact, kind and area at a terminal, or takes them as flags for scripts (`--id`, `--name`, `--operator`, `--contact`, `--kind`, `--coverage-bbox`, `--listen`, `--yes`). Checks the result before writing, and refuses to overwrite a file without `--force` |
| `wayline check` | Reads and checks the settings, then stops. Every error names the setting |
| `wayline doctor` | Prints what to fix before going public: the settings check, then warnings for a test id, a missing operator, contact, area or privacy policy, metrics on a public address, and an API that listens beyond loopback while it expects a proxy on the same machine; then asks the server running on its local address which server it is and whether every module is ready (`/readyz`). It prints the `curl` command that shows what apps see from outside. A `--public` check that fetches the domain itself comes with the shared HTTP client in phase 1 |
| `wayline serve` | Runs the server. What the program did before this command existed |
| `wayline spec` | Prints the API's OpenAPI description |
| `wayline version` | Prints the version and the API versions |

Later commands, each with the step that needs it: `wayline key` (make and show the signing key, with signed documents), `wayline data` (download and check a signed data release for an area, with data releases), and `wayline register` (submit the server to the registry, in phase 7).

### Ways to install

| Way | For | What is in the repository |
| --- | --- | --- |
| Container image | Anyone with Docker or Podman | A `Dockerfile` that builds a small image around the static program, and `server/deploy/compose.yaml`, which runs it with Caddy for HTTPS |
| Static binary | A plain Linux server, no containers | A musl build for x86 and ARM, run by the systemd unit in `server/deploy/` |
| NixOS module | NixOS hosts, including Wayline's own | `services.wayline`, phase 0 step 6 |

HTTPS comes from Caddy in front, as on Wayline's own hosts, because it gets certificates automatically and needs a two-line config. The server itself speaks plain HTTP on a local address.

### What a new operator does

1. Install with one of the ways above.
2. `wayline init` and answer the questions.
3. `wayline doctor`.
4. Point Caddy at the server (the compose file does this already).
5. Once the domain points at the server, the `curl` command `wayline doctor` prints shows what apps see.

The operator guide, [server/RUNNING.md](../../server/RUNNING.md), walks through exactly this.

## Build order

| Step | What | Where in the port |
| --- | --- | --- |
| 1 | API description, typed web client, server document, `source`, domain ids, any-origin CORS | Phase 0, step 3 |
| 2 | The `wayline` command (`init`, `check`, `doctor`, `serve`, `spec`, `version`), per-module coverage in the document, a container image and compose file, the operator guide | Phase 0, step 4 |
| 3 | NixOS module and the server on Wayline's live host | Phase 0, step 6 |
| 4 | Overlay rules enforced as modules arrive | Phases 1 to 4 |
| 5 | Server keys and signed documents (`wayline key`), sharing the code for signed data releases | With the first signed data release |
| 6 | `wayline data` for downloading signed releases | With published releases, phase 7 |
| 7 | Discovery, ranking and merging in `wayline-core` | Phase 5 |
| 8 | Signed registry, self-registration checker, add-by-link, block list, `wayline register` | Phase 7 |
| 9 | Delegated regional registries | After the port |

Releases publish the program for x86-64 and ARM Linux and a container image, from a version tag, as [releases](releases.md) describes. Operators can still build from the repository with one command.

## How it extends later

- **Accounts.** The document's `access` already says whether a server needs a sign-in and where. Tokens are kept per server in the apps. How accounts work across servers is proposed in [accounts across servers](accounts-across-servers.md). From a browser, endpoints that need a sign-in work only on their own site, separate from public reads. (`server.cors.allowed_origins` is accepted but has no effect.)
- **Delegated registries.** Use the same documents; only the way apps fetch the list changes, behind the discovery interface in `wayline-core`.
- **A shared standard for any app** ([future plans](community-servers.md#future-plans-a-discovery-standard-for-any-app)). The server document is its own type, separate from the rest of `/meta`, and its module names are plain strings. A neutral entry could point at it, and Wayline's module names could become service names such as `wayline:transit`, without changing clients.
- **New modules** add a name to `modules` and, where needed, their own area in `module_coverage`. Adding fields to the document is additive, and CI refuses breaking changes inside v1.

## Choices made

Small choices made while building, so they can be revisited:

- **One program named `wayline`**, built from the `wayline-server` crate. Operators remember one name; the crate name stays for the code.
- **clap** for the command line: widely used and well documented.
- **Settings stay TOML**, one file, every setting with a default and a comment in the example.
- **Coverage in settings** is a list of rings or, with `init --coverage-bbox`, a box. A GeoJSON file setting comes when someone needs large, detailed areas.
- **No built-in HTTPS.** Caddy in front is simpler and already how Wayline runs.
- **The development id** is `wayline.test`, under a domain reserved for testing, so a forgotten setting can never claim a real domain. `wayline doctor` warns about it.
- **No install script piped to a shell.** Installing is a released image, a released download with its checksum, a build from the source or a NixOS option, each of which can be checked.

## Review of the plan

A review of this plan against three questions: is it reasonable, does it extend to the future plans, and is it easy to deploy. What it found and what changed:

| Finding | Change |
| --- | --- |
| Per-module discovery needs per-module coverage. A server may have transit for one city but search for a whole province; a list of module names alone can't say that, and changing that list's items into objects would break clients | `module_coverage` maps a module's name to its own area, beside the list of names in `modules`, so the list stays as it shipped and no client breaks |
| The development default id could end up in production | `wayline doctor` warns while the id ends in `.test` |
| An overlay with no coverage would be asked about everywhere | Overlays must state coverage; `wayline check` refuses an overlay without it |
| Overlays offering base tiles or street routing would make the map and turn instructions change at a building's edge | Overlays may not offer them, enforced as those modules arrive |
| Deploying was NixOS-only, which most operators don't run | A container image and a static binary come first, beside the NixOS module |
| Polygons typed into TOML are error-prone | `wayline init --coverage-bbox` writes a box; the settings check names the bad ring |
| A server that moves to a new domain would change its id and every feature id | The id is a name, not an address: a server keeps its id when it moves, and the document's URL is what changes. The registry records the address separately |
| Any-origin CORS could later expose signed-in endpoints | Public reads send no credentials; browsers send no credentials across origins, so sign-in endpoints work only on their own site. A test checks that `Access-Control-Allow-Credentials` is never sent on public reads |
| The plan for signing keys was vague | Keys come with signed data releases and share their code, through `wayline key`; until then `key` and `signature` are left out of the document |
| Publishing binaries and images is a public act | The release workflow publishes only when someone pushes a version tag; on pull requests it builds and tests the same files without publishing ([releases](releases.md)) |
| Accounts across servers aren't known | Left open, with the room it needs (`access`, per-server tokens, and an origin list still to be put to use) |

Nothing found makes the plan unreasonable for one operator today or blocks the registry, delegation or a shared standard later.
