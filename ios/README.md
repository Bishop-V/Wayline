# Wayline for iOS

A native iOS app for Wayline, written in Swift with SwiftUI and [MapLibre Native](https://maplibre.org/projects/native/). It is built in step with the [Android app](../android/README.md): the same features, the same server, and the same map.

The app itself is still to come. This folder holds its shared code so far.

## Layout

- `Core/`: a Swift package without UI for the server API, trip models, place details, opening hours, map style and region rules. Its files and tests have the same names and cases as `android/core`, so a change to one has an obvious place in the other.

## What it shares with the other apps

- **Map style:** the app reads the web style from `android/app/src/main/assets/styles/`, the same files the Android app uses. `npm run android:style` writes them.
- **Region:** `config/region.json`, as on the web and Android.
- **Server endpoints:** the same ones the Android app uses, all in `Core/Sources/WaylineCore/WaylineApi.swift`.

## Checks

You need a Mac with Xcode 16 or newer.

```sh
swift test --package-path ios/Core
```

Without a Mac, open a pull request: the **iOS app** workflow runs the same checks on GitHub when `ios/` or a file it shares changes.
