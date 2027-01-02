# Map menu, dropped pins and measuring

What happens when you right-click the map in Google Maps, or press and hold it on a phone, and how distance measuring works. Checked 2026-12-12.

## The right-click menu (web)

| Google Maps | Source | Wayline today |
|---|---|---|
| Right-clicking the map opens a small menu with the spot's latitude and longitude, in decimal degrees, at the top. Clicking them copies them. | [Coordinates help (computer)][hc-coords] | **Matches.** Coordinates at the top, click to copy ([main.ts](../../src/main.ts), [map-context-menu.ts](../../src/map-context-menu.ts)). |
| The menu has "Measure distance". | [Measure help (computer)][hc-measure] | **Matches.** |
| The menu offers directions to or from the spot and a way to find places nearby. | [Android Authority, Mar 2023][aa-coords] | **Matches.** Directions from here, Directions to here, Search nearby. |
| Right-clicking the map opens, in this order: the coordinates, Share this location, Directions from here, Directions to here, What's here?, Search nearby, Print, Add a missing place, Add your business, Report a data problem, Measure distance. Confirmed live 2026-12-14 ([Observations](observations.md)). Clicking the coordinates shows a bottom-centre "Copied to clipboard" toast; clicking "What's here?" drops a pin and opens a compact bottom-centre card with Street View thumbnail, area name, coordinates, Directions and Share. | Observed (screenshot, live 2026-12-14) | **Matches** the list and order, except "Add your business": **Won't match**, because Ash asked to leave it out and Wayline has no business listings. Wayline adds "Edit the map here" after "Add a missing place" when the full editor is on (off on the live map for now), and "Save parking here" ("Move parking here" once one is saved) before "Print", so a spot can be saved with no location fix and on a computer ([why](apps-navigation-ai.md#turn-by-turn-navigation)). "What's here?" opens a compact bottom-centre dropped-pin card with area name, nearby address, coordinates, Directions and Share ([index.html](../../index.html)). Share copies a link rather than opening a share window, and Print prints the map without a notes box. Shift+F10 or the menu key opens it for the middle of the map; a long press opens it on touch screens. |

Google's own help sends people to "Add a missing place" through search (search the address, then Add a missing place) rather than through the right-click menu ([Add a place help][hc-add-place]).

## Coordinates in search

| Google Maps | Source | Wayline today |
|---|---|---|
| The search box accepts decimal degrees (`41.40338, 2.17403`), degrees, minutes and seconds (`41°24'12.2"N 2°10'26.5"E`), and degrees with decimal minutes. Latitude comes first, decimals use a dot, latitude stays within ±90 and longitude within ±180. | [Coordinates help (computer)][hc-coords] | **Matches.** `parseCoordinates` in [places.ts](../../src/places.ts) accepts decimal degrees, DMS (`41°24'12.2"N 2°10'26.5"E`), DDM (`41°24.203'N 2°10.442'E`), and cardinal decimal degrees with ±90/±180 and minute/second bounds checks. Two decimals with only a space or a tab between them work too. |

## Dropped pins (phone)

| Google Maps | Source | Wayline today |
|---|---|---|
| Touch and hold an empty spot to drop a red pin. Its coordinates show in the search box or in the "Dropped pin" sheet. | [Android Authority, Mar 2023][aa-coords] | **Partly.** Long press opens the same map menu; "What's here?" names the spot from local area outlines. No red dropped pin. |
| From the dropped pin sheet, Android offers "Measure distance". | [Measure help (Android)][hc-measure-android] | **Not checked.** |

## Measuring distance

| Google Maps | Source | Wayline today |
|---|---|---|
| **Web:** right-click the start, choose "Measure distance", then click to add points. The total shows at the bottom in both miles and kilometres. Drag a point or the line to move it, click a point to remove it (hover tooltip: "Drag to change, click to remove"), and close the card when done. Confirmed live 2026-12-14. It doesn't work in Lite mode. | [Measure help (computer)][hc-measure], [Observations](observations.md) | **Partly.** Click points; the total shows in the routing unit first and the other unit after ([map-measure.ts](../../src/map-measure.ts)). Hovering a point shows "Drag to change, click to remove" (or "click to close area" on point 1 with 3+ points); dragging moves it and clicking removes it ([map-view.ts](../../src/map-view.ts)); dragging the line itself isn't supported. |
| While measuring on the web, the running total is written on the map beside the last point (for example "993.49 m"), and distances are marked along the line ("500.00 m"). Seen in Ash's screenshot, 2026-12-12, and confirmed live 2026-12-14. | Observed (screenshot, live 2026-12-14) | **Partly.** Wayline shows a running total pill beside the last point ([map-renderer.ts](../../src/map-renderer.ts), [map-view.ts](../../src/map-view.ts)); intermediate ticks along the line aren't drawn yet. |
| Right-clicking during a measurement replaces "Measure distance" with "Distance to here" and "Clear measurement". Confirmed live 2026-12-14. | [Observations](observations.md), [gtricks, 2024][gtricks] (blog) | **Matches.** Right-clicking while measuring replaces "Measure distance" with "Distance to here" and "Clear measurement" ([main.ts](../../src/main.ts)). |
| **Android:** hold an empty spot, tap "Measure distance", move the map so the black circle sits on the next point, then "Add point". "Undo" removes the last point; More > "Clear" removes all. | [Measure help (Android)][hc-measure-android] | **Not checked.** |
| **Measuring areas (web):** closing a loop by clicking back on the first point displays "Total area" (in both m² and ft²) above "Total distance" in the bottom card. Confirmed live 2026-12-14. | [Observations](observations.md) | **Matches.** Clicking point 1 with 3+ points closes and shades the polygon and shows "Total area" in metric and imperial above "Total distance" ([map-measure.ts](../../src/map-measure.ts)). |

## Sources

All checked 2026-12-12; desktop web checked live 2026-12-14.

- Google Help Center: [Coordinates help (computer)][hc-coords], [Measure help (computer)][hc-measure], [Measure help (Android)][hc-measure-android], [Add a place help][hc-add-place]
- News and blogs: [Android Authority, Mar 2023][aa-coords], [gtricks, 2024][gtricks]

[hc-coords]: https://support.google.com/maps/answer/18539?hl=en&co=GENIE.Platform%3DDesktop
[hc-measure]: https://support.google.com/maps/answer/1628031?hl=en&co=GENIE.Platform%3DDesktop
[hc-measure-android]: https://support.google.com/maps/answer/1628031?hl=en&co=GENIE.Platform%3DAndroid
[hc-add-place]: https://support.google.com/maps/answer/6320846?hl=en
[aa-coords]: https://androidauthority.com/find-coordinates-google-maps-3098647
[gtricks]: https://www.gtricks.com/maps/how-to-measure-distance-on-google-maps-desktop-and-mobile/
