# Place pages

What Google Maps shows when you open a place, and how people add to it. Checked 2026-12-12. [Google's developer docs](developer-docs.md) add more detail from Google's own API documentation.

## Layout

| Google Maps | Source | Wayline today |
|---|---|---|
| On Android since January 2025, a place opens as a sheet over the map, with a strip of map still showing at the top. | [9to5Google, Jan 2025][9to5-sheets] | **Matches.** On phones the place opens in a sheet; on wide screens in a side pane, with a cover photo and a name that becomes a sticky header as you scroll ([architecture.md](../architecture.md)). |
| Since September 2025 (Material 3 Expressive), the Android place sheet has a docked row of actions (Directions, Start, Ask, Call, Save, Share), tabs above the photos, and pill-shaped buttons. | [9to5Google, Sep 2025][9to5-m3] | **Partly.** Directions, Nearby, Share and Save in the place header ([main.ts](../../src/main.ts)). No Call or Ask buttons. |
| A July 2025 app teardown (unreleased code at the time) showed the Overview regrouped into cards, with Popular times moved above reviews. | [Android Authority, Jul 2025][aa-teardown] | |
| **Not confirmed:** the full set of tabs today. Overview, Reviews and About are documented; Menu, Photos and Updates appear on many places but no source lists the set. | [Search Engine Roundtable, 2022][ser-tabs] shows Overview and Reviews | **Matches.** Tabs: Overview, Reviews, About. Stations add a Departures board. |
| **Not confirmed:** the header's action buttons on the web as one documented set. | | |

## Hours

| Google Maps | Source | Wayline today |
|---|---|---|
| Hours are one of the fields people can suggest changes to. | [Suggest an edit help][hc-edit] | **Matches.** Hours show in the place's own time zone, the week listed from today, with "Closed" days and a "Suggest new hours" button that opens the hours editor (PR #41). |
| **Not confirmed:** the exact layout of the hours list and the wording of "Suggest new hours" on the web. | | |

## Reviews

| Google Maps | Source | Wayline today |
|---|---|---|
| Clicking the review count under the place's name opens its reviews. "Write a review" takes a star rating, text and photos. | [Reviews help (computer)][hc-reviews] | **Partly.** Reviews tab from Mangrove, an open review service. |
| Each review can be marked helpful (with a count), shared, or reported. Owners of a verified business can reply. | [Reviews help (computer)][hc-reviews] | **Not checked.** |
| Reviews are public and show the writer's name. Anonymous reviews aren't allowed. An edited review shows the date of its last edit. | [Reviews help (Android)][hc-reviews-android] | **Not checked.** |
| Since late 2024 (US, mobile), Gemini writes a summary of reviews under the rating breakdown, and a box lets people ask questions about the place; answers quote reviews. | [9to5Google, Oct 2024][9to5-gemini-2024] | **Doesn't match.** No summaries. |
| The old Questions and answers section was phased out in December 2025, replaced by an "Ask" button that answers from the business profile, its reviews and its website. Reported by a blog quoting Google's forum, not by Google directly. | [Capconvert][capconvert-qa] (blog) | **Doesn't match.** No Q&A. |
| **Not confirmed:** today's review sort options and topic filters. | | |

## Popular times and wait times

| Google Maps | Source | Wayline today |
|---|---|---|
| An hourly bar chart shows how busy a place usually is, scaled to its busiest hour of the week, with live busyness on top. It also shows typical visit length and wait times. It comes from people's location data, only appears when Google has enough data, and owners can't set it. | [Business Profile help][hc-popular] | **Won't match:** Wayline has no comparable data, and collecting it would mean tracking where people go, against its privacy stance. |

## Photos

| Google Maps | Source | Wayline today |
|---|---|---|
| Reviews can include photos, and photos earn Local Guides points (see [Contributions](contributions.md)). | [Reviews help (computer)][hc-reviews] | **Partly.** Wikimedia Commons photos with a full-screen gallery, nearby Panoramax pictures, and uploads to Commons with the visitor's own account ([commons-photos.md](../commons-photos.md)). |

## Suggest an edit and claiming a business

| Google Maps | Source | Wayline today |
|---|---|---|
| "Suggest an edit" changes one field; "Edit information" changes several at once. Fields: name, category, pin or address, hours, phone, website, open or closed, and EV connectors. | [Suggest an edit help][hc-edit] | **Matches.** Place pages let people suggest edits; signed-in OpenStreetMap users can edit details directly, others file public OpenStreetMap Notes ([contributions.md](../contributions.md)). |
| Where you know a detail is wrong but not the right value, "Don't know, but this is incorrect" is an option. | [Suggest an edit help][hc-edit] | **Matches.** Notes can describe a problem without a fix. |
| Every edit is reviewed by Google before it shows. | [Suggest an edit help][hc-edit] | **Won't match:** OpenStreetMap edits are live at once, as OpenStreetMap works; Notes wait for a mapper. |
| Business owners claim a place from "Claim this business" > "Manage now", then verify. | [Claim help][hc-claim] | **Doesn't match.** No business accounts. |

More on editing in [Contributions](contributions.md).

## Accessibility information

| Google Maps | Source | Wayline today |
|---|---|---|
| With "Emphasize accessibility info" on (Android, some countries), places show a wheelchair icon, and tapping it gives a summary of entrance, restroom, seating, parking and lift access. | [Accessibility help (Android)][hc-a11y-android] | **Partly.** A wheelchair access row and badge from the OpenStreetMap `wheelchair` tag ([main.ts](../../src/main.ts)). |

## Sources

All checked 2026-12-12.

- Google Help Center: [Suggest an edit help][hc-edit], [Reviews help (computer)][hc-reviews], [Reviews help (Android)][hc-reviews-android], [Business Profile help][hc-popular], [Claim help][hc-claim], [Accessibility help (Android)][hc-a11y-android]
- News: [9to5Google, Jan 2025][9to5-sheets], [9to5Google, Sep 2025][9to5-m3], [9to5Google, Oct 2024][9to5-gemini-2024], [Android Authority, Jul 2025][aa-teardown], [Search Engine Roundtable, 2022][ser-tabs]
- Blog: [Capconvert][capconvert-qa]

[hc-edit]: https://support.google.com/maps/answer/7084895
[hc-reviews]: https://support.google.com/maps/answer/9368246
[hc-reviews-android]: https://support.google.com/maps/answer/6230175?hl=en-GB&co=GENIE.Platform%3DAndroid
[hc-popular]: https://support.google.com/business/answer/6263531
[hc-claim]: https://support.google.com/business/answer/2911778
[hc-a11y-android]: https://support.google.com/maps/answer/6396990?hl=en&co=GENIE.Platform%3DAndroid
[9to5-sheets]: https://9to5google.com/2025/01/21/google-maps-redesign-sheets/
[9to5-m3]: https://9to5google.com/2025/09/17/google-maps-m3-expressive/
[9to5-gemini-2024]: https://9to5google.com/2024/10/31/google-maps-gemini/
[aa-teardown]: https://www.androidauthority.com/google-maps-listing-page-ui-tweaks-3579240/
[ser-tabs]: https://www.seroundtable.com/google-maps-new-local-panel-with-images-tabs-33673.html
[capconvert-qa]: https://www.capconvert.com/learn/blog/google-s-new-ask-button-is-replacing-q-a-in-maps-how-to-optimize-for-it
