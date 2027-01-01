# Notes for contributors and coding agents

The one place for Wayline's code and contributor rules. Claude Code reads it directly, and `.github/copilot-instructions.md` points here. It's read at the start of every job, so keep it short: put detail in `docs/` and link to it.

## Find the code

- **Web app:** [docs/web-files.md](docs/web-files.md) lists the files of `src/` by feature, with the page to read first.
- **Server:** [docs/code-tour.md](docs/code-tour.md#the-servers-crates) lists the crates. Each crate's `README.md` has its endpoints and settings.
- **Search with `rg` or `git grep`, and name the part you need:** `rg -n postcode server/crates/wayline-search`, `rg -n weather src tests`. The docs and the phone apps match most words too.
- **Generated files, lists of data, lock files and old notes are left out of `rg` results.** [.ignore](.ignore) lists them. To look in one, name it: `rg '"amenity/cafe"' src/place-types.json`, or `rg -A20 'RouteRequest:' clients/typescript/schema.d.ts` for the API's types. Plain `grep -r` still reads them all.
- **Don't open or edit a generated file.** Change what it's built from and run its script. `git diff` only says that one changed ([.gitattributes](.gitattributes)); `git diff --text` shows how.
- **In a long file, read only the part you need.** `rg -n '^## ' docs/google-maps/search.md` gives a page's sections, and `rg -n '^(export |async )?function' src/main.ts` a file's functions.

## Rules for every change

- **Any city.** Every feature must work in any city. City or region values belong only in `config/region.json`, never in shared code, defaults or map bounds.
- **No Google names, assets or map data.** Don't use Google product names for Wayline features ("Street photos", not "Street View"). Match behaviour and placement, never Google's text, icons, fonts, colours or images; icons come from Lucide or are drawn in the same style. Never copy facts from Google Maps into OpenStreetMap: screenshots are only for style and behaviour.
- **Map labels must never overlap.**
- **Server steps.** A change that a live server needs more than a pull and a build for adds its steps to [docs/migration.md](docs/migration.md), and a dated line under **Unreleased**, **Upgrade steps** in [server/CHANGELOG.md](server/CHANGELOG.md), in the same pull request ([how to write it](docs/backend/releases.md#the-changelog)). Servers on `unstable` get it before a release does.
- **Public references only.** Commit messages, pull requests, branch names, comments and docs may refer only to public GitHub issues and pull requests (`#123`), never to ids or links from private trackers, chats or notes. The one exception is a branch name, which may keep the Linear issue number that Linear puts in the names it makes.
- **Keep the README short.** [README.md](README.md) is the front page for people. Feature detail, setup and server steps go in `docs/`, and rules go here.
- **Web files.** A new file in `src/` gets a place in [docs/web-files.md](docs/web-files.md). `npm test` checks it.

## Matching Google Maps

Wayline follows Google Maps for where things are and how they behave, in its own look. [docs/google-maps/](docs/google-maps/README.md) records what Google Maps does and where Wayline stands.

- **Read first.** Before changing search, place pages, the map style, layers, directions, Recents, saved places, the map menu, editing or keyboard handling, read the matching sections there.
- **Record what you match, in the same pull request:** what Google Maps does, where it was seen and the date, with a source link (Google's own pages first, then reliable news). Something seen in Google Maps or in a screenshot goes in the [observations](docs/google-maps/observations.md).
- **Record Wayline's stance:** **Matches**, **Partly**, **Won't match** (a choice, with the reason), **Doesn't match** (nobody has decided) or **Not checked** ([what they mean](docs/google-maps/README.md#how-to-use-these-notes)). Wayline doesn't have to match everything. If there's no reason, say plainly that it doesn't match.
- **Keep the "Wayline today" entries current** when a change alters a feature they describe.

## Branches, commits and merging

- **One branch, one change.** Branch from `main`, name the branch after the change (`fix-search-order`), and open the pull request against `main`. A branch name that Linear made, with its `way-` number, is fine; a check fails on any other tracker's number in the name.
- **Don't stack.** Never merge one working branch into another. When a change needs an open pull request, wait for it to merge, then branch from `main`.
- **Squash merges only.** The branch is deleted when it merges; don't push to it again.
- **Never push to `stable` or `unstable`.** They move by themselves. Merging a release pull request (`Release wayline X.Y.Z`) publishes that version ([releases](docs/backend/releases.md#making-a-release)).
- **Say when a tool wrote it.** A coding agent's commit has a bot as its author or a `Co-authored-by` line naming the tool.

## Verification before merging

Run what matches your change (the same as `.github/workflows/checks.yml`). While you work, run one test file: `node --test tests/transit.test.ts`, or `cargo test -p wayline-search` in `server/`.

- **Web:** `npm run check`, `npm test` and `npm run build`.
- **How streets, sidewalks, crossings or paths draw:** look at the before and after pictures that the [Street pictures](.github/workflows/street-pictures.yml) job keeps in its `street-pictures` artifact. [street-pictures.mjs](scripts/street-pictures.mjs) takes them on your own computer. When someone reports a problem at a place, add it to [street-pictures.json](scripts/street-pictures.json).
- **Server:** `cd server && cargo xtask check`. After changing an API type or route, run `cargo xtask spec` there and `npm run api:types` at the root, and commit `server/openapi.json` and `clients/typescript/`.
- **Android:** `cd android && ./gradlew --stacktrace :core:test :app:assembleDebug :app:lintDebug`
- **iOS:** needs a Mac with Xcode; without one, the iOS app workflow runs these on the pull request.
  - `swift test --package-path ios/Core`
  - `cd ios && xcodegen && xcodebuild build -project Wayline.xcodeproj -scheme Wayline -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO`
- **Added files:** a check fails on a new file over 5 MB or on build output (`node scripts/check-added-files.mjs origin/main`). To keep one on purpose, add it to [.github/allowed-files.txt](.github/allowed-files.txt) with the reason.

## Server

Read the crate's `README.md` and the matching part of [Extending the server](docs/backend/extending.md) first.

- Crates depend only on lower layers, and modules never on each other; shared interfaces belong in `wayline-kit`. Register a new crate's layer in `server/xtask/src/boundaries.rs` and in [the server design](docs/backend/design.md#crates-and-their-boundaries).
- No `unsafe`.
- Keep search text, coordinates, place and account IDs, addresses and tokens in `wayline_kit::Private`, and never log them ([privacy rules](docs/backend/operations.md#privacy-rules)).
- Changes inside API v1 only add.
- Test fixtures come from several places, not one city.
- A new endpoint, setting, error or adapter comes with tests and an update to its crate's `README.md`.
- Dependency versions go in `[workspace.dependencies]` in `server/Cargo.toml`. Commit `Cargo.lock`, and keep licences within `deny.toml`.
- Leave the generators' `// cargo xtask new-…` marker lines in place.

## Android and iOS apps

- Build each feature for both apps, in one pull request where possible, and update the table in [docs/native-apps.md](docs/native-apps.md) in every pull request that changes either.
- Logic that isn't UI goes in the server API, or in plain modules with matching names, inputs and test cases in `android/core` and the iOS core package.
- Model layout and behaviour on the Google Maps app ([notes](docs/google-maps/apps-navigation-ai.md)), with native controls (Jetpack Compose with Material 3, SwiftUI) and Wayline's own look.
- Use platform location and open libraries only, no proprietary SDKs.

The [README](README.md#documentation) lists the rest of the docs.
