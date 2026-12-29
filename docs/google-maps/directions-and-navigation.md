# Directions and navigation

How Google Maps plans routes on the web and guides people turn by turn on Android. Checked 2026-12-12. [Google's developer docs](developer-docs.md) add more detail from Google's own API documentation.

## Travel modes

| Google Maps | Source | Wayline today |
|---|---|---|
| Web (checked live 2026-12-14): Best travel modes (selected by default), Driving, Transit, Walking, Cycling and Flights; the help also mentions ride services and motorcycles. | [Directions help (computer)][hc-dir], [Observations](observations.md) | **Partly.** Best, driving, transit, walking and cycling in a row of icons ([index.html](../../index.html)), each mode showing its travel time once a trip is planned, as Google's do ([Observations](observations/directions.md)). Best is picked the first time. No flights. |
| Android: Driving, Transit, Walking, Ride, Cycling and Motorcycle (which covers scooters too). Riders of small motorbikes are told to avoid tolls and highways. | [Directions help (Android)][hc-dir-android], [Directions help][hc-dir-na] | **Doesn't match.** No motorcycle or ride-service mode. |

## Stops and route choices

| Google Maps | Source | Wayline today |
|---|---|---|
| Web: "Add destination" adds stops, up to 9 including the last one. Drag a stop to reorder. Several stops work in every mode except transit and flights. | [Directions help (computer)][hc-dir] | **Matches.** "Add destination" up to 9, left out for transit; stops reorder by dragging or with the arrow keys; a button swaps start and end ([main.ts](../../src/main.ts)). Matches Google. |
| Google's Routes API can put a route's intermediate stops in a better order (`optimizeWaypointOrder`), mostly by travel time, keeping the start and end (read 2026-12-29). Whether the Google Maps apps offer this to people has not been checked. | [Optimize the order of stops][dev-opt-way] | **Matches** the API. With three or more destinations, **Find quickest order** reorders the ones before the last for driving, cycling or walking, says what it saves and offers **Undo**. It leaves the order alone when that saves under a minute. Under Best it orders for the chosen trip's mode. Not for transit, not with "Shorter distance" (stops are ordered by time), and only with a Wayline server that routes ([stop-order.ts](../../src/stop-order.ts)). |
| Android: Directions > More > Edit stops, reordered by a drag handle. | [Directions help (Android)][hc-dir-android] | **Not checked.** |
| The best route is drawn in blue and the others in lighter blue/grey, labelled with travel-time callouts. Clicking an alternate route line switches to it (confirmed live 2026-12-14). | [Directions help (computer)][hc-dir], [Observations](observations.md) | **Matches.** Active route draws in the mode's colour and alternatives in muted grey-blue, with clickable travel-time callout badges that never cover each other; departures along the same line share one ([route-badges.ts](../../src/route-badges.ts), `routeChoiceBadges` in [map-renderer.ts](../../src/map-renderer.ts)) and clickable alternate lines ([map-view.ts](../../src/map-view.ts)). |
| Route choices are flat rows split by thin lines. The selected one has a coloured bar on its left edge and Details and Preview links; hovering another row showed no visible change (checked live 2026-12-17). | [Observations](observations/directions.md) | **Matches.** Flat rows with a bar on the chosen one, which has Start and Details under it. A row the mouse is over gets a light tint, so a mouse user sees which route a click picks ([directions.css](../../src/directions.css)). |
| Web driving Route options (confirmed live 2026-12-14): Avoid checkboxes for Highways, Tolls and Ferries, plus Distance units radio buttons (Automatic, miles, km). | [Directions help (computer)][hc-dir], [Observations](observations.md) | **Matches.** Driving Options has Avoid checkboxes for Tolls, Highways and Ferries ([index.html](../../index.html), [valhalla.ts](../../src/valhalla.ts)) and Distance units (Automatic, km, miles) synced with Settings, the Measure tool and the scale bar ([distance-units.ts](../../src/distance-units.ts)), remembered in the browser. Wayline can also avoid unpaved roads when driving, busy roads (by type of road, not live traffic) when cycling and stairs when walking, and a route that still has one says so ([route-avoid.ts](../../src/route-avoid.ts), [how the server knows](../../server/crates/wayline-routing/README.md)). |
| Android adds "Prefer HOV" and a way to save a driving or transit trip. | [Directions help (Android)][hc-dir-android] | **Doesn't match.** |

## Time of travel

| Google Maps | Source | Wayline today |
|---|---|---|
| Web: click "Leave now" and change it to "Depart at" or "Arrive by" with a date and time. It works only for a route with one destination. | [Plan ahead help][hc-time] | **Matches.** "Leave now", "Depart at", "Arrive by" ([index.html](../../index.html)). |
| **Not confirmed** by a Google page or a dated observation: the web offers no reminder of when to leave for an "Arrive by" trip. | — | **Partly** (a Wayline addition). The details of an "Arrive by" trip have "Leave-by reminder", which saves a calendar file made on the device: when to leave, the destination, a link that plans the trip again (the first result, with the current service choices) and an alert 10 minutes before, or at once if that is sooner. It doesn't follow traffic or delays. The Android and iOS apps don't offer it. Added 2026-12-29. |
| Transit routes are ranked by timetables and expected traffic. Transit directions only exist where the agency shares its data with Google. | [Plan ahead help][hc-time] | **Matches.** Transit from the region's MOTIS timetables, with Transitous as an optional fallback ([transit](../transit.md)). |

## Transit options

| Google Maps | Source | Wayline today |
|---|---|---|
| Web Transit Route options (confirmed live 2026-12-14): **Prefer** checkboxes (Bus, Subway, Train, Tram and light rail) and **Routes** radio buttons (Best route, Fewer transfers, Less walking, Wheelchair accessible). | [Accessibility help][hc-a11y], [Observations](observations.md) | **Matches.** Recommended, Fewer transfers, Less walking, Wheelchair accessible; and Bus, Subway, Train, Tram and light rail ([index.html](../../index.html), [motis.ts](../../src/motis.ts)). |

## Sending and printing

| Google Maps | Source | Wayline today |
|---|---|---|
| Share a route on the web: pick it, then Share to copy a link (see [Saved, Recents and sharing](saved-recents-sharing.md#sharing)). | [Share help][hc-share] | **Partly.** "Share directions" above the route choices and "Share" in a route's details copy a link with every stop (up to nine destinations), the travel mode, "Depart at" or "Arrive by", Avoid and route preference. Opening it fills in Directions and plans the route again. A start at "Your location" becomes the reader's own location rather than the sender's ([route-link.ts](../../src/route-link.ts)). The link doesn't pick which of the route choices was selected. |
| Report wrong directions, on a computer only: pick the route, Details, Send Product Feedback, then the flag beside the wrong step and the kind of problem. Checked 2026-12-28. | [Wrong directions help][hc-wrong] | **Partly.** Every turn in a street route's details has a flag straight away. The person says what's wrong in their own words, and it's sent as a public OpenStreetMap note at that turn ([report-turn.ts](../../src/report-turn.ts)). No list of problem kinds, and none for transit trips. |
| "Send to phone" sends a route to a signed-in phone or email; not for several destinations. | [Send directions help][hc-send] | **Doesn't match.** A directions link can be copied and sent by any app instead. |
| Print gives "Print including maps" or "Print text only". | [Send directions help][hc-send] | **Partly.** Print is in the map menu (prints the map, not a route list). |

## Turn-by-turn navigation (Android)

| Google Maps | Source | Wayline today |
|---|---|---|
| Tap Directions, choose a mode, tap Start. Holding Directions starts at once. Grey lines are other routes and can be tapped. "Close" ends navigation. | [Navigation help][hc-nav] | **Partly.** Start button on Valhalla routes; guidance in the browser ([navigation.md](../navigation.md)). |
| Voice covers turns, traffic, lanes and faster routes. Volume is Softer, Normal or Louder. The sound button cycles muted, alerts only, and on. You choose whether guidance plays during calls. | [Navigation help][hc-nav] | **Partly.** Spoken turns, with the lane to use when only some of them work. The sound button cycles all directions, alerts only and muted. No volume levels. |
| Swiping up during navigation shows sharing your trip, searching along the route, the list of steps, traffic, satellite, 3D buildings and route settings. | [Navigation help][hc-nav] | **Partly.** Re-centre after dragging the map and search along the route (mode-aware chips: Fuel and EV charging for driving, plus Food, Coffee, Toilets, or free text) to add a stop ahead ([route-search.ts](../../src/route-search.ts), [navigation.ts](../../src/navigation.ts)); street route Details open turn-by-turn steps immediately ([route-presentation.ts](../../src/route-presentation.ts)). On Android and iOS, tapping the maneuver banner opens the upcoming turn step list (with map preview) and panning the map shows a Recenter button. No swipe-up sheet with trip sharing, traffic, satellite, 3D buildings or route settings. |
| A Report button sends crashes, slowdowns, speed cameras, police, construction, lane closures, objects on the road, flooding, low visibility and unploughed roads. Other drivers confirm with "Is this still here?" | [Navigation help][hc-nav] | **Partly.** "Report this turn" saves a wrong direction, to send as an OpenStreetMap note after the trip ([contributions.md](../contributions.md#while-travelling)). No incident reports. |
| A speedometer can be turned on; where speed limits are known it changes colour above the limit. | [Speedometer help][hc-speed] | **Partly.** While driving with guidance, the speed limit from OpenStreetMap shows with your speed beside it, which turns red above the limit. It has no setting. |
| **Not confirmed:** whether Google Maps warns of a lower speed limit, a railway crossing, a speed bump or a school zone before it. Its help pages don't mention them. [Waze does][waze-alerts], with a voice alert and a pop-up, and a switch for each kind. It leaves out a lower limit for a driver already below it (seen 2026-12-28). | [Speedometer help][hc-speed] | **Not checked** against Google Maps. The web app shows and says all four in time to slow down, with a switch for each in Settings ([navigation.md](../navigation.md#alerts-while-driving)). The phone apps don't have them yet. |
| Eco-friendly routing suggests the most fuel-efficient route when it takes about as long as the fastest; otherwise it marks it with a leaf. Engine type: petrol, diesel, hybrid or electric. Only in some countries. | [Eco routing help][hc-eco] | **Doesn't match.** |
| Live View, now "Lens in Maps": point the camera at buildings while walking to see arrows on the street. Needs good Street View coverage. | [Lens in Maps help][hc-lens] | **Doesn't match.** |

## Station exits in transit directions

Google Maps shows station entrances and exits for transit trips in some cities, and in-station guidance at some large stations ([Google blog][blog-stations], [Android Authority][aa-stations], seen 2026-12-26). **Not confirmed:** whether its directions name exits by number.

**Partly.** Wayline's web app names the exit to leave by, by number or name, when the last walk goes through one that OpenStreetMap has ([transit.md](../transit.md#station-exits)). It doesn't show entrances on the map for this, guide inside stations, or name the entrance to board by.

[blog-stations]: https://blog.google/intl/en-au/products/explore-get-answers/new-accessible-maps-tools/
[aa-stations]: https://www.androidauthority.com/google-maps-transit-updates-3385800

## Immersive Navigation (2026)

Rolled out in the US from 12 March 2026, then to more devices and cars ([9to5Google][9to5-immersive], [Google blog][blog-ask-maps]):

- 3D buildings, overpasses and terrain around the route.
- Lanes, crosswalks, traffic lights and stop signs drawn on the map.
- The camera zooms and buildings turn see-through before tricky turns.
- Directions that name landmarks, spoken in a more natural way.
- Explains trade-offs between routes, such as a toll for a faster drive.
- A preview of the destination with Street View, parking and which side of the street the entrance is on.

**Not confirmed:** how far it has spread outside the US by December 2026.

Wayline already draws traffic lights and parking lots at street zoom ([map-details.ts](../../src/map-details.ts)), which is a start on the same kind of detail.

**Landmark directions: Partly.** Google's own example is "turn right after the Thai Siam Restaurant", and it also names gas stations, other places people can spot, traffic lights and stop signs, rolling out in the US first ([Google blog][blog-landmarks], 2025-11-05, seen 2026-12-26). Wayline's web app says "at the lights" or "at" a place on the corner, only when one is unambiguous ([navigation.md](../navigation.md#landmarks-at-turns)). It doesn't name stop signs or places before the turn, and the phone apps don't have landmarks yet.

[blog-landmarks]: https://blog.google/products-and-platforms/products/maps/gemini-navigation-features-landmark-lens/

## Sources

All checked 2026-12-12; desktop web checked live 2026-12-14.

- Google Help Center: [Directions help (computer)][hc-dir], [Directions help (Android)][hc-dir-android], [Directions help][hc-dir-na], [Plan ahead help][hc-time], [Accessibility help][hc-a11y], [Send directions help][hc-send], [Navigation help][hc-nav], [Speedometer help][hc-speed], [Eco routing help][hc-eco], [Lens in Maps help][hc-lens]
- Google blog: [Ask Maps and Immersive Navigation][blog-ask-maps]
- News: [9to5Google, Mar 2026][9to5-immersive]

[dev-opt-way]: https://developers.google.com/maps/documentation/routes/opt-way
[hc-dir]: https://support.google.com/maps/answer/144339?hl=en&co=GENIE.Platform%3DDesktop
[hc-dir-android]: https://support.google.com/maps/answer/144339?hl=en&co=GENIE.Platform%3DAndroid
[hc-dir-na]: https://support.google.com/maps/answer/144339?hl=en-NA
[hc-time]: https://support.google.com/maps/answer/3093448
[hc-a11y]: https://support.google.com/maps/answer/6396990
[hc-wrong]: https://support.google.com/maps/answer/6194894?hl=en&co=GENIE.Platform%3DDesktop
[hc-send]: https://support.google.com/maps/answer/7101463?hl=en
[hc-share]: https://support.google.com/maps/answer/72644
[hc-nav]: https://support.google.com/maps/answer/3273406?hl=en
[hc-speed]: https://support.google.com/maps/answer/9356324?hl=en
[waze-alerts]: https://support.google.com/waze/answer/14964557?hl=en
[hc-eco]: https://support.google.com/maps/answer/11470237?hl=en
[hc-lens]: https://support.google.com/maps/answer/9332056?hl=en
[blog-ask-maps]: https://blog.google/products-and-platforms/products/maps/ask-maps-immersive-navigation/
[9to5-immersive]: https://9to5google.com/2026/03/12/google-maps-immersive-navigation/
