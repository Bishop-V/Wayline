# Layers and Street View

How Google Maps switches map types and extra layers, what each layer's colours mean, and how Street View works. Checked 2026-12-12.

## The Layers button

| Google Maps | Source | Wayline today |
|---|---|---|
| **Web:** the Layers button sits at the bottom left of the map. A click switches between Map and Satellite. Hovering it shows more choices, and **More** opens the Map details panel. | [Layers help (computer)][hc-layers] | **Matches.** Layers button at the bottom left with a quick row on hover and a Map details panel ([map-layers-ui.ts](../../src/map-layers-ui.ts), PR #42). |
| **Android:** the Layers button is at the top right. It offers the map type and map details. | [Layers help (Android)][hc-layers-android] | **Matches** in both apps: a round button at the top right, under the categories, opens a sheet with the map type and map details ([LayersUi.kt](../../android/app/src/main/kotlin/io/github/bishop_v/wayline/ui/LayersUi.kt), [LayersUi.swift](../../ios/App/UI/LayersUi.swift)). |
| A layer is shown greyed out where Google doesn't have enough data for the area. | [Layers help (computer)][hc-layers] | **Matches.** Traffic is greyed out everywhere (no free source). Globe view is disabled without a worldwide basemap. |
| Android can start in Satellite: Settings > "Start maps in satellite view". | [Layers help (Android)][hc-layers-android] | **Partly.** There is no such setting, but the last choices are remembered, in the browser and in both apps. |

## What the web panel offers

| Choice | Google Maps (web) | Wayline today |
|---|---|---|
| Map type | Default map or Satellite. | **Partly.** Map or Satellite (EOX Sentinel-2, about 10 m per pixel, soft at street level). |
| Terrain | Shows contour lines and grey height numbers. | **Partly.** Hillshading from Mapzen terrarium tiles. No contour lines or height numbers. |
| Traffic | Green means no delays, orange moderate, red slow (darker red slower). Incidents get icons; closures are dotted red lines. | **Won't match:** there is no free worldwide traffic source, so Traffic is shown greyed out. |
| Transit | Lines are usually drawn in the transit agency's own colours. Clicking a stop shows its departures. | **Partly.** Rail and transit lines from the basemap, plus the region's own rail shapes and departure boards. Wayline draws the lines from zoom 10, under the map's names. The layer colours running metro and tram track only; plain railways, yards and sidings stay the map's own pale tracks, so they don't stand out over the roads. The zoom Google Maps starts its lines at is **not checked**; 10 is where Biking and Traffic were seen to switch on. |
| Biking | Dark green: trails without cars. Green: bike lanes. Dotted green: bike-friendly roads. Dashed dark green: unpaved trails. | **Not checked.** Cycleways come from the basemap; compare their line styles with this legend. With the layer off, bike paths look like other paths until zoom 17, where a thin dashed green line marks them. |
| Street View | Blue lines show where Street View imagery exists. | **Won't match:** Google's imagery isn't open, so Wayline's **Street photos** layer shows Panoramax coverage instead, and a picture opens in Panoramax's viewer. |
| Name of the street-level layer | Google calls it "Street View". | **Won't match: name.** "Street View" is Google's trademark, so Wayline calls its layer **Street photos** and never uses Google's name for its own features. |
| Globe view | Shows the Earth as a globe when zoomed out. In Satellite, a 3D button at the lower right (below the compass) adds 3D buildings and imagery. Needs WebGL; weaker computers get a 2D mode. | **Partly.** Globe view with the worldwide basemap. No 3D buildings. |
| Without WebGL, for example in an older browser, Maps on a computer opens in a simpler "Lite mode" that leaves out 3D imagery and other features (checked 2026-12-24). | [Lite mode help][hc-globe] | **Won't match.** Wayline has one map, so there is only one to fix and test. A sentence in the map's place says the browser can't show it, and search, place pages and directions lists still work. |
| Air quality | Shows air quality on the map. | **Partly.** From Open-Meteo, European AQI in European countries and US AQI elsewhere. The legend shows only the scale for the map centre and updates as the map moves. |
| Travel time | Shows the area you can reach within a set time. | **Matches.** Valhalla isochrone, 15 or 30 minutes, walking or driving. |
| Wildfires | Shows active fires. | **Matches.** NASA GIBS fire hotspots. |

Source for the Google column: [Layers help (computer)][hc-layers]; Globe and 3D: [Globe help][hc-globe].

**Android differences:** Android's help lists Transit, Traffic, Bicycling, Street View, Raised buildings (3D buildings instead of flat) and Air quality ([Layers help (Android)][hc-layers-android]). Its page doesn't list Terrain, Wildfires or Travel time; that is **not confirmed** either way.

**In Wayline's apps:** the map types are Default, Satellite and Terrain, and the map details are Transit, Biking, Street photos, Wildfires and Air quality, with the same pictures, tiles and credits as the web. `npm run android:style` writes them from `config/map-layers.json` into both apps' map styles and menu. Some web choices are left out. Traffic has no free source anywhere, and the globe view, travel time, live vehicles and label switches aren't built in the apps. Choices that need the internet are greyed out offline, and guidance always uses the default map.

**Seen in Ash's screenshots (2026-12-12) and confirmed live (2026-12-14):** hovering the `75×75 px` web Layers button flips its label to Satellite and shows Terrain, Traffic, Transit, Biking and More (Traffic and Biking disable at continent zoom z4 and enable at city zoom z10). Map details then lists Transit, Traffic, Biking, Terrain, Street View, Wildfires and Air Quality; Map tools lists Travel time and Measure; Map type offers Default and Satellite with a "Globe view" checkbox and a "Labels" checkbox. The Travel time card has a 15 or 30 minute choice, walking or driving, a line saying what it shows, and an on/off switch. Wayline **Matches** this layout (PR #42), with its own name, "Street photos", for the street-level pictures.

## Satellite and 45° imagery

| Google Maps | Source | Wayline today |
|---|---|---|
| The Maps JavaScript API has four types: road map, satellite, hybrid (satellite with labels) and terrain. Since version 3.65 (May 2026), satellite no longer switches to 45° angled imagery when zoomed in; Google points developers to its 3D maps instead. | [Map types docs][dev-maptypes] | **Matches.** Satellite with labels on top, like hybrid. |

## Street View

| Google Maps | Source | Wayline today |
|---|---|---|
| **Getting in (web):** click a place photo that has the Street View icon, drag or click the yellow figure ("Pegman", bottom right) to show blue coverage lines and an Images legend (Street View, Photo Path, Photo Sphere), or open a step's preview photo in a route's details. Beside Pegman sits a "Show imagery" chevron that opens an "Explore this area" strip (hidden while a search results panel is open). Confirmed live 2026-12-14 ([Observations](observations.md)). | [Street View help (computer)][hc-sv], [Observations](observations.md) | **Partly.** Panoramax pictures instead of Google's imagery. Place pages show nearby Panoramax pictures that look toward the place; the Street photos layer shows Panoramax coverage. No drag-to-enter figure or bottom photo strip. |
| **Moving (web):** click where you want to go, drag or use the arrows by the compass to look around, scroll or use +/- to zoom, click the compass to face north. A small map at the bottom left jumps to other covered streets. | [Street View help (computer)][hc-sv] | **Won't match:** moving around happens inside Panoramax's own viewer. |
| **Older imagery:** "See more dates" opens a strip of past pictures where they exist. | [Street View help (computer)][hc-sv] | **Partly.** Panoramax shows its own dates. |
| **Android:** tap the Street View thumbnail on a place or dropped pin, or turn on the layer and tap a blue line. Swipe to look, tap arrows or double-tap to move, pinch to zoom; "Tilt to look" is under More. | [Street View help (Android)][hc-sv-android] | **Partly.** With Street photos on, tapping a line zooms in to its pictures, and tapping one opens it in Panoramax's own viewer. |
| **Immersive View for routes (Oct 2023):** a 3D preview of a route with a time slider for traffic and weather, first in 15 cities on mobile. By October 2024, Immersive View for places covered 150 cities, and routes showed parking and warned about tricky turns. | [Google blog, Oct 2023][blog-oct-2023], [Google blog, Oct 2024][blog-oct-2024] | **Doesn't match.** No 3D buildings to build it from. |
| **Not confirmed:** Immersive View on the web, and keyboard controls inside Street View. | | |

## Sources

All checked 2026-12-12; desktop web checked live 2026-12-14.

- Google Help Center: [Layers help (computer)][hc-layers], [Layers help (Android)][hc-layers-android], [Globe help][hc-globe], [Street View help (computer)][hc-sv], [Street View help (Android)][hc-sv-android]
- Google developer docs: [Map types docs][dev-maptypes]
- Google blog: [Oct 2023 update][blog-oct-2023], [Oct 2024 update][blog-oct-2024]

[hc-layers]: https://support.google.com/maps/answer/3092439?hl=en
[hc-layers-android]: https://support.google.com/maps/answer/3092439?hl=en&co=GENIE.Platform%3DAndroid
[hc-globe]: https://support.google.com/maps/answer/3031966
[hc-sv]: https://support.google.com/maps/answer/3093484?hl=en&co=GENIE.Platform%3DDesktop
[hc-sv-android]: https://support.google.com/maps/answer/3093484?hl=en&co=GENIE.Platform%3DAndroid
[dev-maptypes]: https://developers.google.com/maps/documentation/javascript/maptypes
[blog-oct-2023]: https://blog.google/products-and-platforms/products/maps/google-maps-october-2023-update/
[blog-oct-2024]: https://blog.google/products-and-platforms/products/maps/gemini-google-maps-navigation-updates/
