# Wayline for Android

A native Android app for Wayline, written in Kotlin with Jetpack Compose and [MapLibre Native](https://maplibre.org/projects/native/). It talks to the same Wayline server as the web app and draws the same map.

This first version shows the map in light and dark, searches places and quick categories (`Restaurants`, `Coffee`, `Parks`, `Transit`), downloads map areas for offline browsing and place search (Wi-Fi only by default, with a mobile-data switch), opens a place sheet with OSM details (hours, wheelchair access, contacts, `Good to know` facts), photos, reviews and transit departures, drops a pin on a long press, follows your location, plans driving, transit, walking and cycling trips, and gives spoken turn-by-turn guidance.

## What it shares with the web app

- **Map style:** `app/src/main/assets/styles/` holds the web style from `src/map-style.ts`, written out as JSON. After changing the map style, run `npm run android:style` in the repository root and commit the result. `npm test` fails while the copies are out of date.
- **Region:** the build copies `config/region.json` into the app, so the map extent and the areas with search, routing and transit match the web app.
- **Server endpoints:** search, dropped pins and place details use `api/wayline/v1/search`, `/search/suggest`, `/reverse` and `/places/{id}` (MOTIS's `api/v1/geocode` and `api/v1/reverse-geocode` only stand in on a site whose server has no search module), street trips use `api/wayline/v1/routes/navigation` and `api/v6/plan`, and transit trips and departure boards use `api/wayline/v1/trips` and `api/wayline/v1/transit/departures`, all relative to the site's address. The map archive is found through `offline-assets.json`, because the web build names it after its contents.

## Building

You need JDK 17 or newer and the Android SDK (Android Studio installs both).

```sh
cd android
./gradlew :core:test :app:assembleDebug
```

The APK is in `app/build/outputs/apk/debug/`. Every pull request also builds it on GitHub, under **Actions > Checks > wayline-android-debug**.

The app uses the public demo server by default. To point it at your own server:

```sh
./gradlew :app:assembleDebug -PwaylineServer=https://example.org/wayline/
```

## Screenshots

The **App screenshots** workflow walks through the map, the layers sheet, a search, a place and its directions on an Android emulator, in light and dark, and keeps the pictures as the workflow run's `android-screenshots` download. The answers come from a stand-in server, `tests/apps/stub-server.mjs`, with made-up places around the region's centre and a blank map, so the pictures show the app's own screens. To run the walk yourself:

```sh
node tests/apps/stub-server.mjs &
tests/apps/android-walk.sh   # with an emulator running
```

The pictures land in `screenshots/`.

## Checks on an emulator

The **Android app tests** workflow drives the app on an emulator and fails with the reason. It runs on pull requests that touch the app or its tests, daily on `main` and by hand. A pull request runs one Android version. The daily and manual runs add the oldest and newest the app supports. It isn't a required check.

| Check (`app/src/androidTest/…/checks`) | What has to be true |
| --- | --- |
| `LaunchTest` | The app opens, the map draws, and it neither crashes nor stops responding |
| `SearchTest` | Search by typing and by category, clearing it, and opening a place |
| `PlacePageTest` | The place page's rows and buttons are there and do something |
| `DirectionsTest` | A route shows, the four travel modes switch, and Back returns the way it came |
| `SavedPlaceTest` | A saved place is still saved after the app is closed and opened again |
| `LayersTest` | A layer changes the map, and switching it off changes it back |
| `DisplayTest` | Rotation, dark mode and the largest text lose, cut off or overlap nothing |
| `ServerDownTest` | With the server unreachable there's a plain message and no crash |
| `AccessibilityTest` | Each main screen passes Google's open source [Accessibility Test Framework](https://github.com/google/Accessibility-Test-Framework-for-Android) (names on controls, touch size, contrast) |

Each check runs on its own, in a freshly cleared app, so one failure or crash doesn't hide the others. The run's page lists every result, and a failure's screenshot, screen recording and app log are in its `android-tests-api…` download. Everything comes from the stand-in server, whose map repeats one pattern of water, park and streets everywhere, so the checks work for any region. To run them yourself, with an emulator running:

```sh
STUB_CHECKS=1 node tests/apps/stub-server.mjs &
(cd android && ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest -PwaylineServer=http://10.0.2.2:8787/)
tests/apps/android-checks.sh              # or one class: tests/apps/android-checks.sh LayersTest
```

Failures land in `check-results/`. The script clears the app's data on that emulator.

## Layout

- `core/`: plain Kotlin for the server API, trip models, map style, PMTiles/MVT offline extraction, and region rules. Its tests run without Android.
- `app/`: the Android app. `ui/WaylineMap.kt` wraps MapLibre, `offline/OfflineManager.kt` and `ui/OfflineAreasScreen.kt` manage downloaded map areas, `ui/MapViewModel.kt` holds the screen's state, and `ui/WaylineScreen.kt` lays out the search bar, sheets and buttons.

## F-Droid

The app has no Google Play Services or other proprietary libraries. Location comes from Android's own location service, and the build leaves out the dependency metadata block that F-Droid rejects. Before a first release, choose the final application ID (now `io.github.bishop_v.wayline`), add a release signing setup, and write the F-Droid metadata.

## Not yet

Layers and editing. Android and iOS are built in step; see [Native apps](../docs/native-apps.md) for current feature parity.
