# Place pages

What Google Maps shows when you open a place, and how people add to it. Checked 2026-12-12. [Google's developer docs](developer-docs.md) add more detail from Google's own API documentation.

## Layout

| Google Maps | Source | Wayline today |
|---|---|---|
| On Android since January 2025, a place opens as a sheet over the map, with a strip of map still showing at the top. | [9to5Google, Jan 2025][9to5-sheets] | **Matches.** On phones the place opens in a sheet half the screen high with the map above it, and a handle drags it to full height and back, or a tap on the handle switches between the two ([place-sheet.ts](../../src/place-sheet.ts)). On wide screens it opens in a side pane. Both have a cover photo and a name that becomes a sticky header as you scroll ([architecture.md](../architecture.md)). |
| Since September 2025 (Material 3 Expressive), the Android place sheet has a docked row of actions (Directions, Start, Ask, Call, Save, Share), tabs above the photos, and pill-shaped buttons. | [9to5Google, Sep 2025][9to5-m3] | **Partly.** Directions, Nearby, Share and Save in the place header ([main.ts](../../src/main.ts)). No Call or Ask buttons. |
| A July 2025 app teardown (unreleased code at the time) showed the Overview regrouped into cards, with Popular times moved above reviews. | [Android Authority, Jul 2025][aa-teardown] | |
| On desktop web (checked live 2026-12-14, signed-out limited view on restaurants and landmarks), only Overview, Reviews and About tabs appeared; **Not confirmed:** extra tabs (Menu, Photos, Updates) when signed in. | [Observations](observations.md), [Search Engine Roundtable, 2022][ser-tabs] | **Matches.** Tabs: Overview, Reviews, About. Stations add a Departures board. |
| On desktop web (checked live 2026-12-14), the header action buttons sit in a single row in this order: Directions, Save, Nearby, Send to phone, Share. Overview sections run: hero photo; title, rating/count, category + wheelchair icon; tabs; actions; booking link (if any); editorial summary; details list (address, Located in, expandable hours, booking/order links, website, phone, plus code, attributes); Suggest an edit; Photos; Review summary; Reviews. Hovering a map pin shows a floating preview card (photo strip, Directions & Save, name, rating, category + wheelchair icon, open/closed status, booking link; no price level appeared in signed-out limited view). | [Observations](observations.md) | **Partly.** Directions, Nearby, Share and Save in the place header ([main.ts](../../src/main.ts)); same general Overview flow without booking links or review snippets; pin hover preview shows cover photo, name, category and open/closed status ([map-place-preview.ts](../../src/map-place-preview.ts)). |

## Hours

| Google Maps | Source | Wayline today |
|---|---|---|
| Hours are one of the fields people can suggest changes to. | [Suggest an edit help][hc-edit] | **Matches.** Hours show in the place's own time zone, the week listed from today, with "Closed" days and a "Suggest new hours" button that opens the hours editor (PR #41). |
| On the web, the hours list is headed by the place's name, starts from today and runs through the week, shows "Closed" on closed days and times like "8:30 a.m.–4 p.m.", and ends with a "Suggest new hours" link. Seen in Ash's screenshot of a Vancouver place, 2026-12-12. | Observed (screenshot) | **Matches** (PR #41). |
| A place that is temporarily closed says "Temporarily closed" in red under its kind and in place of the hours, with a red warning triangle beside the hours row; on the map its label adds "Temporarily closed" under the name. Seen live on 2026-12-17 and in Ash's screenshot of 2026-12-14. | [Observations](observations.md#place-pages) | **Partly.** Wayline reads it from the OpenStreetMap `opening_hours` tag: `off` or `closed` on its own, or a rule for dates in a given year that is `off` or `closed` today and runs over more than one day (for example `Mo-Fr 08:00-18:00; 2026 Dec 01-2027 Jan 15 off`). The place page says "Temporarily closed" under the kind and in place of the hours, with a red warning triangle; the hover card and the result list say it in place of today's hours; "Open now" leaves the place out. Such a rule for today alone is a one-day closure and shows as "Closed" for today. Dated rules that aren't in effect are skipped so the weekly hours still show; special hours for today (a dated rule with times) aren't read yet, so the raw value shows. **Won't match:** lifecycle tags such as `disused:shop=*` mean a place has stopped trading, and those places aren't in Wayline's place catalog at all. **Doesn't match** yet: the line under the name on map labels ([place-hours.ts](../../src/place-hours.ts)). |
| Ash asked on 2026-12-10 for hours to be edited the way Google Maps does it, including places that are open 24 hours. **Not confirmed:** the layout of Google's own hours editor. | Ash | **Partly.** Wayline's own day picker: each day is Closed, Open 24 hours, or open with one or more time ranges, and a range can end the next day. |

## Reviews

| Google Maps | Source | Wayline today |
|---|---|---|
| Clicking the review count under the place's name opens its reviews. "Write a review" takes a star rating, text and photos, and the Reviews section opens with an overall rating average, total count and 5-to-1 star breakdown bars. | [Reviews help (computer)][hc-reviews], [Observations](observations.md) | **Partly.** Reviews tab from Mangrove, an open review service. Wayline shows an overall rating average, review count and 5-to-1 star breakdown bars above Mangrove reviews ([reviews.ts](../../src/reviews.ts), `renderPlaceReviews` in [main.ts](../../src/main.ts)). Each review shows its rating as stars with the date, and an info button opens its source on Mangrove and its licence, which the licence asks to be credited ([review-item.ts](../../src/review-item.ts), [credit-button.ts](../../src/credit-button.ts)). **Write a review** takes stars and optional text, no photos; it needs a Wayline account, and the browser signs the review with the account's Mangrove key and sends it to Mangrove ([mangrove.ts](../../src/mangrove.ts)). |
| Each review can be marked helpful (with a count), shared, or reported. Owners of a verified business can reply. | [Reviews help (computer)][hc-reviews] | **Not checked.** |
| Reviews are public and show the writer's name. Anonymous reviews aren't allowed. An edited review shows the date of its last edit. | [Reviews help (Android)][hc-reviews-android] | **Not checked.** |
| Since late 2024 (US, mobile), Gemini writes a summary of reviews under the rating breakdown, and a box lets people ask questions about the place; answers quote reviews. | [9to5Google, Oct 2024][9to5-gemini-2024] | **Won't match** AI text summaries: Wayline shows the quantitative 5-to-1 star summary (`reviewSummary` in [reviews.ts](../../src/reviews.ts)) without AI-generated prose. |
| The old Questions and answers section was phased out in December 2025, replaced by an "Ask" button that answers from the business profile, its reviews and its website. Reported by a blog quoting Google's forum, not by Google directly. | [Capconvert][capconvert-qa] (blog) | **Doesn't match.** No Q&A. |
| On a computer, "Helpful" votes for a review; the writer is told, but not who voted. Click again to take the vote back. "Flag as inappropriate" under More reports a review. Checked 2026-12-13. | [Reviews help (computer)][hc-reviews] | **Doesn't match.** Mangrove reviews are shown read-only; votes and reports happen on Mangrove. |
| Editing a review changes its date to the date of the last edit. Your own reviews are edited or deleted from Menu > Your contributions > Reviews. | [Reviews help (computer)][hc-reviews] | **Partly.** Wayline shows the date Mangrove gives (`issued`). Your own reviews have **Edit** and **Delete** right on the place page, rather than in a list of your contributions; an edit is a new signed review that replaces the old one on Mangrove, dated when it was made. |
| Since November 2025, on Android, iOS and the computer, people can post reviews under a nickname and their own picture instead of their real name. Reviews stay tied to the Google account. | [Google blog, Nov 2025][blog-nov-2025-holiday], [9to5Google, Nov 2025][9to5-nicknames] | **Matches.** Mangrove reviews show the writer's chosen nickname, or "Mangrove reviewer" when there is none, linked to that reviewer's page on Mangrove ([main.ts](../../src/main.ts)). Reviews written in Wayline carry the account's username, or its OpenStreetMap name. Each review starts with a round picture: the reviewer's profile picture when they are an account on the same Wayline server, else the first letter of their name, or a person icon when they gave none ([review-item.ts](../../src/review-item.ts)). |
| **Place topics:** with enough reviews, Google picks short keywords and phrases that people often mention. They show as chips that filter the reviews to that topic, and may show whether people felt good or bad about it. Owners can't set them. Confirmed on desktop web 2026-12-14 ([Observations](observations.md)). | [Business summaries help][hc-summaries], [Observations](observations.md) | **Doesn't match.** Few places have enough Mangrove reviews for topics to mean anything yet. |
| **Review snippets:** quotes picked from reviews, with often-mentioned words in bold and a count of how many other people said the same. | [Business summaries help][hc-summaries] | **Doesn't match.** |
| Hotels on the computer get one reviews section that mixes Google reviews with reviews from other sites, with summaries licensed from a review company. | [Business summaries help][hc-summaries] | **Won't match:** Wayline uses open reviews only and has no licensed review data. |
| **Not confirmed:** signed-in review sort options. A Sort button appears on desktop web, but clicking it while signed out (checked 2026-12-14) opens a sign-in prompt instead of a sort menu. | [Observations](observations.md) | **Partly.** When a place has two or more Mangrove reviews, Wayline offers a Sort selector (Newest, Highest rating, Lowest rating) ([reviews.ts](../../src/reviews.ts), [main.ts](../../src/main.ts)). |

## Summaries and tips

| Google Maps | Source | Wayline today |
|---|---|---|
| A place can have three kinds of short text: a description the owner writes, an editorial summary written by Google's own writers (shown on the map and by the rating), and snippets built from reviews. A wrong summary can be reported from More > Report summary. Checked 2026-12-13. | [Business summaries help][hc-summaries] | **Partly.** Places linked to Wikidata show a short overview with "Read more" ([place-description.ts](../../src/place-description.ts), `renderPlaceDescription` in [place-cover.ts](../../src/place-cover.ts)). Countries, regions, cities and other named areas take theirs from Wikipedia only; other places show their OpenStreetMap description first. No owner descriptions. |
| **Know before you go** (November 2025, US, Android and iOS): Gemini reads reviews and other sources and lists tips such as how to book, dishes people like and where to park. Each tip opens for more detail. | [Google blog, Nov 2025][blog-nov-2025-holiday] | **Partly.** **Won't match:** Wayline writes no AI summaries from reviews; its facts come straight from OpenStreetMap tags. On the Overview tab, a "Good to know" section gathers practical facts (parking, wheelchair access, toilets, reservations, payment methods, takeaway or delivery, outdoor seating, Wi-Fi, dogs allowed, smoking) whenever a place has at least two ([good-to-know.ts](../../src/good-to-know.ts), [place-presentation.ts](../../src/place-presentation.ts)). |
| **Menu highlights:** a restaurant's popular dishes with photos and reviews. **Reserve:** book a table through a booking partner. **Directory** tab at airports: restaurants, shops, lounges, parking and car hire inside. All listed in Google's February 2025 post; platforms not stated. | [Google blog, Feb 2025][blog-20-features] | **Won't match** menu highlights and Reserve: OpenStreetMap has no dish data, and Wayline has no booking partners. Directory: **Not checked** against Wayline's indoor maps ([indoor.ts](../../src/indoor.ts)). |

## Popular times and wait times

| Google Maps | Source | Wayline today |
|---|---|---|
| An hourly bar chart shows how busy a place usually is, scaled to its busiest hour of the week, with live busyness on top. It also shows typical visit length and wait times. It comes from people's location data, only appears when Google has enough data, and owners can't set it. | [Business Profile help][hc-popular] | **Won't match:** Wayline has no comparable data, and collecting it would mean tracking where people go, against its privacy stance. |

## Photos

| Google Maps | Source | Wayline today |
|---|---|---|
| Reviews can include photos, and photos earn Local Guides points (see [Contributions](contributions.md)). | [Reviews help (computer)][hc-reviews] | **Partly.** Wikimedia Commons photos with a full-screen gallery, nearby Panoramax pictures, and uploads to Commons with the visitor's own account, on Commons' own upload page where the site has no Wikimedia app ([commons-photos.md](../commons-photos.md)). |
| **Not confirmed:** a place's main photo heads its place page and also shows in the card over its pin and in Recents. No Google page says which photo is chosen. See [Observations](observations.md). | | **Matches** (PR #76): the first indexed photo, or else the place's Commons main image from Wikidata, leads in all of them. |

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
| With "Emphasize accessibility info" on (Android, some countries), places show a wheelchair icon, and tapping it gives a summary of entrance, restroom, seating, parking and lift access. | [Accessibility help (Android)][hc-a11y-android] | **Partly.** A wheelchair access row and badge from the OpenStreetMap `wheelchair` tag ([main.ts](../../src/main.ts)), plus wheelchair access and wheelchair-accessible toilets inside "Good to know" when two or more practical details are present ([good-to-know.ts](../../src/good-to-know.ts)). |

## Sources

All checked 2026-12-12, except the pages marked 2026-12-13; desktop web checked live 2026-12-14.

- Google Help Center: [Suggest an edit help][hc-edit], [Reviews help (computer)][hc-reviews], [Reviews help (Android)][hc-reviews-android], [Business Profile help][hc-popular], [Claim help][hc-claim], [Accessibility help (Android)][hc-a11y-android], [Business summaries help][hc-summaries] (2026-12-13)
- Google blog: [Feb 2025][blog-20-features], [Nov 2025][blog-nov-2025-holiday] (both 2026-12-13)
- News: [9to5Google, Jan 2025][9to5-sheets], [9to5Google, Sep 2025][9to5-m3], [9to5Google, Oct 2024][9to5-gemini-2024], [Android Authority, Jul 2025][aa-teardown], [Search Engine Roundtable, 2022][ser-tabs], [9to5Google, Nov 2025][9to5-nicknames] (2026-12-13)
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
[hc-summaries]: https://support.google.com/business/answer/6088158
[blog-20-features]: https://blog.google/products/maps/20-years-google-maps-20-features/
[blog-nov-2025-holiday]: https://blog.google/products-and-platforms/products/maps/holiday-gemini-tips-new-explore-tab/
[9to5-nicknames]: https://9to5google.com/2025/11/19/google-maps-review-nicknames/
[capconvert-qa]: https://www.capconvert.com/learn/blog/google-s-new-ask-button-is-replacing-q-a-in-maps-how-to-optimize-for-it
