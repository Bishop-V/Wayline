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
| Zoomed out to a province, a highway reads as one unbroken line of even width and colour between cities, and the highways that link towns stay visible. Ash reported that Wayline's highways looked broken and thin at these zooms (screenshots of the Calgary region, Okotoks, and Kamloops to Kelowna and Banff). **Not confirmed** against a Google screenshot: Google's exact widths, and the zoom at which each road class appears. | 2026-12-14 | **Partly** (PR #76). Motorways and trunk roads draw as one class with the same width and edge from MapLibre 5, so a highway no longer changes look where OpenStreetMap's class changes (as on Highway 2 south of Okotoks). Primary roads get a thin line with a fine edge from MapLibre 7. **Won't match** below MapLibre 6 (Google 7) for now: the Protomaps basemap only carries motorways there, trunk roads from 6 and primary roads from 7, so a highway that is tagged trunk or primary is missing until then. Fixing that needs a basemap built with lower zooms for those roads. |
| Roads join with rounded shapes at junctions. | 2026-12-12 | **Partly.** Round joins and ends (PR #29). Corner fillets aren't possible from centre-line tiles. |
| Map contrast is stronger than Wayline's was: darker street and place names, roads with clear edges. | 2026-12-12 | **Matches** in the light theme. Local streets light slate with a darker edge, names dark slate passing WCAG AA (PR #50). The dark theme's colours were left as they were. |

## Labels

| Seen in Google Maps | Seen | Wayline today |
|---|---|---|
| Map labels never overlap each other. | 2026-12-12 | **Matches.** Pin names avoid tile labels; the WebGL pin layer hides labels under names (PR #25). |
| Street names are shortened on the map: "St", "Ave", "Trl" and so on. | 2026-12-12 | **Matches** on the map. Map labels shorten street words (PR #27, [street-names.ts](../../src/street-names.ts)); search and addresses keep full words. |
| Label text sits on a soft, blurred white glow rather than a hard outline. River names are the exception and have no glow. | 2026-12-12 | **Matches** on the WebGL map and Android: every name has a 2 px halo that fades over 1.5 px (`labelGlow` in [map-palette.ts](../../src/map-palette.ts)); lake, river and sea names have none and pass WCAG AA on the water. The 2D fallback map's pin names glow; its street names keep a thin outline. |
| From Google z18, places to eat, shops and hotels get a smaller second line in the name's colour saying what they are. Places to eat show their cuisine ("Pizza", "Sandwich", "Canadian", "Chinese", "Ice Cream", "Fast Food"); shops show their kind ("Convenience store", "Vacuum cleaner store", "Gift basket store"). It shows even when the name says the same ("Pizza Hut" over "Pizza"). Gas stations, car washes, childcare, spas, clinics and other services had none. At z17 (50 m scale bar) no place had one; at z18 (20 m) they did. | 2026-12-12 | **Matches** on the web, from MapLibre 17 (= Google z18): cuisine first for places to eat, else the kind's name from iD's presets ([place-subtitles.json](../../src/place-subtitles.json), `placeDetail` in [map-renderer.ts](../../src/map-renderer.ts)); only food, shopping and hotel pins get it. Hotel star ratings and review scores aren't shown. Android pins have no second line yet. |
| Long place names wrap to at most two short lines, and the second line ends in "…" ("Foundations for the Future Charter…", "Glendale & Glendale Meadows Community…"). | 2026-12-12 | **Matches.** Lines are at most 9.5 rem wide (`placeLineLimit` in [map-renderer.ts](../../src/map-renderer.ts)); names that need more are cut at the end of the second line. Campus titles over their grounds still use wider lines. |
| A large park is labelled with its own name when zoomed out. A named area inside it, such as an off-leash dog area, doesn't take its place. In Ash's Google Maps screenshot of north Calgary at district zoom, Nose Hill Park shows its name and the off-leash area inside it has no label, while Wayline showed "Nose Hill Park Off-Leash Area" where the park's name should be, and both names at the same size closer in. **Not confirmed:** the zoom at which Google first names such an inner area, and the size of its name. | 2026-12-12 | **Matches** at district zoom (PR #63). Off-leash areas and playgrounds (`leisure=dog_park`, `leisure=playground`) never show before MapLibre 14 (= Google 15), however big they are, and are placed after the park around them, so the park's name wins any overlap ([poi-symbols.ts](../../src/poi-symbols.ts)). An off-leash area mapped as an area shows its name alone on its ground at 85% of a place name's size, on the WebGL and 2D maps (playgrounds keep a pin); that size is Wayline's choice, since Google's wasn't checked. The rule goes by kind, so it works in any city and also delays a dog park that stands alone. Android draws no labels for these kinds. |

## Selected areas

| Seen in Google Maps | Seen | Wayline today |
|---|---|---|
| Selecting a neighbourhood (Beddington Heights in Calgary, on the web with the satellite map) draws only a red dotted outline round it. The map inside and outside the outline looks the same as before: nothing is dimmed, shaded or lightened. | 2026-12-12 | **Matches** on the WebGL and 2D maps. Wayline used to dim the map outside the outline, which made the inside look lighter; that is gone, and only the dashed outline is drawn. The Android app has no area selection yet. |
| The selected neighbourhood's name stays as the map's own grey capital-letter label, in its usual place. No second, red copy of the name is added. | 2026-12-12 | **Matches.** Wayline used to add the name a second time in red. Now the WebGL map keeps only the map's own label, moved to a layer above the pins (filtered to that one place) so pins make way for it and it never disappears. The 2D map leaves its own label as it is, since pin names there never cover map labels. Cities, provinces and countries work the same way. |

## Pins

| Seen in Google Maps | Seen | Wayline today |
|---|---|---|
| The selected place's pin turns red, and its name turns red too, without the pin growing. | 2026-12-12 | **Matches** (PR #28). |
| Pins have a soft, blurred shadow, not a hard one. | 2026-12-12 | **Matches** (PR #54). |
| Cash machines have their own blue-violet pin with a cash icon. | 2026-12-12 | **Matches** (PR #49). |
| A named bridge such as Calgary's Peace Bridge is a place with its own grey pin and a bridge icon, and its name sits beside the pin with a short description under it. | 2026-12-12 | **Partly.** Named bridges (OpenStreetMap `man_made=bridge` or `building=bridge` areas and points) read "Bridge" on place pages and in search and get a grey pin with Wayline's own bridge icon, from MapLibre 16, or 14.5 for bridges with a Wikidata link ([poi-symbols.ts](../../src/poi-symbols.ts), [prepare-places.mjs](../../scripts/prepare-places.mjs), [osm-details.ts](../../src/osm-details.ts)). No line under the name: Wayline has no short written descriptions like Google's, and its kind line is only for places to eat, shops and hotels. Bridges mapped only as a road or path line with `bridge=yes` get no pin, because every road over a bridge carries the street's name. |
| Casinos have a purple pin with a die on it. | 2026-12-12 | **Matches** in Wayline's own violet and die icon. Arcades and gaming halls keep their teal dice pin. |
| Golf courses have a green pin with a golfer. | 2026-12-12 | **Partly.** Green pin, but Wayline's icon is a flag on a green, since Lucide has no golfer and a hand-drawn golfer would not read at pin size. |
| Zoos have a green pin with a paw print. | 2026-12-12 | **Matches** (was teal before). |
| Nature preserves such as Inglewood Bird Sanctuary have a green pin with a pine tree. | 2026-12-12 | **Matches** for `leisure=nature_reserve`. National parks keep the group of trees. |
| Event and convention centres and arenas (BMO Centre, Scotiabank Saddledome) share a purple pin with a building flying a flag. | 2026-12-12 | **Matches** for `amenity=events_venue`, `exhibition_centre`, `conference_centre` and `leisure=stadium`, with Wayline's own building-and-flag icon. Gyms and sports centres keep their green pin. |
| Campgrounds such as YMCA Camp Riveredge have a green pin with a tent. | 2026-12-12 | **Matches** for `tourism=camp_site`. Google's "Top rated" line under the name isn't matched: Wayline has no ratings of its own to rank by. |
| Hiking areas have a green pin with a hiker carrying a pack. | 2026-12-12 | **Partly.** Trailheads (`highway=trailhead`) get a green pin with Wayline's own hiker. Google also marks whole hiking areas this way; OpenStreetMap has no single tag for those, so they keep their park or nature pin. |
| Historical landmarks, such as the SS Moyie paddlewheeler, have a purple pin with a castle tower. | 2026-12-12 | **Matches** for `historic=*` places in Wayline's own violet and castle icon. Monuments, castles, forts, ruins, archaeological sites and ships show from MapLibre 14; other historic places, often old houses, from 15; memorials, which include small plaques, from 16 unless well known. A place that is also a museum or attraction keeps that pin. |
| Museums, galleries and theatres use the same purple as attractions. | 2026-12-12 | **Matches** in Wayline's violet (Ash chose this on 2026-12-13). Cinemas, aquariums, theme parks, viewpoints and artwork are still teal: **Not checked** against Google. |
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
| Recents shows each place with its category icon, the same icons the map uses. | 2026-12-12 | **Partly.** In the side bar and the Recents panel, a place with a category shows that category's map glyph in white on a tile of its pin colour; towns, areas and uncategorised places get a plain icon on a white tile (PR #64, [recents.ts](../../src/recents.ts)). A place with a photo still shows the photo instead. |
| A place's photo leads wherever the place is shown with a picture: at the top of its place page, in the card that opens over its pin, and in Recents. Ash reported The Columbia in New Westminster showing a photo under Photos but not in those places. | 2026-12-14 | **Matches** (PR #76). Outside the imported photo index (any city outside the region), the place's own Commons photos, found through its Wikidata item with its main image first, now fill the cover, the pin card, Recents and the cards on a town's page. A place page waits up to 1.2 s for them; a photo that arrives later still becomes the cover and the Recents picture ([commons-live.ts](../../src/commons-live.ts)). Places with no Wikidata item and no indexed photo still have none. |

## OpenStreetMap conventions checked the same day

Not a Google Maps observation, but settled while comparing: US and Canadian phone numbers are written `+1-NXX-NXX-NXXX`, with a hyphen after the +1, which is the form the OpenStreetMap wiki prefers ([Key:phone][osm-phone], checked 2026-12-12). Wayline saves numbers that way (PR #47, [phone.ts](../../src/phone.ts)).

[osm-phone]: https://wiki.openstreetmap.org/wiki/Key:phone
