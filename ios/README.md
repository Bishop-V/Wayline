# Wayline for iOS

A native iOS app for Wayline, written in Swift with SwiftUI and [MapLibre Native](https://maplibre.org/projects/native/). It is built in step with the [Android app](../android/README.md): the same features, the same server and the same map.

This first version shows the map in light and dark, searches places and quick categories (`Restaurants`, `Coffee`, `Parks`, `Transit`), downloads map areas for offline browsing and place search (Wi-Fi only by default, with a mobile-data switch), opens a place sheet with OSM details (hours, wheelchair access, contacts, `Good to know` facts), photos, reviews and transit departures, drops a pin on a long press, follows your location, plans driving, transit, walking and cycling trips, and gives spoken turn-by-turn guidance.

## What it shares with the other apps

- **Map style:** the app bundles the web style from `android/app/src/main/assets/styles/`, the same files the Android app uses. `npm run android:style` writes them.
- **Region:** the app bundles `config/region.json`, so the map extent and the areas with search, routing and transit match the web and Android apps.
- **Server endpoints:** the same ones the Android app uses, all in `Core/Sources/WaylineCore/WaylineApi.swift`.

## Building

You need a Mac with Xcode 16 or newer, and [XcodeGen](https://github.com/yonaskolb/XcodeGen) to make the project from `project.yml`.

```sh
cd ios
swift test --package-path Core
brew install xcodegen
xcodegen
open Wayline.xcodeproj
```

To build from the command line, as the checks do:

```sh
xcodebuild build -project Wayline.xcodeproj -scheme Wayline \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO
```

The app uses the public demo server by default. To point it at your own server, add `WAYLINE_SERVER=https://example.org/wayline/` to the `xcodebuild` command, or change that build setting in `project.yml`.

Without a Mac, open a pull request: the **iOS app** workflow runs the tests and builds the app on GitHub when `ios/` or a file it shares changes.

## Screenshots

The **App screenshots** workflow walks through the map, the layers sheet, a search, a place and its directions on an iPhone simulator, in light and dark, and keeps the pictures as the workflow run's `ios-screenshots` download. The answers come from a stand-in server, `tests/apps/stub-server.mjs`, with made-up places around the region's centre and a blank map, so the pictures show the app's own screens. To run the walk yourself:

```sh
node tests/apps/stub-server.mjs &
tests/apps/ios-walk.sh   # on a Mac with Xcode and XcodeGen
```

The pictures land in `screenshots/`.

## Layout

- `Core/`: a Swift package without UI for the server API, trip models, place details, opening hours, map style, PMTiles/MVT offline extraction, and region rules. Its files and tests have the same names and cases as `android/core`.
- `App/`: the iOS app. `UI/WaylineMap.swift` wraps MapLibre, `Offline/OfflineManager.swift` and `UI/OfflineAreasScreen.swift` manage downloaded map areas, `UI/MapViewModel.swift` holds the screen's state, and `UI/WaylineScreen.swift` lays out the search bar, sheets and buttons, each named after its Android twin.

## Privacy

The app has no proprietary SDKs, analytics or tracking. Location comes from Core Location and is only used on the device and in the requests the person makes, such as a trip from where they are.

## Not yet

Saved lists, layers and editing. See [Native apps](../docs/native-apps.md) for feature parity with Android.
