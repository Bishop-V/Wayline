# Observations from Google Maps

Things Ash noticed in Google Maps and pointed out with screenshots, so that Wayline can match them. Google doesn't document most of these, so they rest on what Google Maps showed on screen, not on a help page. Each line says when it was seen and where Wayline stands: **Matches**, **Partly**, **Won't match** with the reason, **Doesn't match** yet, or **Not checked** (see [How to use these notes](README.md#how-to-use-these-notes)).

Add to this page whenever someone compares Wayline with Google Maps by looking at it: say what was seen, on which platform if known, and the date.

Zoom numbers here are Google's. MapLibre's zoom is one lower for the same scale, so Google z17 is MapLibre z16 (see [The map](map.md)).

## The map

| Seen in Google Maps | Seen | Wayline today |
|---|---|---|
| Buildings, parking lots and some other details first appear at Google z17. | 2026-12-12 | **Matches**, one step lower in MapLibre's numbering. Buildings fade in from MapLibre 15.5 and are fully drawn at 16 (PR #50). Parking lots and aisles from MapLibre 16, fading in from 15.5 (PR #46). |
| Traffic lights appear from Google z17, one per junction. | 2026-12-12 | **Matches.** From MapLibre 16, one icon per junction (PR #29). |
| Parking lots are near white with soft grey diagonal stripes and a faint edge; the aisles are wide pale lines. | 2026-12-12 | **Partly.** Matched in the WebGL map (PR #46); the 2D fallback map has no stripes. |
| Motorways and ramps are slate blue-grey, not yellow. | 2026-12-12 | **Matches** (PR #33), in line with the 2023 colour refresh in [The map](map.md). |
| Roads join with rounded shapes at junctions. | 2026-12-12 | **Partly.** Round joins and ends (PR #29). Corner fillets aren't possible from centre-line tiles. |
| Map contrast is stronger than Wayline's was: darker street and place names, roads with clear edges. | 2026-12-12 | **Matches** in the light theme. Local streets light slate with a darker edge, names dark slate passing WCAG AA (PR #50). The dark theme's colours were left as they were. |

## Labels

| Seen in Google Maps | Seen | Wayline today |
|---|---|---|
| Map labels never overlap each other. | 2026-12-12 | **Matches.** Pin names avoid tile labels; the WebGL pin layer hides labels under names (PR #25). |
| Street names are shortened on the map: "St", "Ave", "Trl" and so on. | 2026-12-12 | **Matches** on the map. Map labels shorten street words (PR #27, [street-names.ts](../../src/street-names.ts)); search and addresses keep full words. |
| Label text sits on a soft, blurred white glow rather than a hard outline. River names are the exception and have no glow. | 2026-12-12 | **Doesn't match** yet; being worked on in the place subtitles and label glow task. |
| From a certain zoom, businesses get a second line under their name saying what they are, such as "Pizza" or "Canadian". The line is fixed text that simply appears at that zoom. | 2026-12-12 | **Partly.** A kind line from MapLibre 17 exists (PR #28); matching Google's zoom and wording is being worked on in the place subtitles and label glow task. |

## Pins

| Seen in Google Maps | Seen | Wayline today |
|---|---|---|
| The selected place's pin turns red, and its name turns red too, without the pin growing. | 2026-12-12 | **Matches** (PR #28). |
| Pins have a soft, blurred shadow, not a hard one. | 2026-12-12 | **Matches** (PR #54). |
| Cash machines have their own blue-violet pin with a cash icon. | 2026-12-12 | **Matches** (PR #49). |
| When a search gives several results, every result shows as the same small red marker centred on the place, in place of its category pin: a red disc with a white edge and a white ring round a dark red centre. A search with one result, and the result you select, keep the normal main pin. Ash confirmed this reading. | 2026-12-12 | **Matches** (PRs #54 and #56). Lists such as Recents can show the same marker. How it's drawn and placed is in the "Search result markers" note in [architecture.md](../architecture.md). |

## Search

| Seen in Google Maps | Seen | Wayline today |
|---|---|---|
| Pressing a category chip such as Restaurants types the word into the search box as real text, the same as typing it and pressing Enter. | 2026-12-12 | **Matches** (PR #51). Pressing the active chip again clears it. The Android app has no chips. |
| Searching a place's name, or another name it is known by, opens that place directly instead of a list. | 2026-12-12 | **Matches** (PR #53). Chains close together still give a list. |
| Searching a kind of thing (such as ATM) gives a list, and when you switch to Recents or Saved the search shrinks to a tag at the top; pressing the tag brings the list back. | 2026-12-12 | **Matches** (PR #53); list searches are also saved to Recents. |

## Recents

| Seen in Google Maps | Seen | Wayline today |
|---|---|---|
| "More" under recent history, or Recents in the side bar, opens a full Recents panel. Entries are grouped by day, each has a checkbox, and the panel offers Select all, Copy links and Directions for the selected places. | 2026-12-12 | **Matches** on the web (PR #52, [recents.ts](../../src/recents.ts)): grouped by day, a checkbox and a remove button on each, Select all, copy links and directions. The Android app has no Recents. |
| Recents shows each place with its category icon, the same icons the map uses. | 2026-12-12 | **Doesn't match** yet; being worked on with the pins task. |

## OpenStreetMap conventions checked the same day

Not a Google Maps observation, but settled while comparing: US and Canadian phone numbers are written `+1-NXX-NXX-NXXX`, with a hyphen after the +1, which is the form the OpenStreetMap wiki prefers ([Key:phone][osm-phone], checked 2026-12-12). Wayline saves numbers that way (PR #47, [phone.ts](../../src/phone.ts)).

[osm-phone]: https://wiki.openstreetmap.org/wiki/Key:phone
