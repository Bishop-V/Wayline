# Native apps (Android and iOS)

Wayline's Android and iOS apps are built in step, modelled on the Google Maps app for layout and behaviour ([Google Maps reference](google-maps/apps-navigation-ai.md)) using native controls (Jetpack Compose with Material 3 on Android, SwiftUI on iOS) and Wayline's own look. Neither app uses proprietary SDKs or city-specific defaults.

Every pull request that changes either app updates its row in the table below. Status values are **Done**, **Partly**, and **Not yet**.

| Feature | Android | iOS | Notes |
| --- | --- | --- | --- |
| Vector map (light and dark, shared web style & `config/region.json`) | Done | Not yet | Android draws the web style via MapLibre Native using exported JSON in `android/app/src/main/assets/styles/`. |
| User location & follow mode (native location, no proprietary SDKs) | Done | Not yet | Android uses the platform location service. |
| Dropped pin (long press & reverse geocode) | Done | Not yet | Android supports long press to drop a pin and reverse geocode via `api/v1/reverse-geocode`. |
| Place search & quick categories (`Restaurants`, `Coffee`, `Parks`, `Transit`) | Partly | Not yet | Android has search and quick category chips; no suggestions, recent searches, filters, or results list yet. |
| Home screen (three-tab bottom bar & draggable sheets) | Not yet | Not yet | Android currently has a floating search bar and selection-triggered bottom sheets. |
| Place sheet (details, hours, accessibility, contacts, `Good to know`, departures) | Partly | Not yet | Android has OSM details, hours, wheelchair badge, contacts, `Good to know`, transit departures, and share; no tabs, photos, reviews, or docked action bar yet. |
| Directions (driving, transit, walking, cycling) | Partly | Not yet | Android plans single-destination trips across all four modes via `api/v6/plan`; no multi-stop, route options, or full alternatives controls yet. |
| Turn-by-turn navigation (Ferrostar) | Not yet | Not yet | Planned on top of Ferrostar and the Wayline server routing API. |
| Layers (map types & map details) | Not yet | Not yet | No layers picker yet. |
| Saved lists & recent places (`You` tab) | Not yet | Not yet | No saved places, lists, or recent places yet. |
| Offline map areas (download, browse, offline search) | Not yet | Not yet | No offline area downloads yet. |
| Contribute (edits, missing places, photos, reviews) | Not yet | Not yet | No contribution flows yet. |
| Account sign-in & sync | Not yet | Not yet | No native sign-in or sync yet. |
