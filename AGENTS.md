# Notes for contributors and coding agents

This file is the single source of truth for Wayline's codebase and contributor rules. Claude Code reads it directly, and `.github/copilot-instructions.md` points here.

## Product and codebase invariants

- **Any city:** every feature must work in any city. Never add Calgary-only (or single-city) data, map bounds, or defaults to shared code; regional values belong only in `config/region.json`.
- **No Google names, assets, or map data:**
  - Don't use Google product names for Wayline features (for example, use "Street photos", not "Street View").
  - Match behaviour and placement, never copy Google's text, icons, fonts, colours, or images. Icons come from Lucide or are drawn in the same style.
  - Never copy facts from Google Maps into OpenStreetMap. Screenshots are only for style and behaviour reference.
- **Map labels must never overlap.**
- **Server migration notes:** every change that requires more than a pull and a build on a live server must add its steps to [docs/migration.md](docs/migration.md), and a dated line under **Unreleased**, **Upgrade steps** in [server/CHANGELOG.md](server/CHANGELOG.md), in the same pull request. Servers on the `unstable` branch get the change before a release does ([how to write it](docs/backend/releases.md#the-changelog)).
- **Public references only:** commit messages, pull request titles and descriptions, branch names, code comments and docs may refer only to public GitHub issues and pull requests (`#123`). Never include ids or links from private trackers, chats or notes, because other contributors can't open them.
- **Keep the README short.** [README.md](README.md) is the front page for people: what Wayline is, how to run it locally, and links to the docs. Put feature detail, setup and server steps in `docs/`, and rules for contributors and coding agents here.

## Searching the code

- **Use `rg` or `git grep`, and name the part you need:** `rg -n postcode server/crates/wayline-search`, `rg -n weather src tests`. The docs and the phone apps match most words too.
- **Generated files, lists of data, lock files and old notes are left out of `rg` results.** [.ignore](.ignore) lists them. To look in one, name it: `rg '"amenity/cafe"' src/place-types.json`, or `rg -A20 'RouteRequest:' clients/typescript/schema.d.ts` for the API's types. Plain `grep -r` still reads them all.
- **Don't open or edit a generated file.** Change what it's built from and run its script. `git diff` only says that one changed ([.gitattributes](.gitattributes)); `git diff --text` shows how.

## Branches, commits and merging

- **One branch, one change.** Branch from `main`, name the branch after the change (`fix-search-order`), and open the pull request against `main`. The [Branch name check](.github/workflows/branch-name.yml) fails on a private tracker's issue number.
- **Don't stack.** Never merge one working branch into another. When a change needs work from an open pull request, wait for that one to merge, then branch from `main`.
- **Squash merges only.** Every pull request becomes one commit on `main`, and its branch is deleted when it merges. Don't push to a merged branch; start a new one.
- **`stable` and `unstable` move by themselves.** Never push to them. Merging a release pull request (`Release wayline X.Y.Z`) publishes that version ([releases](docs/backend/releases.md#making-a-release)).
- **Say when a tool wrote it.** A commit made by a coding agent has a bot as its author or a `Co-authored-by` line naming the tool.

## Google Maps behaviour is reference material

Wayline follows Google Maps for where things are and how they behave, in its own look. Google doesn't publish its source or most of its rules, so we keep our own record in [docs/google-maps/](docs/google-maps/README.md).

- **Read first.** Before changing search, place pages, the map style, layers, directions, Recents, saved places, the map menu, editing, or keyboard handling, read the matching page in `docs/google-maps/`.
- **Always document what you match.** Any change that copies or matches a Google Maps behaviour must also record that behaviour in `docs/google-maps/` in the same pull request: what Google Maps does, where it was seen, and the date. Cite a source link (Google's help pages, blog, or developer docs first, then reliable news), or, when it came from looking at Google Maps or from a screenshot someone shared, add it to [observations.md](docs/google-maps/observations.md) as an observation.
- **Record Wayline's stance.** Wayline doesn't have to match Google Maps exactly. Every behaviour in those pages says whether Wayline **Matches**, **Partly** matches, **Won't match** (a deliberate choice, with the reason), **Doesn't match** (no decision made), or is **Not checked** ([how to mark it](docs/google-maps/README.md#how-to-use-these-notes)). When a change decides not to follow a Google behaviour, record that and why in the same pull request. When you can't give a reason, say plainly that Wayline doesn't match it.
- **Keep "Wayline today" current.** When a change alters a feature listed in those pages, update its "Wayline today" entry and its stance too.

## Android and iOS apps

- **Build both apps in step.** Build each mobile feature for both Android and iOS, in one pull request where possible.
- **Share non-UI logic.** Put logic that isn't UI in the server API, or in plain modules with matching names, inputs and test cases in `android/core` and the iOS core package.
- **Follow the Google Maps app in Wayline's own look.** Model layouts and behaviour on the Google Maps app ([docs/google-maps/apps-navigation-ai.md](docs/google-maps/apps-navigation-ai.md)), using native controls (Jetpack Compose with Material 3 on Android, SwiftUI on iOS) and Wayline's own look (no Google names, icons, text, colours or images).
- **No proprietary SDKs, any city.** Use platform-native location and open libraries only, and keep regional values in `config/region.json`.
- **Keep the parity table current.** Update the feature table in [docs/native-apps.md](docs/native-apps.md) in every pull request that changes either app.

## Verification before merging

Run the checks that match your changes before opening or merging a pull request (matching `.github/workflows/checks.yml`):

- **Web changes:**
  - `npm run check`
  - `npm test`
  - `npm run build`
- **Changes to how streets, sidewalks, crossings or paths draw:** look at the pictures before merging. The [Street pictures](.github/workflows/street-pictures.yml) job on the pull request keeps real streets before and after the change side by side in its `street-pictures` artifact. To take them on your own computer, see [street-pictures.mjs](scripts/street-pictures.mjs), and add a place to [street-pictures.json](scripts/street-pictures.json) when someone reports a problem there.
- **Server changes (`server/`):**
  - `cd server && cargo xtask check`
  - After changing an API type or route, run `cargo xtask spec` in `server/` and `npm run api:types` at the repository root; commit the generated `server/openapi.json` and `clients/typescript/`.
- **Android changes (`android/`):**
  - `cd android && ./gradlew --stacktrace :core:test :app:assembleDebug :app:lintDebug`
- **iOS changes (`ios/`):** needs a Mac with Xcode; without one, the iOS app workflow runs these on pull requests.
  - `swift test --package-path ios/Core`
  - `cd ios && xcodegen && xcodebuild build -project Wayline.xcodeproj -scheme Wayline -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO`

Every pull request also runs the [Added files check](.github/workflows/added-files.yml), which fails on a new file over 5 MB or on build output such as `target/`, `dist/` or `node_modules/`. To run it, use `node scripts/check-added-files.mjs origin/main`. To keep such a file on purpose, add it to [.github/allowed-files.txt](.github/allowed-files.txt) with the reason.

For server changes, read the crate's `README.md` and [Extending the server](docs/backend/extending.md) for the relevant workflow.

Server-specific conventions:

- Crates depend only on lower layers, and modules never depend on each other; shared module interfaces belong in `wayline-kit`. Register a new crate's layer in `server/xtask/src/boundaries.rs` and in the table in [the server design](docs/backend/design.md#crates-and-their-boundaries).
- The workspace forbids `unsafe`.
- Keep search text, coordinates, place and account IDs, addresses and tokens in `wayline_kit::Private` and never log them ([privacy rules](docs/backend/operations.md#privacy-rules)).
- Changes inside API v1 are additive.
- No city-specific values in code, defaults or tests beyond fixtures from several places.
- A new endpoint, setting, error or adapter comes with tests and an update to its crate's `README.md`.
- Add dependency versions in the workspace `Cargo.toml` under `[workspace.dependencies]`, commit `Cargo.lock`, and keep licences within `deny.toml`.
- When using the module and endpoint generators, leave their `// cargo xtask new-…` marker lines in place.

## Other guides

- [Architecture](docs/architecture.md): how the map, search, place details, and offline downloads work.
- [Preparing map and place data](docs/data.md): the `data:prepare` flags for overviews, areas, traffic lights and parking, and search filters.
- [Transit](docs/transit.md): the trip-planning gateway, Transitous and departure boards.
- [Wayline server](docs/backend/README.md): the plan for the Rust backend, with its conventions, extension points and workflows.
- [Moving a server](docs/migration.md): steps a live server needs after a change.
- [Native apps](docs/native-apps.md): Android and iOS feature parity status.
- [Contributing](CONTRIBUTING.md): how to report bugs, suggest ideas and send pull requests.
- [Claude on GitHub](docs/claude-github-action.md): the Claude review and `@claude` workflows, and how they're set up.
- The [README](README.md#documentation) lists the rest of the docs.
