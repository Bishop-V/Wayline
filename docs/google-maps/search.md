# Search

How searching works in Google Maps on the web, and on Android where it differs. Checked 2026-12-12. [Google's developer docs](developer-docs.md) add more detail from Google's own API documentation.

## Search box and suggestions

| Google Maps | Source | Wayline today |
|---|---|---|
| Type an address, place or kind of place, then press Enter or click the search icon. | [Search help][hc-search] | **Matches.** The search bar is at the top left, and `/` focuses it ([main.ts](../../src/main.ts)). |
| Suggestions appear while you type, and can include places that are "relevant to you". | [Search help][hc-search] | **Matches.** Recent searches and live suggestions share one dropdown; up to five matching places while typing ([architecture.md](../architecture.md)). |
| You can remove a suggestion: on the web hover and click Delete, on Android press and hold, then Delete. | [Search help][hc-search] | **Not checked.** Check whether recent searches can be removed one by one. |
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
| On the web the list fills the left side panel. On the map, top results show as red mini-pins and the rest as dots. | [Search help][hc-search] | **Partly.** Results list in the side panel. Several results show as Google-style red result markers and a single result keeps Wayline's own pin (PRs #54 and #56, see [Observations](observations.md)); there are no grey dots for lower results. |
| An arrow beside the side panel collapses it so the whole map shows. | [Search help][hc-search] | **Matches.** The side panel can be hidden; below 900 px the rail hides. |
| A Share button at the top of the results list copies a link, shares to a messaging app, or gives HTML to embed the map. | [Search help][hc-search] | **Partly.** Place sharing copies a link; results lists can't be shared, and there is no embed. |
| **Not confirmed by a Google page:** that a query naming one place opens that place's page instead of a list. Ash saw it happen in Google Maps ([Observations](observations.md)). | | **Matches.** A search matching a place's name or another of its names opens it; kinds of place (such as ATM) and nearby chains give a list, which shrinks to a search tag when you switch to Recents or Saved (PR #53). |

## Moving the map after a search

| Google Maps | Source | Wayline today |
|---|---|---|
| In 2016 the web results list refreshed itself as you moved the map, with a checkbox to turn that off. | [Search Engine Roundtable, 2016][ser-2016] | **Partly.** Results stay put while the map moves, and a **Search this area** button replaces them with the current view ([architecture.md](../architecture.md)). |
| **Not confirmed:** today's "Search this area" behaviour on google.com/maps. | | |

## Filters

| Google Maps | Source | Wayline today |
|---|---|---|
| The web help names Price, Hours and Hotel information filters. | [Search help][hc-search] | **Partly.** Price ($ to $$$$, where places have price tiers), Rating (3+, 4+, 4.5+ stars, from Mangrove reviews), Open now, and a Category menu. |
| **Not confirmed:** the full chip list (Open now, Top rated, Rating and others) as it appears today. | | |

## Ads

| Google Maps | Source | Wayline today |
|---|---|---|
| Ads show as square pins labelled Sponsored, while browsing, searching, getting directions and navigating. | [Ads help][hc-ads] | **Won't match:** No ads. |

## Ask Maps (AI search)

See [Changes in 2025 and 2026](changes-2025-2026.md) for the full story. In short: since March 2026 on mobile, and later on the computer through Menu > Ask Maps, people can ask questions in plain words and get a chat-style answer with places, a custom map and directions ([Ask Maps help][hc-ask-maps], [Google blog][blog-ask-maps]). Wayline has no AI search.

## Sources

All checked 2026-12-12.

- Google Help Center: [Search help][hc-search], [Ads help][hc-ads], [Ask Maps help][hc-ask-maps]
- Google blog: [Ask Maps announcement][blog-ask-maps]
- News: [Android Police][ap-ask-maps], [9to5Google][9to5-ask-maps], [Search Engine Roundtable, 2016][ser-2016]

[hc-search]: https://support.google.com/maps/answer/3092445
[hc-ads]: https://support.google.com/maps/answer/9947218
[hc-ask-maps]: https://support.google.com/maps/answer/16842041
[blog-ask-maps]: https://blog.google/products-and-platforms/products/maps/ask-maps-immersive-navigation/
[ap-ask-maps]: https://www.androidpolice.com/google-maps-immersive-navigation-ask-maps-chat-rollout/
[9to5-ask-maps]: https://9to5google.com/2026/03/12/google-ask-maps/
[ser-2016]: https://www.seroundtable.com/google-maps-updates-search-interface-22888.html
