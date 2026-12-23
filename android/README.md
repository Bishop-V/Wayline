# Wayline for Android

A native Android app for Wayline, written in Kotlin with Jetpack Compose and [MapLibre Native](https://maplibre.org/projects/native/). It talks to the same Wayline server as the web app and draws the same map.

This first version shows the map in light and dark, searches places and quick categories (`Restaurants`, `Coffee`, `Parks`, `Transit`), downloads map areas for offline browsing and place search (Wi-Fi only by default, with a mobile-data switch), opens a place sheet with OSM details (hours, wheelchair access, contacts, `Good to know` facts) and transit departures, drops a pin on a long press, follows your location, and plans driving, transit, walking and cycling trips.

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

## Layout

- `core/`: plain Kotlin for the server API, trip models, map style, PMTiles/MVT offline extraction, and region rules. Its tests run without Android.
- `app/`: the Android app. `ui/WaylineMap.kt` wraps MapLibre, `offline/OfflineManager.kt` and `ui/OfflineAreasScreen.kt` manage downloaded map areas, `ui/MapViewModel.kt` holds the screen's state, and `ui/WaylineScreen.kt` lays out the search bar, sheets and buttons.

## F-Droid

The app has no Google Play Services or other proprietary libraries. Location comes from Android's own location service, and the build leaves out the dependency metadata block that F-Droid rejects. Before a first release, choose the final application ID (now `io.github.bishop_v.wayline`), add a release signing setup, and write the F-Droid metadata.

## Not yet

Saved lists, layers, photos and editing. Android and iOS are built in step; see [Native apps](../docs/native-apps.md) for current feature parity.
