# Contributing to Wayline

Thanks for helping. Wayline is an open-source map built on OpenStreetMap, and fixes, ideas and new features are all welcome.

## Get it running

For a first look, [run it on the made-up town](docs/code-tour.md), which also says where things are in the code. With real map data, follow [Run it locally](README.md#run-it-locally) in the README. It covers the tools you need, preparing map data for one region, and starting the dev server.

## Report a bug or suggest an idea

Open a [GitHub issue](https://github.com/Bishop-V/Wayline/issues). For a bug, say what you did, what you expected and what happened, and add the city or coordinates, your browser or device, and a screenshot if it helps. Look through open issues first in case someone has already raised it.

Wrong data on the map, such as a missing shop or the wrong opening hours, belongs in OpenStreetMap itself. You can fix it from Wayline's place pages or on [openstreetmap.org](https://www.openstreetmap.org/).

## Propose a change

1. Fork the repo and make a branch with a short, descriptive name.
2. Read [AGENTS.md](AGENTS.md). It holds the rules every change follows, whether a person or a coding agent writes it: work in any city, no Google names or assets, labels that never overlap, and notes in `docs/google-maps/` when a change follows Google Maps.
3. Run the checks for what you changed:
   - Web: `npm run check`, `npm test` and `npm run build`.
   - Server (`server/`): `cargo xtask check`.
   - Android (`android/`): `./gradlew --stacktrace :core:test :app:assembleDebug :app:lintDebug`.
   - iOS (`ios/`, on a Mac with Xcode and XcodeGen): `swift test --package-path ios/Core`, then build the app as [ios/README.md](ios/README.md) says.

   On a pull request, GitHub runs the same checks, but only for the parts it changes: a change to the web app alone doesn't wait for the server, its container image, Nix or the Android app.
4. Open a pull request against `main` (`stable` and `unstable` move by themselves). Say what changed, why, and how you tested it, and link the GitHub issue it fixes (for example, `Fixes #123`). Add a screenshot for anything visible.

For a large change, open an issue first so we can agree on the approach before you spend time on it.

## Licence

Wayline is under `GPL-3.0-or-later`. By sending a pull request you agree that your work is released under the same licence. See [LICENSE](LICENSE).
