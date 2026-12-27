# The map

How Google Maps draws the base map: its zoom scale, when detail appears, its colours and its place pins. Checked 2026-12-12. [Google's developer docs](developer-docs.md) add more detail from Google's own API documentation.

## Zoom scale

| Google Maps | Source | Wayline today |
|---|---|---|
| Google describes its zoom levels roughly as: 1 world, 5 continent, 10 city, 15 streets, 20 buildings. The road map goes from 0 (one tile for the whole Earth) to 21 or more. | [Static Maps docs][dev-static], [Android SDK camera docs][dev-android-views] | **Matches.** MapLibre zoom is one step lower than Google's for the same scale, because MapLibre uses 512 px tiles. The repo treats MapLibre z16 as Google z17 for parking, and MapLibre z17 as Google z18 for traffic lights and restrooms ([map-details.ts](../../src/map-details.ts)). |
| Each zoom step doubles the map's size in each direction. Zoom 1 is 4 tiles of 256 px, zoom 2 is 16. | [Maps JavaScript coordinates][dev-coords] | **Matches.** Same Web Mercator tiling. |
| Not every level exists everywhere. Satellite and terrain can stop at a lower zoom than the road map. | [Android SDK camera docs][dev-android-views] | **Matches.** Satellite tiles come from EOX ([config/map-layers.json](../../config/map-layers.json)); check their maximum zoom when changing it. |
| In Google's cloud styling scale, zoom runs from 0 to 22, and few features show at every level. With a detailed road preview on, some cities draw roads as true road surfaces from zoom 17. | [Maps 3D cloud styling zoom levels][dev-zoom-levels] | **Won't match:** Roads are lines from centre lines; corner fillets aren't possible with centre-line tiles ([architecture.md](../architecture.md)). |

## When detail appears

| Google Maps | Source | Wayline today |
|---|---|---|
| On vector maps, buildings switch to 3D from zoom 17 by default. Buildings only show at all once you are zoomed in far enough; Google gives no number. | [Building style docs][dev-buildings] | **Partly.** Buildings fade in from MapLibre 15.5 and are fully drawn at 16, which is Google's 17 (PR #50, [map-detail.ts](../../src/map-detail.ts)). No 3D buildings yet. |
| Tilt 0 looks straight down; how far you can tilt depends on zoom. People tilt and rotate with Shift and a mouse drag, or Shift and the arrow keys. | [Vector map docs][dev-vector] | **Partly.** MapLibre supports pitch and bearing; no 3D buildings to look at yet. |
| **Not confirmed:** how Google draws highways when zoomed out to a province. Google's road classes come from its own data, and no Google source gives road widths or the zoom where each class appears. What was seen is in [Observations](observations.md). | | **Partly.** Motorways and trunk roads are one class from MapLibre 5, and primary roads show from 7 and draw like them up to 9 ([map-style.ts](../../src/map-style.ts), [map-detail.ts](../../src/map-detail.ts), PR #76). The Protomaps basemap has no trunk roads below MapLibre 6 and no primary roads below 7, so below MapLibre 9 Wayline draws motorways, trunk and primary roads from its own main roads archive, built from OpenStreetMap by the `main-roads` stage: a trunk highway between towns stays on the map from MapLibre 3. Until a server builds that archive, the map keeps the basemap's gaps. |
| No Google source gives exact zoom thresholds (developer docs say each layer shows "whenever the zoom level permits", [Google's developer docs](developer-docs.md)). In 2026-12-14 and 2026-12-27 live desktop checks of downtown Calgary (`51.045, -114.063`), major cities showed crisply at z4, muted highways and shields at z7, cased expressways at z10, ALL-CAPS neighbourhoods, river names and ~17 anchor POIs at z12, 2D buildings, rail station badges, one-way arrows and large parking `P` icons at z15, wider grey roadbeds, bus stops and labeled rail stations at z17, and slate roadbeds, rounded off-white sidewalks, centered traffic lights, house numbers, indoor floor plans and multi-line POI subtitles at z18–z19 (exact levels can shift by one step depending on display density and area). | [Observations](observations.md) | **Partly.** Wayline's thresholds live in [map-detail.ts](../../src/map-detail.ts), [map-style.ts](../../src/map-style.ts) and [poi-symbols.ts](../../src/poi-symbols.ts): cities appear at full contrast at MapLibre 3 (= Google 4), neighbourhoods and river names enter at MapLibre 11 (= Google 12), buildings and parking enter at MapLibre 15.5–16 (= Google 16.5–17), traffic lights, restrooms and 2-line place subtitles at MapLibre 17 (= Google 18), lane lines at MapLibre 17.5 and turn arrows at 18 ([street-markings.ts](../../src/street-markings.ts)). Wayline keeps its own palette and skips rating/star subtitles on pins. |

## Colours

| Google Maps | Source | Wayline today |
|---|---|---|
| The late-2023 colour refresh made roads grey instead of off-white, and motorways a darker grey with a blue tint instead of tan or yellow. Water became a lighter blue and parks a lighter green. There is less yellow overall, so the orange food pins stand out. It reached Android, iOS, Android Auto and the web between 17 and 29 November 2023. | [9to5Google, Nov 2023][9to5-colors-2023] | **Matches.** Highways and ramps are slate blue-grey, not yellow ([map-palette.ts](../../src/map-palette.ts), PR #33). World-zoom landcover uses softened pastel tones so country and city names stay legible, and light-mode 2D buildings keep gentle figure-ground contrast against the land. |
| A test in August 2023 kept beige for busy areas and left dark mode unchanged. | [9to5Google, Aug 2023][9to5-colors-test] | |
| Country borders: solid grey where undisputed, dashed grey where disputed, a lighter dotted grey for states and provinces. Country names use the browser's language. | [Layers help][hc-layers] | **Borders not checked.** Compare [map-style.ts](../../src/map-style.ts) when changing borders. **Names match:** country, city and road labels use the browser's language where the map data has a name in it, then the English name, then the name as mapped. Only English names have their street words shortened. |
| **Coming, not released:** an optional "High-visibility" map style was found in the Android app in November 2026. It darkens colours in light and dark mode and draws the route line purple instead of blue. Unlike 2023, it is a choice, not a replacement. | [9to5Google, Nov 2026][9to5-high-vis] | **Doesn't match.** Wayline's contrast work can treat this as a sign that Google sees a need for a higher-contrast option. |
| **Not confirmed:** exact hex values of Google's current palette. | | |

## Place pins and icons

| Google Maps | Source | Wayline today |
|---|---|---|
| Places show as small "mini-pins" by type: food and drink, shopping, outdoors, emergency, city services and so on. | [Layers help][hc-layers] | **Matches.** Category pins in [poi-symbols.ts](../../src/poi-symbols.ts). |
| Colour families, as reported in October 2026: orange for food and drink, purple for attractions, pink for hotels, green for nature, red for health and emergencies, grey for government, worship and homes, and blues for services, parking, shopping and airports. | [BGR, Oct 2026][bgr-pins] (news); the 2017 redesign post on [Google's blog][blog-new-look] names only orange for food | **Partly.** Casinos, event centres, historic landmarks, museums, galleries and theatres share a violet; outdoor places are green ([observations](observations.md)). Other sights such as cinemas and aquariums are still teal. |
| An older 2017 report used a different colour mapping. Treat it as out of date. | [Android Authority, 2017][aa-2017-icons] | |
| Pins thin out zoomed further out, so a busy district shows mostly well-known places, with names, and more appear on zooming in. | [Observations](observations.md) (Ash's screenshots, 2026-12-25) | **Partly.** Pins are spaced further apart and need their names below street level; Wayline ranks places by kind and Wikidata, not popularity. |
| Ads show as square pins instead of round ones, labelled Sponsored. | [Search help][hc-search], [Ads help][hc-ads] | **Won't match:** Wayline shows no ads. |

## Dark mode

| Google Maps | Source | Wayline today |
|---|---|---|
| On Android, the app theme is set in Settings > App & display > Theme: light, dark or the same as the device. | [Dark theme help][hc-dark] | **Matches.** Settings > Appearance: System, Light or Dark ([index.html](../../index.html)). |
| Navigation has its own scheme: Settings > Navigation > Map display, Day, Night or Automatic. | [Dark theme help][hc-dark] | **Doesn't match.** Navigation follows the app theme. |
| Desktop web (`google.com/maps`, checked signed out 2026-12-14) has no dark theme option. Menu > Search settings goes to Google Search settings, whose dark theme applies only to Google Search. | [Observations](observations.md) | **Won't match** (goes further). Wayline's web app includes System, Light and Dark themes, with distinct dark-mode sidewalks, water labels and WCAG AA house numbers ([map-palette.ts](../../src/map-palette.ts)). |

## Sources

All checked 2026-12-12; desktop web checked live 2026-12-14 and 2026-12-27.

- Google developer docs: [dev-static], [dev-android-views], [dev-coords], [dev-zoom-levels], [dev-buildings], [dev-vector]
- Google Help Center: [hc-layers], [hc-search], [hc-ads], [hc-dark]
- Google blog: [blog-new-look]
- News: [9to5-colors-2023], [9to5-colors-test], [9to5-high-vis], [bgr-pins], [aa-2017-icons]

[dev-static]: https://developers.google.com/maps/documentation/maps-static/start
[dev-android-views]: https://developers.google.com/maps/documentation/android-sdk/views
[dev-coords]: https://developers.google.com/maps/documentation/javascript/coordinates
[dev-zoom-levels]: https://developers.google.com/maps/documentation/maps-3d/android-sdk/cloud-customization/zoom-levels
[dev-buildings]: https://developers.google.com/maps/documentation/javascript/building-style
[dev-vector]: https://developers.google.com/maps/documentation/javascript/vector-map
[hc-layers]: https://support.google.com/maps/answer/3092439?hl=en
[hc-search]: https://support.google.com/maps/answer/3092445
[hc-ads]: https://support.google.com/maps/answer/9947218
[hc-dark]: https://support.google.com/maps/answer/10189433?hl=en
[blog-new-look]: https://www.blog.google/products/maps/google-maps-gets-new-look/
[9to5-colors-2023]: https://9to5google.com/2023/11/17/google-maps-colors-update/
[9to5-colors-test]: https://9to5google.com/2023/08/31/google-maps-new-colors/
[9to5-high-vis]: https://9to5google.com/2026/11/24/google-maps-new-colors-high-visibility/
[bgr-pins]: https://www.bgr.com/2274631/google-maps-purple-icons-meaning/
[aa-2017-icons]: https://androidauthority.com/google-maps-adding-new-icons-colors-help-find-stuff-faster-815085
