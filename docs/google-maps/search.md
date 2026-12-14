# Search

How searching works in Google Maps on the web, and on Android where it differs. Checked 2026-12-12. [Google's developer docs](developer-docs.md) add more detail from Google's own API documentation.

## Search box and suggestions

| Google Maps | Source | Wayline today |
|---|---|---|
| Type an address, place or kind of place, then press Enter or click the search icon. | [Search help][hc-search] | **Matches.** The search bar is at the top left, `/` focuses it, and a Clear (`×`) button appears as soon as text is entered, temporarily replacing the Directions button until cleared ([Observations](observations.md), [main.ts](../../src/main.ts)). |
| Suggestions appear while you type, and can include places that are "relevant to you". | [Search help][hc-search] | **Matches.** Recent searches and live suggestions share one dropdown; up to five matching places while typing, disambiguated with street address, area, or distance ([place-results.ts](../../src/place-results.ts), [architecture.md](../architecture.md)). |
| You can remove a suggestion: on the web hover and click Delete, on Android press and hold, then Delete. | [Search help][hc-search] | **Doesn't match.** Recent searches in the search dropdown have no remove button; they can only be replaced by newer ones. Places in the Recents panel can be removed one by one ([recents.ts](../../src/recents.ts)). |
| The web's Recents list keeps recent searches grouped by location. From there they can be saved to a list or copied, and each can be deleted by hovering and clicking Delete. Checked 2026-12-13. | [Search help][hc-search] | **Partly.** Wayline's Recents panel groups places by day, not by location, and copies links; there are no lists to save to ([recents.ts](../../src/recents.ts)). |
| **Not confirmed:** how the suggestion list is laid out (places, categories, recent searches and query predictions mixed or grouped). | | |

## Category chips

| Google Maps | Source | Wayline today |
|---|---|---|
| A row of category buttons sits under the search box. On the web the row changes with the selected travel mode; in driving mode it includes Gas, EV charging and Hotels. | [Search help][hc-search] | **Partly.** Chip row beside the search bar: Restaurants, Coffee, Parks, Transit, with scroll arrows ([index.html](../../index.html)). Pressing one types its word into the search box and searches, as Google does (PR #51). The row doesn't change with the travel mode. The Android app has no category chips. |
| On mobile, the Ask Maps button is the first chip under the search bar (since March 2026, see [Changes in 2025 and 2026](changes-2025-2026.md)). | [Android Police][ap-ask-maps], [9to5Google][9to5-ask-maps] | **Doesn't match.** No AI search. |

## Results

| Google Maps | Source | Wayline today |
|---|---|---|
| A search for a kind of place, such as "restaurants", gives a list of places. | [Search help][hc-search] | **Matches.** Category and text searches show a results list that loads more as you scroll. |
| On the web the list fills the left side panel. On the map, top results show as red mini-pins and the rest as dots. | [Search help][hc-search] | **Partly.** Results list in the side panel, hovering or focusing a result highlights its map pin ([main.ts](../../src/main.ts), [map-pin-layer.ts](../../src/map-pin-layer.ts)). Several results show as Google-style red result markers and a single result keeps Wayline's own pin (PRs #54 and #56, see [Observations](observations.md)); there are no grey dots for lower results. |
| An arrow beside the side panel collapses it so the whole map shows. | [Search help][hc-search] | **Matches.** The side panel can be hidden; below 900 px the rail hides. |
| A Share button at the top of the results list copies a link, shares to a messaging app, or gives HTML to embed the map. | [Search help][hc-search] | **Partly.** Place sharing copies a link; results lists can't be shared, and there is no embed. |
| **Not confirmed by a Google page:** that a query naming one place opens that place's page instead of a list. Ash saw it happen in Google Maps ([Observations](observations.md)). | | **Matches.** A search matching a place's name or another of its names opens it; kinds of place (such as ATM) and nearby chains give a list, which shrinks to a search tag when you switch to Recents or Saved (PR #53). |

## Moving the map after a search

| Google Maps | Source | Wayline today |
|---|---|---|
| In 2016 the web results list refreshed itself as you moved the map, with a checkbox to turn that off. | [Search Engine Roundtable, 2016][ser-2016] | **Partly.** Results stay put while the map moves, and a **Search this area** button replaces them with the current view ([architecture.md](../architecture.md)). |
| **Not confirmed:** today's "Search this area" behaviour on google.com/maps. Google's computer search help, read again on 2026-12-13, still doesn't mention it. | [Search help][hc-search] | |

## Searching nearby without your location

| Google Maps | Source | Wayline today |
|---|---|---|
| Local results are for places near the person's location. Checked 2026-12-14. | [Search help][hc-search] | **Partly.** With your location (Near me, or location allowed), results are near you and each shows its distance from you. A search near a named place ("coffee near Central Library") measures from that place ([main.ts](../../src/main.ts)). |
| When precise location is off, Google estimates a general area from earlier searches (with Web & App Activity on), saved home or work addresses, and the IP address. This is Google Search's location help, which also covers Maps. Checked 2026-12-14. | [Location help][hc-location] | **Won't match.** Wayline doesn't guess where you are from your history or connection, in keeping with its promise that what you do stays in your browser. With no location, a category search looks in the area the map shows, the heading says "in this area", and results show no distance (WAY-58). A new search counts the whole map, including what sits behind the side panel, and then frames the results beside the panel; searching again after moving the map counts only the part left in view. When nothing matches in view, Wayline says so and offers **Search a wider area**, which looks again in an area four times wider each time and moves the map to what it finds. It never falls back to a fixed city. Before this, Wayline ranked the whole place catalog from the map's centre, so a wide view listed cafés in another city as "nearby", about 1,270 km away. |
| **Not confirmed:** what google.com/maps on a computer does with no location at all: whether a category search covers only the visible map, whether results then show a distance, and what it shows when nothing matches in view. Google's help, read on 2026-12-14, doesn't say. | [Search help][hc-search] | **Doesn't match** as far as anyone knows: the wider-area button is Wayline's own choice, so an empty view never looks like a broken search. |

## Filters

| Google Maps | Source | Wayline today |
|---|---|---|
| The web help names Price, Hours and Hotel information filters. | [Search help][hc-search] | **Partly.** Price ($ to $$$$, hidden when results have no price tiers), Rating (3+, 4+, 4.5+ stars, from Mangrove reviews), Open now, Category and Type menus, plus a Clear filters button when filters return zero results. |
| **Not confirmed:** the full chip list (Open now, Top rated, Rating and others) as it appears today. | | |

## How results are ranked

| Google Maps | Source | Wayline today |
|---|---|---|
| Local results are ranked mainly by relevance, distance and prominence. Google says payment doesn't change the ranking and that paid content is labelled. Ask Maps uses the same three factors. Checked 2026-12-13. | [Search help][hc-search], [Ask Maps help][hc-ask-maps] | **Not checked.** Wayline ranks with its own rules in [place-search.ts](../../src/place-search.ts); nobody has compared them with these three factors. Wayline has no paid placement. |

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

All checked 2026-12-12; Search help and Ask Maps help read again 2026-12-13; Search help and Location help read 2026-12-14.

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
