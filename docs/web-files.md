# The web app's files, by feature

Where each part of the web app is in [src/](../src), so you can open the right file without searching. File names leave out `.ts`. `npm test` checks that every file here exists and that no file of `src/` is missing.

Most files start with a comment that says what they do. Tests are in [tests/](../tests) under the same name (`tests/transit.test.ts` for `transit`); where there is none, `rg -l "src/transit" tests` finds the ones that load a file.

| Working on | Files | Read first |
| --- | --- | --- |
| The page as a whole: what is open, and how the parts are joined | `main` (long: go in by function name), `address-bar` (history and links), `load-failures` and `stale-build` (a part of the app that doesn’t arrive, such as after an update), `keyboard-shortcuts`, `ui` (buttons and icons), `tooltips`, `scroll-arrows` | [architecture](architecture.md), [keyboard](google-maps/accessibility-and-keyboard.md) |
| Settings of a region and of a visitor | `region`, `region-time` (time zones), `language`, `distance-units`, `start-view` | [architecture](architecture.md) |
| Search box and results | `search-panel`, `recent-searches`, `place-results` (rows), `cuisine-filter`, `address`, `map-links` (links to other maps pasted into a search box) | [search](google-maps/search.md) |
| Finding and ranking places | `place-search`, `world-search`, `places` (the place list, and what a place is), `place-index-fields` (text and address matching), `server-geocode` | [search](google-maps/search.md) |
| Asking the server | `server-api`, `server-area`, `live-connection` (a stream of vehicles), `time-limit` | [API](backend/api.md) |
| Place pages | `place-detail` (builds the page), `place-tabs`, `place-cover`, `place-description`, `place-rows`, `place-hours`, `browse-hours`, `good-to-know`, `place-presentation`, `place-sheet` (phones), `place-refresh`, `osm-details` | [place pages](google-maps/place-pages.md) |
| Countries, cities and neighbourhoods | `areas`, `admin-areas`, `locality-details`, `weather`, `area-weather` | [place pages](google-maps/place-pages.md) |
| Photos | `place-media`, `place-photos`, `photo-viewer`, `photo-zoom`, `photo-map`, `preview-gallery`, `commons-file`, `commons-live`, `commons-upload`, `uploaded-photos`, `wikimedia-auth`, `panoramax` | [photos](commons-photos.md) |
| Reviews | `place-reviews`, `reviews`, `review-item`, `review-key`, `mangrove`, `mangrove-link` | [place pages](google-maps/place-pages.md) |
| Suggesting edits and adding places | `contribute`, `place-editor`, `place-types`, `type-questions`, `hours-editor`, `phone`, `osm-api`, `osm-login`, `osm-logo`, `client-ids`, `report-turn` (the form for a wrong turn), `turn-reports` (what its note says, and the turns saved for later), `saved-turns` (the line that opens them) | [contributions](contributions.md) |
| The full map editor | `editor/editor`, `editor/editor-map`, `editor/editor-layers`, `editor/editor-fields`, `editor/presets`, `editor/actions`, `editor/osm-graph`, `editor/osm-change`, `editor/loaded-tiles`, `editor/geometry`, `editor/validate` | [contributions](contributions.md) |
| Saved places and Recents | `saved-lists`, `saved-lists-ui`, `saved-import` (places read from a file), `list-sync`, `recents` | [saved and Recents](google-maps/saved-recents-sharing.md) |
| Accounts | `account`, `account-api`, `account-settings`, `account-picture`, `account-picture-rules`, `list-sync-settings`, `passkey-key` | [accounts](accounts.md) |
| Directions | `directions-panel`, `route-stops`, `route-suggestions`, `route-presentation` (a trip's card and steps), `route-link`, `route-gpx`, `leave-reminder` (the calendar file for "arrive by"), `mode-times`, `trip-clock`, `trip-coverage`, `station-exit`, `route-search`, `route-search-core` (places along a route) | [directions](google-maps/directions-and-navigation.md) |
| Routing engines | `routing` (picks one), `valhalla`, `route-avoid` (what a route keeps away from), `motis` | [navigation](navigation.md) |
| Turn-by-turn guidance | `navigation`, `navigation-start`, `navigation-core`, `drive-guidance`, `drive-alerts`, `drive-alert-settings`, `road-alerts`, `landmarks`, `arrival` | [navigation](navigation.md) |
| Transit | `transit`, `departure-board`, `transit-lines`, `rail-lines`, `rail-line-layout`, `live-transit`, `vehicle-trips`, `vehicle-icons` | [transit](transit.md) |
| The map itself | `map-view` (the map on the page, from createMap), `map-renderer` (MapView, the interface the rest of the app calls, and route lines), `no-map`, `map-scale`, `keyboard-pan`, `device-location`, `pmtiles-protocol`, `sparse-basemap`, `tile-loading`, `map-cells` (overlays in grid cells) | [architecture](architecture.md) |
| Map style | `map-style`, `map-style-layers`, `map-palette`, `map-detail`, `street-names`, `side-streets`, `route-badges` | [the map](google-maps/map.md) |
| Streets close in | `street-tiles`, `street-markings`, `path-style`, `device-streets`, `device-streets.worker` | [the map](google-maps/map.md) |
| Pins and what is under the pointer | `pin-placement` (which pins and names fit), `pin-labels` (their words), `map-pin-layer` (draws them), `poi-symbols`, `pin-animation`, `server-pins`, `map-place-preview`, `map-details` (traffic lights, parking), `ground-areas` (lots, spots and squares on the web map), `micro-details` (manholes, planters, fountains, bike parking, speed bumps), `indoor`, `facility-icons` | [the map](google-maps/map.md) |
| Layers menu | `map-layers`, `map-layers-ui`, `map-overlays`, `map-overlay-style`, `credit-button` | [layers](google-maps/layers-and-street-view.md) |
| Map menu, dropped pin and measuring | `map-menu`, `map-context-menu`, `dropped-pin`, `parking` ("Where I parked"), `parking-start` (what it needs before the app starts), `parking-pin` (its pin on the map), `measure-tool`, `map-measure` | [map menu](google-maps/map-menu-and-measure.md) |
| Sharing and embedding | `share`, `embed`, `embed-code` | [saved, Recents and sharing](google-maps/saved-recents-sharing.md) |
| Offline maps | `offline`, `offline-menu`, `offline-store`, `offline-db`, `offline-map`, `offline-places`, `offline-places.worker`, `offline-answers` | [offline](google-maps/settings-timeline-offline.md) |

Styles are in the CSS file of the same name where a part has one, and otherwise in [src/styles/](../src/styles). `style.css` lists those files and says what each holds.

A test that needs a page and a server can use `browserPage()` from [browser-page.ts](../tests/helpers/browser-page.ts).
