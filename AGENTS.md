# Notes for contributors and coding agents

This file is the single source of truth for Wayline's codebase and contributor rules. `CLAUDE.md` and `.github/copilot-instructions.md` point here.

## Product and codebase invariants

- **Any city:** every feature must work in any city. Never add Calgary-only (or single-city) data, map bounds, or defaults to shared code; regional values belong only in `config/region.json`.
- **No Google names, assets, or map data:**
  - Don't use Google product names for Wayline features (for example, use "Street photos", not "Street View").
  - Match behaviour and placement, never copy Google's text, icons, fonts, colours, or images. Icons come from Lucide or are drawn in the same style.
  - Never copy facts from Google Maps into OpenStreetMap. Screenshots are only for style and behaviour reference.
- **Map labels must never overlap.**
- **Server migration notes:** every change that requires more than a pull and a build on a live server must add its steps to [docs/migration.md](docs/migration.md).
- **Public references only:** commit messages, pull request titles and descriptions, branch names, code comments and docs may refer only to public GitHub issues and pull requests (`#123`). Never include ids or links from private trackers, chats or notes, because other contributors can't open them.
- **Keep the README short.** [README.md](README.md) is the front page for people: what Wayline is, how to run it locally, and links to the docs. Put feature detail, setup and server steps in `docs/`, and rules for contributors and coding agents here.

## Google Maps behaviour is reference material

Wayline follows Google Maps for where things are and how they behave, in its own look. Google doesn't publish its source or most of its rules, so we keep our own record in [docs/google-maps/](docs/google-maps/README.md).

- **Read first.** Before changing search, place pages, the map style, layers, directions, Recents, saved places, the map menu, editing, or keyboard handling, read the matching page in `docs/google-maps/`.
- **Always document what you match.** Any change that copies or matches a Google Maps behaviour must also record that behaviour in `docs/google-maps/` in the same pull request: what Google Maps does, where it was seen, and the date. Cite a source link (Google's help pages, blog, or developer docs first, then reliable news), or, when it came from looking at Google Maps or from a screenshot someone shared, add it to [observations.md](docs/google-maps/observations.md) as an observation.
- **Record Wayline's stance.** Wayline doesn't have to match Google Maps exactly. Every behaviour in those pages says whether Wayline **Matches**, **Partly** matches, **Won't match** (a deliberate choice, with the reason), **Doesn't match** (no decision made), or is **Not checked** ([how to mark it](docs/google-maps/README.md#how-to-use-these-notes)). When a change decides not to follow a Google behaviour, record that and why in the same pull request. When you can't give a reason, say plainly that Wayline doesn't match it.
- **Keep "Wayline today" current.** When a change alters a feature listed in those pages, update its "Wayline today" entry and its stance too.

## Verification before merging

Run the checks that match your changes before opening or merging a pull request (matching `.github/workflows/checks.yml`):

- **Web changes:**
  - `npm run check`
  - `npm test`
  - `npm run build`
- **Server changes (`server/`):**
  - `cd server && cargo xtask check` (rules in [server/AGENTS.md](server/AGENTS.md))
- **Android changes (`android/`):**
  - `cd android && ./gradlew --stacktrace :core:test :app:assembleDebug :app:lintDebug`

## Other guides

- [Architecture](docs/architecture.md): how the map, search, place details, and offline downloads work.
- [Preparing map and place data](docs/data.md): the `data:prepare` flags for overviews, areas, traffic lights and parking, and search filters.
- [Transit](docs/transit.md): the trip-planning gateway, Transitous and departure boards.
- [Wayline server](docs/backend/README.md): the plan for the Rust backend, with its conventions, extension points and check commands.
- [Moving a server](docs/migration.md): steps a live server needs after a change.
- [Contributing](CONTRIBUTING.md): how to report bugs, suggest ideas and send pull requests.
- [Claude on GitHub](docs/claude-github-action.md): the Claude review and `@claude` workflows, and how they're set up.
- The [README](README.md#documentation) lists the rest of the docs.
