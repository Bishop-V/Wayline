# Search

How searching works in Google Maps on the web, and on Android where it differs. Checked 2026-12-12. [Google's developer docs](developer-docs.md) add more detail from Google's own API documentation.

## Search box and suggestions

| Google Maps | Source | Wayline today |
|---|---|---|
| Type an address, place or kind of place, then press Enter or click the search icon. | [Search help][hc-search] | **Matches.** The search bar is at the top left, `/` focuses it, and a Clear (`×`) button appears as soon as text is entered, temporarily replacing the Directions button until cleared ([Observations](observations.md), [main.ts](../../src/main.ts)). |
| Suggestions appear while you type, and can include places that are "relevant to you". | [Search help][hc-search] | **Matches.** Web shares one dropdown for recent searches and live suggestions ([main.ts](../../src/main.ts), [place-results.ts](../../src/place-results.ts)). Android ([SearchUi.kt](../../android/app/src/main/kotlin/io/github/bishop_v/wayline/ui/SearchUi.kt)) and iOS ([SearchUi.swift](../../ios/App/UI/SearchUi.swift)) show on-device recent searches on empty focus and live suggestions from `/api/wayline/v1/search/suggest` while typing (falling back to `api/v1/geocode`), preserving server order and worldwide results. |
| **Not confirmed** by a Google page or a dated observation: coordinates or a link to a place on a map can be pasted into the search box. | — | **Partly.** The web takes coordinates, and full links from Google Maps, Apple Maps and OpenStreetMap and `geo:` links: a link with a spot drops a pin there (at the link's zoom), one that only names a place is searched for by that name, and short and directions links say why they can't be used. A link inside shared text, as a phone's Share writes it, is found too. The link is read on the device and isn't sent anywhere. The Android and iOS apps don't read links. Added 2026-12-29. |
| You can remove a suggestion: on the web hover and click Delete, on Android press and hold, then Delete. | [Search help][hc-search] | **Matches.** Web shows remove (`×`) buttons on hover/focus ([main.ts](../../src/main.ts), [recents.ts](../../src/recents.ts)). Android and iOS show per-item remove (`×`) and `Clear all` controls for on-device recent searches (`SharedPreferences` / `UserDefaults`; never sent to the server). |
| The web's Recents list keeps recent searches grouped by location. From there they can be saved to a list or copied, and each can be deleted by hovering and clicking Delete. Checked 2026-12-13. | [Search help][hc-search] | **Partly.** Wayline's Recents panel groups places by day, not by location, and copies links; there are no lists to save to ([recents.ts](../../src/recents.ts)). |
| Focusing an empty search box with no history shows a "This area" traffic card; once you have searched, recent searches appear above it with a clock icon, area and a Delete (`×`) button. Typing shows a single mixed list of up to 5 rows: query predictions (magnifying glass) first, then brands ("See locations") or specific places (pin icon, bold name, grey address). Checked live 2026-12-14. | [Observations](observations.md) | **Partly.** Empty focus lists recent searches with per-item remove buttons (no traffic card); typing lists up to 5 rows from the Wayline server on web, Android, and iOS. On the web a kind of place ("coffee", or "cof") comes first as a search, then a town called exactly what was typed, then names that begin with it. Brand rows aren't offered. |

## Category chips

| Google Maps | Source | Wayline today |
|---|---|---|
| A row of category buttons sits beside the search box when zoomed in (hidden at continent zoom z4; seen at z10–z14: Restaurants, Hotels, Things to do, Museums, Transit, Pharmacies, ATMs with scroll buttons). In driving directions, the row changes to Gas, EV charging and Hotels. Checked live 2026-12-14. | [Search help][hc-search], [Observations](observations.md) | **Partly.** Web shows Restaurants, Coffee, Hotels, Things to do, Parks, Museums, Transit, and Pharmacies chips; Android and iOS show Restaurants, Coffee, Parks, and Transit. Searching along a route on the web has its own chips, by travel mode, over the map (Fuel, EV charging and Hotels for driving). The Wayline server's `/search/categories` serves the web app's category list, so every app can show the same chips. |
| On mobile, the Ask Maps button is the first chip under the search bar (since March 2026, see [Changes in 2025 and 2026](changes-2025-2026.md)). | [Android Police][ap-ask-maps], [9to5Google][9to5-ask-maps] | **Doesn't match.** No AI search. |

## Results

| Google Maps | Source | Wayline today |
|---|---|---|
| A search for a kind of place, such as "restaurants", gives a list of places. | [Search help][hc-search] | **Matches.** Web, Android, and iOS open a results list for category and submitted text searches using `/api/wayline/v1/search` (falling back to `api/v1/geocode`). Rows on web show opening status when available. A kind of food ("vegan food", "Thai restaurants") is a search on the web too where the places come from the server, among places that serve food; the apps' server search doesn't read cuisines. |
| On the web the list fills the left side panel; clicking a result opens its place page in a second side-by-side panel beside the list. Hovering a result enlarges its map pin with a floating name pill. On the map, top results show as red mini-pins and the rest as dots. | [Search help][hc-search], [Observations](observations.md) | **Partly.** Web shows the results list in the side panel with highlighted pins ([main.ts](../../src/main.ts), [map-pin-layer.ts](../../src/map-pin-layer.ts)). Android and iOS show a bottom results sheet with red circular map pins (`wayline-results`); tapping a result or pin opens its place sheet, and Back returns to the results list. |
| Picking a result from the list or its pin on the map, while the results show, marks it with the selected pin without zooming or moving the map. Seen in Ash's screenshots on 2026-12-14 ([Observations](observations/search.md)). | [Observations](observations/search.md) | **Matches.** The map stays at its zoom and only the red selected pin moves. Wayline pans the map just enough to show the pin when it is outside the part the side panels leave uncovered ([main.ts](../../src/main.ts) `selectPlace`, `keepInView` in [map-view.ts](../../src/map-view.ts)); Google wasn't seen doing that pan, but a pick you can't see would look like nothing happened. |
| Hovering a result in the list, or its pin, shows the place's small info card on the map: name, rating, kind, open or closed, and a photo. Seen in Ash's screenshots on 2026-12-14 ([Observations](observations/search.md)). | [Observations](observations/search.md) | **Matches.** Resting the pointer on a result row shows the same hover card as the pin, placed at the pin, and the pin is highlighted ([map-place-preview.ts](../../src/map-place-preview.ts)). The card only shows while the pin is in view. |
| An arrow beside the side panel collapses it so the whole map shows. | [Search help][hc-search] | **Matches.** The side panel can be hidden; below 900 px the rail hides. |
| A Share button at the top of the results list copies a link, shares to a messaging app, or gives HTML to embed the map. | [Search help][hc-search] | **Partly.** Place sharing copies a link; results lists can't be shared, and there is no embed. |
| **Not confirmed by a Google page:** picking one place from autocomplete (or searching a unique place name) opens that place's page directly; submitting a query with several matches opens a list. Confirmed live 2026-12-14 ([Observations](observations.md)). | [Observations](observations.md) | **Matches.** A search matching a place's name or another of its names opens it; kinds of place (such as ATM) and nearby chains give a list, which shrinks to a search tag when you switch to Recents or Saved (PR #53). |
| **Not confirmed** by a Google page or a dated observation: searching a country or a far-off station by name finds it, even when a business nearby has that word in its name. | None yet | **Partly** (web, 2026-12-25). When the server's own data only has places sharing a word with the search, a town, region or country from the worldwide geocoder called exactly that, or a station named with or without "station", is listed first. Loose matches and businesses far away aren't added. |
| **Not confirmed** by a Google page or a dated observation: a search naming a place and an area ("fedex springfield", "ramen in Kyoto") looks for the place inside that area and moves the map there. | None yet | **Partly** (web, 2026-12-25). When nothing is called all of what was typed and part of it names an area, the server searches inside that area for the rest, the map goes there, and the list is headed "Search results in" the area; with nothing by that name it says "No matches for “fedex” in Springfield." A kind of place ("coffee springfield") becomes that category's search there. A whole name still wins, so "University of Westminster" isn't split. The area is read from the start or end of the search, or after "in" or "near", and has to be in the server's own data or in what the worldwide geocoder answers ([what and where](../../server/crates/wayline-search/README.md#what-and-where)). The Android and iOS apps don't do this yet. |

## Moving the map after a search

| Google Maps | Source | Wayline today |
|---|---|---|
| On desktop web (checked live 2026-12-14), the bottom of the results panel has an "Update results when map moves" checkbox (unchecked by default). When unchecked and the map is dragged, a centred "Search this area" button appears below the filter chips. | [Observations](observations.md), [Search Engine Roundtable, 2016][ser-2016] | **Matches.** Web has **Update results when map moves** and **Search this area** ([main.ts](../../src/main.ts)). Android and iOS show a centred **Search this area** button below the category chips once the map moves or zooms past the `SearchAreaPrompt` threshold after a search. |

## Searching nearby without your location

| Google Maps | Source | Wayline today |
|---|---|---|
| Local results are for places near the person's location. Checked 2026-12-14. | [Search help][hc-search] | **Partly.** With your location (Near me, or location allowed), results are near you and each shows its distance from you. A search near a named place ("coffee near Central Library") measures from that place ([main.ts](../../src/main.ts)). |
| When precise location is off, Google estimates a general area from earlier searches (with Web & App Activity on), saved home or work addresses, and the IP address. This is Google Search's location help, which also covers Maps. Checked 2026-12-14. | [Location help][hc-location] | **Won't match.** Wayline doesn't guess where you are from your history or connection, in keeping with its promise that what you do stays in your browser. With no location, a category search looks in the area the map shows, the heading says "in this area", and results show no distance (PR #89). A new search counts the whole map, including what sits behind the side panel, and then frames the results beside the panel; searching again after moving the map counts only the part left in view. When nothing matches in view, Wayline lists the nearest matches beyond it instead (see the next row). It never falls back to a fixed city. A submitted name search from outside the area a server indexes lists that server’s places more than 50 km away without moving the map to them, under "No matches near here. These are farther away."; one place found by its exact name still opens. |
| Checked live on desktop web (signed out, no geolocation permission, 2026-12-14): searching `restaurants` covers the visible map area and shows no distance on result cards. | [Observations](observations.md) | **Matches** covering the visible map without distances (PR #89). |
| **Not confirmed** by a dated observation: a search for a kind of place or a name finds what the map shows wherever you look. | None yet | **Partly** (web and server, 2026-12-25). Where the server's place data doesn't reach, it lists and searches the places of the map itself ([how](../../server/crates/wayline-basemap/README.md)): categories, the kind filter, "Search this area", nearest matches and names near you. The map has no opening hours or ratings, so "Open now" says "Opening hours aren't known for places here." rather than listing them as closed. An area too wide to read says "This area is too large to search all of. Zoom in to see more." The Android and iOS apps get the same places from the server but don't have these messages yet. |
| Checked live on desktop web (signed out, Vancouver, 2026-12-14): a category search with no match in the current view (`laundromat` at zoom 17) doesn't report zero results. It lists the nearest matches beyond the view, including related categories (a dry cleaner), with a sponsored result first, and leaves the map where it is. | [Observations](observations/search.md) | **Partly.** With nothing in view, Wayline lists up to 12 of the nearest matches beyond it, nearest first, under "near this area" with the line "None in this area. Showing the nearest ones outside it." Each shows its distance from the middle of the map, and they're listed in that order; when Wayline has your location, the same matches show their distance from you and are listed by it. The map stays where it is; their pins show when you move the map there or pick a result. Filters still apply. It looks in an area four times wider at a time until something turns up, then one step wider so nothing just past the edge is missed, and stops 50 km from the middle of the map ([places.ts](../../src/places.ts) `nearestBeyond`, `nearestReachMetres` in [main.ts](../../src/main.ts)). With nothing within 50 km it says "No matching places found.": outside the area its data covers, the nearest places Wayline knows can be in another province. **Won't match** beyond 50 km. This replaces the earlier **Search a wider area** button. Where the server says which area it has places for and the map is outside it, the line is "This server has no places for this area." instead. **Won't match** sponsored results (Wayline has no ads). **Doesn't match** related categories: only the category searched for is listed. |

## Filters

| Google Maps | Source | Wayline today |
|---|---|---|
| Desktop web filter chips adapt to the query (checked live 2026-12-14): `coffee` shows Price, Rating, Hours, All filters; `restaurants` adds Cuisine (with All filters offering a currency range slider for Price, Rating at least dropdown, Hours [Any time, Open now, Open 24 hours], and 13 cuisines); `hotels` shows Hotels/Vacation rentals, Rating, Brands, Neighborhoods, Amenities, Hotel class, Free cancellation and All filters (plus dates, guest count and nightly price slider in the panel). | [Search help][hc-search], [Observations](observations.md) | **Partly.** Web has Price, Rating, Cuisine, Hours (any, open now, open 24 hours), Category and Type menus, plus Clear filters on zero results (PR #87). "24 hour pharmacy" sets Hours as well. **Won't match** for an All filters panel on the web: every filter Wayline has data for is already a menu in the row, so a panel would only repeat them. Android and iOS share `SearchFilter` ([Search.kt](../../android/core/src/main/kotlin/io/github/bishop_v/wayline/core/Search.kt), [Search.swift](../../ios/Core/Sources/WaylineCore/Search.swift)) with `Open now`, `Rating` (when results carry ratings), `Price` (when results carry price tiers), `Category` chips from result kinds, and `Clear filters` on zero results. No Hotels date/guest controls. |

## How results are ranked

| Google Maps | Source | Wayline today |
|---|---|---|
| Local results are ranked mainly by relevance, distance and prominence. Google says payment doesn't change the ranking and that paid content is labelled. Ask Maps uses the same three factors. Checked 2026-12-13. | [Search help][hc-search], [Ask Maps help][hc-ask-maps] | **Partly.** Wayline ranks with its own rules in [place-search.ts](../../src/place-search.ts): how well the name matches first, then the kind of place, prominence (cities by size) and distance from the map view. Places beyond the configured region come from a worldwide geocoder. Searched from inside the region, the region's own places rank first, as before; elsewhere every match ranks by the same rules, so nearer places come first. On the web, when the best match is near, the map goes to the matches around it, not out to a namesake in another city. Wayline has no paid placement. A search for a courier or post also finds places that handle its parcels or letters, from OpenStreetMap's `post_office:*` tags; the web app ranks them with places that have the word in their name, as though twice as far off, and says why they are listed, such as "FedEx drop-off and pickup". An attraction also leads the lesser places of its own name within 500 m, such as a rental, shop or stop that borrowed it (web only). |

## Ads

| Google Maps | Source | Wayline today |
|---|---|---|
| Ads show as square pins labelled Sponsored, while browsing, searching, getting directions and navigating. | [Ads help][hc-ads] | **Won't match:** No ads. |

## Ask Maps (AI search)

See [Changes in 2025 and 2026](changes-2025-2026.md) for the full story. In short: since March 2026 on mobile, and later on the computer through Menu > Ask Maps, people can ask questions in plain words and get a chat-style answer with places, a custom map and directions ([Ask Maps help][hc-ask-maps], [Google blog][blog-ask-maps]). Wayline has no AI search.

What Google's help says about Ask Maps on a computer, read 2026-12-13 ([Ask Maps help][hc-ask-maps]):

| Google Maps | Source | Wayline today |
|---|---|---|
| Opened from Menu > Ask Maps. Needs WebGL. You type a question and can ask follow-ups. Naming a destination gives ways to get there by driving, transit, cycling or walking, plus other transport services where available. | [Ask Maps help][hc-ask-maps] | **Doesn't match.** No AI search. |
| History keeps past chats. A chat can only be deleted whole, not in part. | [Ask Maps help][hc-ask-maps] | **Doesn't match.** |
| Share makes a public link to a chat. Follow-ups asked after sharing aren't in the shared copy, and deleting the link leaves the private chat. | [Ask Maps help][hc-ask-maps] | **Doesn't match.** |
| Each answer has thumbs up and down, with a reason and details for thumbs down, and a way to report a problem. Google warns that answers can be wrong and suggests checking the linked sources. | [Ask Maps help][hc-ask-maps] | **Doesn't match.** |
| A Local Guides forum post from 10 April 2026 says Ask Maps had reached desktops in the US, that it takes text or voice, and (from a reply in Mexico) that it only showed when Maps was set to English. This is a forum post, not Google. The [changes page](changes-2025-2026.md) also cites a blog that dates the desktop rollout to mid-October 2026; the two don't agree. | [Local Guides Connect][lgc-ask-desktop] (forum) | |

Any Wayline version would need a privacy design that fits Wayline's "stays in your browser" promise, and its own name.

## Sources

All checked 2026-12-12; Search help and Ask Maps help read again 2026-12-13; Search help and Location help read 2026-12-14; desktop web checked live 2026-12-14.

- Google Help Center: [Search help][hc-search], [Location help][hc-location], [Ads help][hc-ads], [Ask Maps help][hc-ask-maps]
- Google blog: [Ask Maps announcement][blog-ask-maps]
- News: [Android Police][ap-ask-maps], [9to5Google][9to5-ask-maps], [Search Engine Roundtable, 2016][ser-2016]
- Forum: [Local Guides Connect, Apr 2026][lgc-ask-desktop] (checked 2026-12-13)

[hc-search]: https://support.google.com/maps/answer/3092445
[hc-location]: https://support.google.com/websearch/answer/179386
[hc-ads]: https://support.google.com/maps/answer/9947218
[hc-ask-maps]: https://support.google.com/maps/answer/16842041
[blog-ask-maps]: https://blog.google/products-and-platforms/products/maps/ask-maps-immersive-navigation/
[ap-ask-maps]: https://www.androidpolice.com/google-maps-immersive-navigation-ask-maps-chat-rollout/
[9to5-ask-maps]: https://9to5google.com/2026/03/12/google-ask-maps/
[ser-2016]: https://www.seroundtable.com/google-maps-updates-search-interface-22888.html
[lgc-ask-desktop]: https://www.localguidesconnect.com/t/ask-maps-has-arrived-on-desktop/514123
