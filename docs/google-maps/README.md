# Google Maps reference

Wayline aims to feel familiar to people who use Google Maps, while keeping its own colours, icons and map style. These notes describe how Google Maps looks and behaves today, area by area, so a change to Wayline can be checked against it. Each page also says whether Wayline matches each behaviour, chose not to, or doesn't yet.

Last checked: **2026-12-12**, with the web pages (search, place pages, sharing and embeds, developer docs, changes) extended and [mobile apps, navigation and AI](apps-navigation-ai.md) added on **2026-12-13**. Every claim links to the page it came from, and each page lists its sources with the date they were read. The notes summarise those pages in our own words; nothing here is copied from Google's text or images.

## Pages

| Area | What it covers |
|---|---|
| [The map](map.md) | Zoom scale, when details appear, colours, place pins, 3D buildings, dark mode |
| [Layers and Street View](layers-and-street-view.md) | The Layers button, map types, map details panel, legends, Street View, Immersive View |
| [Search](search.md) | Search box, suggestions, category chips, results list, filters, ads, Ask Maps |
| [Place pages](place-pages.md) | Header, actions, tabs, hours, reviews, popular times, photos, suggest an edit |
| [Saved, Recents and sharing](saved-recents-sharing.md) | Saved places, lists, the Recents side bar, You tab, share links, embedding a map, URL formats, location sharing |
| [Directions and navigation](directions-and-navigation.md) | Travel modes, stops, route options, time of travel, transit options, turn-by-turn, Immersive Navigation |
| [Mobile apps, navigation and AI](apps-navigation-ai.md) | Android and iOS home screen and bottom sheets, Explore and "For you", turn-by-turn navigation, transit and live trips, Immersive View/Navigation, Ask Maps and Gemini, saving, Timeline, offline maps, contributing |
| [Map menu and measuring](map-menu-and-measure.md) | The right-click menu, dropped pins, coordinates, measuring distance |
| [Contributions](contributions.md) | Suggest an edit, add a place, road edits, reviews, Local Guides, edit status |
| [Accessibility and keyboard](accessibility-and-keyboard.md) | Screen readers, keyboard map mode, shortcuts, wheelchair information |
| [Settings, Timeline and offline](settings-timeline-offline.md) | Units, theme, language, history, incognito, Timeline, offline maps |
| [Observations](observations.md) | What Ash has seen in Google Maps and pointed out with screenshots, and what Wayline did about each |
| [Google's developer docs](developer-docs.md) | What Google's Maps Platform documentation shows about place types, basemap styling, zoom limits, search, place cards, routes, search along a route, air quality and AI answers |
| [Changes in 2025 and 2026](changes-2025-2026.md) | Gemini, Ask Maps, Immersive Navigation, the high-visibility map style |

## How to use these notes

- **Check the area before changing it.** When you work on search, place pages, the map style or any other area here, read its page first and keep Wayline's behaviour close to what people already know, in Wayline's own look.
- **Web first, Android where it differs.** Wayline's main client is the web app, so each page describes the web version of Google Maps first and notes the Android app where it behaves differently. The Android app in [android/](../../android/README.md) can follow the Android notes.
- **Trust Google's own pages most.** Sources are marked by kind. Google's Help Center, blog and developer docs come first. News sites (9to5Google, Android Authority, TechCrunch and others) fill gaps and report recent changes. A few lines rest on forums, blogs or app teardowns, and they say so.
- **"Wayline today" says where Wayline stands.** Each entry opens with one of these, then what Wayline has:
  - **Matches**: Wayline does what Google Maps does, in its own look.
  - **Partly**: some of it matches; the entry says what doesn't.
  - **Won't match:** a deliberate choice, with the reason (no free data source, privacy, how OpenStreetMap works, no ads).
  - **Doesn't match**: Wayline simply doesn't do this, and nobody has decided against it. It may come later.
  - **Not checked**: nobody has compared Wayline with this yet.

  Wayline doesn't need to match Google Maps exactly. When a change chooses not to follow a Google behaviour, mark it **Won't match** with the reason, so nobody later "fixes" it back. A blank entry means the row is background or not confirmed. The entries were written from the code on `main` at commit `46c3bd4` and [docs/migration.md](../migration.md); update them when you change a feature.
- **Always document what you match.** Google doesn't publish its source or most of its rules, so these pages are the reference. Any change that matches a Google Maps behaviour records that behaviour here in the same pull request, with a source link or, when it came from looking at Google Maps or a screenshot, as an entry in [Observations](observations.md) with the date. This rule is also in [AGENTS.md](../../AGENTS.md).
- **Don't copy Google.** Match the behaviour and the place of things, not Google's wording, icons, colours or images. Wayline must stay city-agnostic, so no example here should become a Calgary-only rule.

## Gaps: things these notes could not confirm

No public Google page documents these, Google's developer docs included ([checked 2026-12-12](developer-docs.md)), so they need a look at google.com/maps itself before anyone relies on them:

- The full right-click menu, item by item and in order. Only coordinates at the top and "Measure distance" are documented.
- The zoom levels at which labels, house numbers, POI pins, parking and transit stops first appear in Google Maps. The developer docs only give Google's general zoom scale, 3D buildings and road surfaces at zoom 17, and tilt limits; they say each label and pin shows "whenever the zoom level permits" without saying when. Use [Observations](observations.md).
- Exact colours of the current Google palette. The developer docs don't publish them; they only show inside Google's style editor.
- The order of sections on a place page. Google's ready-made place card has a fixed order, now listed in [Google's developer docs](developer-docs.md#place-cards) (checked 2026-12-13), but nothing says google.com/maps uses the same order.
- The current "Search this area" button and whether results refresh as the map moves. Google's search help still doesn't mention it (read again 2026-12-13).
- The full list of result filter chips (only Price, Hours and Hotel information are documented) and of place page tabs (only Overview, Reviews and About are documented together).
- Whether the web app has a dark theme (only Android is documented). A search on 2026-12-13 found only third-party browser extensions that darken it, which suggests it has none.
- How reviews can be sorted. Review topic chips are documented ([Place pages](place-pages.md#reviews)); sort options are not.
- Everything in the Ctrl+/ shortcut dialog beyond the seven keys on the accessibility page.
- Whether Immersive Navigation has reached countries outside the US.

## Updating these notes

When you check a fact again, update the claim, its source and the "checked" date in that page's Sources list. If Google changes something Wayline copied, note it in the page and open an issue, rather than changing Wayline silently.
