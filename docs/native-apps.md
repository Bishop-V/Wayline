# Native apps (Android and iOS)

Wayline's Android and iOS apps are built in step, modelled on the Google Maps app for layout and behaviour ([Google Maps reference](google-maps/apps-navigation-ai.md)) using native controls (Jetpack Compose with Material 3 on Android, SwiftUI on iOS) and Wayline's own look. Neither app uses proprietary SDKs or city-specific defaults.

Every pull request that changes either app updates its row in the table below. Status values are **Done**, **Partly**, and **Not yet**.

| Feature | Android | iOS | Notes |
| --- | --- | --- | --- |
| Vector map (light and dark, shared web style & `config/region.json`) | Done | Done | Both apps draw the web style via MapLibre Native from the exported JSON in `android/app/src/main/assets/styles/`. |
| User location & follow mode (native location, no proprietary SDKs) | Done | Done | Android uses the platform location service; iOS uses Core Location. |
| Dropped pin (long press & reverse geocode) | Done | Done | Both apps drop a pin on a long press and name it via `api/v1/reverse-geocode`. |
| Place search & quick categories (`Restaurants`, `Coffee`, `Parks`, `Transit`) | Done | Done | Both apps use `api/wayline/v1/search` and `/search/suggest` (falling back to `api/v1/geocode`), preserve server ranking including worldwide results, keep on-device recent searches (remove one / clear all), show a results list sheet with map pins, "Search this area" on viewport move, and filter chips (`Open now`, `Rating`, `Price`, `Category`). |
| Home screen (three-tab bottom bar & draggable sheets) | Done | Done | Both apps have `Explore`, `You`, and `Contribute` bottom tabs, rounded draggable sheets with small/half/full stops docked above the bar, account icon in the search bar, location and directions buttons, and Back handling shared in core. |
| Place sheet (details, hours, accessibility, contacts, `Good to know`, departures) | Done | Done | Both apps lay the sheet out like the web place page: a cover photo, `Overview`, `Reviews` and `About` tabs, fields grouped on cards, Wikimedia Commons photos with their credits (`/api/wayline/v1/places/{id}/photos`), Mangrove reviews with the ratings summed up and each review's licence (`/places/{id}/reviews`), station departures grouped by kind of service, and `Directions`, `Start`, `Call` and `Share` docked at the bottom, each shown only when it works. Writing reviews and saving places come with accounts in the apps. |
| Directions (driving, transit, walking, cycling) | Done | Done | Both apps plan street routes through `api/wayline/v1/routes/navigation` (falling back to the Valhalla proxy, then `api/v6/plan`) and transit through `api/v6/plan`, as the web app does. Start, added stops (reorder, remove), destination and swap on top; mode tabs show each mode's quickest time; up to three alternatives on the map, tap one to pick it; a step list that shows each step on the map; transit rides with line, direction, platform and stop count; Leave now, Depart at, Arrive by, avoid tolls, highways and ferries, and wheelchair accessible trips. |
| Turn-by-turn navigation (Ferrostar adapter) | Partly | Partly | Both apps have Start on driving/cycling/walking routes, maneuver banner, ETA/remaining bottom bar, bearing-follow & overview camera, spoken instructions with mute, automatic rerouting, shared `NavigationEngine` adapter (built-in engine matching Ferrostar's OSRM rules, tested by identical recorded test drives), and background location (Android foreground service, iOS `UIBackgroundModes: location`). Direct Ferrostar SDK swap-in is documented in [navigation.md](navigation.md). |
| Layers (map types & map details) | Not yet | Not yet | No layers picker yet. |
| Saved lists & recent places (`You` tab) | Not yet | Not yet | No saved places, lists, or recent places yet. |
| Offline map areas (download, browse, offline search) | Not yet | Not yet | No offline area downloads yet. |
| Contribute (edits, missing places, photos, reviews) | Not yet | Not yet | No contribution flows yet. |
| Account sign-in & sync | Not yet | Not yet | No native sign-in or sync yet. |
