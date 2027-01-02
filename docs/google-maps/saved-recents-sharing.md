# Saved places, Recents and sharing

How Google Maps keeps places you care about, remembers what you looked at, and shares places and routes. Checked 2026-12-12.

## Saving places and lists

| Google Maps | Source | Wayline today |
|---|---|---|
| On the web, open a place, click Save and pick a list. Lists open from "Saved" at the top left. Saved places stay private unless you share a list. | [Save places help][hc-save] | **Matches.** Save on a place page or its pin card opens a picker of every list with a tick box each, and a place can be on several lists. Saved in the side bar opens all lists ([saved-lists-ui.ts](../../src/saved-lists-ui.ts)). Lists aren't shared with anyone. They stay in the browser, and signing in also syncs them to the person's other devices. A line at the top of Saved says which: not syncing, synced to an account on a server whose operator could read them, synced privately, or waiting for this browser to unlock private sync. |
| Built-in lists: Favorites, Want to go, Starred places, Labeled and Travel plans. Their icons can't be changed. | [Lists help][hc-lists] | **Partly.** Wayline starts four lists of its own, Favourites, Want to go, Trips and Saved places, with its own icons and colours ([saved-lists.ts](../../src/saved-lists.ts)). Like Google's, they can't be deleted. **Won't match** fixed icons and names: Wayline's starter lists can be renamed and given another icon, since nothing depends on their names. Places saved before lists existed move into Saved places. |
| Custom lists (Android: You > New list) have a name, a description and a type: private, or shared by a view link or an edit link. You can pick an icon, reorder places, and show or hide each list on the main map. | [Lists help][hc-lists] | **Partly.** New lists from the Saved panel or the Save picker, with a name, a description and an icon; places move up and down by hand, and each list has a show-on-map switch. Lists can be deleted, except the starter lists. **Won't match** for now: shared lists. Saved places are private by default under the [accounts design](../backend/accounts-across-servers.md#saved-places-and-lists), and Wayline has no sharing yet. |
| Since September 2023 (mobile), a list's icon can be any emoji, and every place in that list shows that emoji on the map. Several lists can show at once. | [9to5Google, Sep 2023][9to5-emoji] | **Matches.** A list's icon is one of Wayline's drawn icons or one emoji, and every place on a shown list takes that icon and the list's colour on its pin ([pin-placement.ts](../../src/pin-placement.ts), [map-pin-layer.ts](../../src/map-pin-layer.ts)). A place on several shown lists takes the first list's look. Saved pins are placed before other places but still never over map labels. |
| Saved places on the map. | Not checked | **Not checked** against Google Maps. Wayline shows saved places' pins from the zoom where other place pins appear (city level) and hides them when zoomed out further, so one saved place doesn't stand alone over a whole province; a saved place that is selected or a search result still shows at any zoom ([pin-placement.ts](../../src/pin-placement.ts)). |
| Shared lists can have collaborators who add places and notes; everyone sees who added what. Since November 2023 (mobile), a group list can be started from a shared place, with heart and thumbs-down votes. | [Lists help][hc-lists], [Google blog, Nov 2023][blog-nov-2023] | **Doesn't match.** Lists aren't shared with other people. Signed in, an account's home server keeps a private copy of its lists, encrypted in the browser, so they follow the person to their other signed-in devices ([accounts.md](../accounts.md)); other servers never see them. |
| Lists can be exported with Google Takeout. | [Lists help][hc-lists] | **Partly.** Export on a list downloads it as GeoJSON, with each place's name, kind, address, OpenStreetMap link and when it was saved, ready for other map tools. Import, under the list of lists, reads a Google Takeout export (GeoJSON or the CSV lists), GPX waypoints, KML or a Wayline export into a new list, on the device; rows with no position (Takeout's CSV rows often have only a link) are counted and skipped, not looked up. The Android and iOS apps don't import. Wayline has no account-wide export yet. |
| Someone who opens a shared list's link can "Save list"; it then shows under "Lists you saved". There is no separate follow feature. Android orders places by hand with Edit > "Customize list order". Checked 2026-12-13; the help page only gives Android steps. | [Lists help][hc-lists] | **Partly.** Places in a list can be moved up and down by hand. No shared lists to save. |
| The web Save button opens a picker titled with your lists: each list in a row with its icon, its name and "Private", a tick for each list the place is on, and a New list row. See [Observations](observations/controls.md#saved-lists). | [Observations](observations/controls.md#saved-lists) | **Matches**, in Wayline's own words: "Save to a list", each row reading "Private · N places", and a New list name box that makes the list and saves the place to it at once. With more lists than fit, the lists scroll, and the New list box and Done stay in view. **Not checked**: what Google Maps does with more lists than fit (2026-12-30). |

## Recents

| Google Maps | Source | Wayline today |
|---|---|---|
| The web has a narrow side bar on the left with the menu, Saved and Recents. It was first seen in testing in March 2023. | [9to5Google, Mar 2023][9to5-sidebar] | **Matches.** Side bar rail with menu, Saved and Recents ([recents.ts](../../src/recents.ts), PR #42). |
| Recents gathers the places you looked at, grouped by city or area; clicking a group opens its places in a panel. Recents stays after you close the window. | [9to5Google, Mar 2023][9to5-sidebar], [Google blog, Jun 2023][blog-jun-2023] | **Partly.** Recently viewed places kept in the browser, shown in the side bar. Check whether they are grouped by area. |
| You can select places in Recents to save or share them, or delete them one by one. Picking three or more and choosing Directions builds a route with several stops, which is itself saved to Recents. | [Search help][hc-search], [Google blog, Jun 2023][blog-jun-2023] | **Partly.** On the web the Recents panel lets you pick places to copy their links or get directions, and remove them one by one ([recents.ts](../../src/recents.ts), PR #52). Check whether the route it builds is saved to Recents. |
| Under Saved and Recents, the 72 px wide side bar shows recent shortcut items (`72 × 64 px`) and puts the hamburger Menu button at the top of the rail (not inside the search box), with Get app at the bottom. A single place shows a `32 × 32 px` photo thumbnail; two or more places in the same city collapse into a city group with two overlapping `28 × 28 px` thumbnails and a count badge. Labels sit in a `56 px` wide box clamped to 2 lines (or 1 on short names) with ellipsis and `word-break: break-word` (which can split a long word mid-word). Checked live 2026-12-14. | [Observations](observations.md), [Chrome Unboxed, 2023][cu-sidebar], [9to5Google, Mar 2023][9to5-sidebar] | **Partly.** Wayline's side bar is 56 to 72 px wide (56 px on phones) and shows up to eight places, each a 44 px tile (photo, category glyph on pin colour, or plain icon) over 11 px text (PR #64). **Won't match** mid-word breaks: Wayline breaks only between words or after a hyphen, clipping an over-wide single word or third line with "…". City thumbnail stacks aren't grouped yet. |
| Menu > "Show side bar" hides the side bar. | [Search help][hc-search] | **Matches.** The side bar can be hidden, and the choice is remembered. |
| **Android:** since November 2025 (app 25.47), the You tab has "Your recent places": places you searched, got directions to, viewed or saved. It can be searched by name or by your note, and filtered by Area, Category, Saved or Maps history. | [You tab help][hc-you], [Android Authority][aa-recent-places] | **Partly.** Both Android ([SavedListsUi.kt](../../android/app/src/main/kotlin/io/github/bishop_v/wayline/ui/SavedListsUi.kt)) and iOS ([SavedListsUi.swift](../../ios/App/UI/SavedListsUi.swift)) `You` tabs show `Recent places` searchable by name, subtitle, kind, or saved note, and filterable by `Saved`, category, and area (no Maps history). |

## The You tab (Android)

| Google Maps | Source | Wayline today |
|---|---|---|
| The Android app has three tabs at the bottom: Explore, You, Contribute. The profile picture opens Timeline, Location sharing, Offline maps, Incognito, Your Business Profile and Settings. | [Get started help][hc-start] | **Partly.** Android and iOS use the three-tab bar (`Explore`, `You`, `Contribute`); the account icon opens server/region info, device sign-in/sync, and Offline areas. No Timeline, Location sharing or Incognito. |
| You shows recent places, recently saved places (about 180 days), saved places nearby (within about 25 km), places visited (needs Timeline), your lists and lists you follow, and My Maps. | [You tab help][hc-you] | **Partly.** The phone apps' `You` tab shows `Your lists` (with name, description, drawn icon or emoji, and colour editing), `Saved places nearby` (within 25 km), `Recently saved` (within 180 days), and searchable/filterable `Recent places`; opening a list shows its places on the map. No visited places, followed lists, or My Maps. |

## Sharing

| Google Maps | Source | Wayline today |
|---|---|---|
| Share a route on the web: pick it, then Share to copy a link, send it to an app, or "Embed a map" to copy HTML. | [Share help][hc-share] | **Partly.** Share opens a dialog with "Send a link" (`#pin=lat,lon&place=…`, `#stop=…` from [route-link.ts](../../src/route-link.ts), or `#map=zoom/lat/lon`) and "Embed a map" to copy responsive HTML (`embed.html`). No "send to an app". |
| A shared place link opens that place, with its name. Not confirmed by a dated observation. | None yet | **Partly** (web, 2026-12-25). A link naming an OpenStreetMap object opens it anywhere: where the site and its server have no data for it, its name and kind are read from OpenStreetMap. A link to a stop found through trip planning names no OpenStreetMap object, so it still opens as a dropped pin. |
| "Send directions to your phone" sends to a signed-in phone or to email. It doesn't work with more than one destination. | [Share help][hc-share] | **Doesn't match.** |
| Menu > "Share or embed map" shares the current view. You can't share saved places, a map with a measurement on it, or an image of the map. | [Share help][hc-share] | **Matches.** Menu > "Share or embed map" opens the current view (`#map=zoom/lat/lon`) for link copying or embedding, and opening a `#map=` URL restores that view. |
| The right-click menu also offers Share this location. | See [Map menu](map-menu-and-measure.md) | **Matches.** "Share this location" in the map menu opens the Share & embed dialog. |

### Embedding a map

Google's Maps Embed API turns a map into an iframe address with no JavaScript. It has five modes ([Embed API guide][dev-embed], [Embed API quick reference][dev-embed-ref], checked 2026-12-13):

| Mode | Needs | Can also take |
|---|---|---|
| `place` | `q`: a name, address, plus code or place ID | `center`, `zoom` (0 to 21), `maptype` (`roadmap` or `satellite`), `language`, `region` |
| `view` | `center` | `zoom`, `maptype`, `language`, `region` |
| `directions` | `origin`, `destination` | up to 20 `waypoints`; `mode` (driving, walking, bicycling, transit, flying; left out, the embed shows the most relevant modes); `avoid` tolls, ferries, highways (prefers other roads rather than forbidding them); `units` (left out, the origin's country decides) |
| `streetview` | `location` or `pano` | `heading`, `pitch`, `fov` (10° to 100°, default 90°) |
| `search` | `q`, which may name the area ("in Seattle") | the same as `view` |

The embed must be at least 200 px each way, Google suggests letting it go full screen, and it may show ads. The `language` setting changes labels only where that region's tiles support it; `region` decides borders and labels.

**Partly.** Wayline provides a key-free, ad-free standalone [embed page](../../embed.html) ([embed.ts](../../src/embed.ts), [embed-code.ts](../../src/embed-code.ts)) reusing Wayline's own hash links for a **view** (`#map=zoom/lat/lon`), a **place** (`#pin=…&place=…`), and **directions** (`#stop=…&mode=…`), plus Small/Medium/Large and custom size choices (`>= 200 px`) with live preview in the Share dialog. The OpenStreetMap credit and a "View larger map" link stay visible down to `200 px` wide. Search and street-photo embeds aren't matched yet.

### Google's public link formats

Google documents stable links that open Maps without an API key. They need `api=1` and must stay under 2,048 characters ([Maps URLs docs][dev-urls]):

| Purpose | Shape |
|---|---|
| Search | `https://www.google.com/maps/search/?api=1&query=…&query_place_id=…` |
| Directions | `https://www.google.com/maps/dir/?api=1&origin=…&destination=…&travelmode=…&waypoints=…` (add `dir_action=navigate` to start navigation) |
| Map view | `https://www.google.com/maps/@?api=1&map_action=map&center=…&zoom=…&basemap=…&layer=…` |
| Street View | `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=…` |

**Doesn't match.** Wayline uses its own hash links: `#map=zoom/lat/lon`, `#pin=lat,lon&place=…`, `#edit=zoom/lat/lon`, and for directions `#stop=…&stop=…&mode=…` (one `stop` per point, start first, then optionally `when`/`at` for the trip time, `avoid` and `prefer`). The address bar uses the same parts and follows the screen: the open panel (a place, `q=…` for a search, directions, or `list=saved`/`list=recents`), then `map=zoom/lat/lon` ([address.ts](../../src/address.ts); see [Observations](observations/controls.md#layers-and-controls)). A start of `here` means the reader's own location: Wayline never puts the sender's position in a shared link, where Google's directions links carry whatever origin was typed. If Wayline ever accepts Google-style links (for example to import a shared place), this table is the shape to read. **Not confirmed:** how `maps.app.goo.gl` short links are built; Google's docs don't cover them.

## Location sharing

| Google Maps | Source | Wayline today |
|---|---|---|
| Android: profile > Location sharing > New share, pick how long and with whom. A link share lasts up to 24 hours; "Until you turn this off" is also offered. People see your location, battery and arrivals and departures. During navigation you can share your arrival time, which ends when you arrive. | [Location sharing help][hc-location-sharing] | **Won't match:** Wayline has no location sharing. It would need a server, accounts and careful privacy design. |

## Sources

All checked 2026-12-12; desktop web checked live 2026-12-14.

- Google Help Center: [Save places help][hc-save], [Lists help][hc-lists], [Search help][hc-search], [You tab help][hc-you], [Get started help][hc-start], [Share help][hc-share], [Location sharing help][hc-location-sharing]
- Google developer docs: [Maps URLs docs][dev-urls], [Embed API guide][dev-embed] and [quick reference][dev-embed-ref] (2026-12-13)
- Google blog: [Jun 2023][blog-jun-2023], [Nov 2023][blog-nov-2023]
- News: [9to5Google, Mar 2023][9to5-sidebar], [Chrome Unboxed, 2023][cu-sidebar], [9to5Google, Sep 2023][9to5-emoji], [Android Authority][aa-recent-places]

[hc-save]: https://support.google.com/maps/answer/3184808
[hc-lists]: https://support.google.com/maps/answer/7280933
[hc-search]: https://support.google.com/maps/answer/3092445
[hc-you]: https://support.google.com/maps/answer/9948049
[hc-start]: https://support.google.com/maps/answer/144349?hl=en-GB
[hc-share]: https://support.google.com/maps/answer/72644
[hc-location-sharing]: https://support.google.com/maps/answer/15437054
[dev-urls]: https://developers.google.com/maps/documentation/urls/get-started
[dev-embed]: https://developers.google.com/maps/documentation/embed/embedding-map
[dev-embed-ref]: https://developers.google.com/maps/documentation/embed/quick-reference
[blog-jun-2023]: https://blog.google/products/maps/google-maps-updates-immersive-view-trip-planning/
[blog-nov-2023]: https://blog.google/products/maps/google-maps-updates-november-2023/
[9to5-sidebar]: https://9to5google.com/2023/03/17/google-maps-sidebar/
[cu-sidebar]: https://chromeunboxed.com/google-maps-side-bar-recents/
[9to5-emoji]: https://9to5google.com/2023/09/06/google-maps-saved-places-icon-emoji/
[aa-recent-places]: https://www.androidauthority.com/p-3589969
