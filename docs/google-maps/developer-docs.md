# What Google's developer docs show

Google's [Maps Platform documentation][dev-home] is written for developers who build on Google's APIs. It isn't a description of the Google Maps app, but it shows how Google itself sorts places, styles its basemap, plans routes and builds place cards, which is the closest we can get to Google's internals. Checked 2026-12-12. Each row says where Wayline stands, as explained in [How to use these notes](README.md#how-to-use-these-notes).

These pages are reference only. Don't copy Google's icons, images, colours or text into Wayline.

## Kinds of places

| Google Maps | Source | Wayline today |
|---|---|---|
| Google sorts places into 19 groups with 478 types in all (Table A), such as Food and Drink (166 types, mostly cuisines), Entertainment and Recreation (57), Services (47), Shopping (43), Transportation (24), Sports (21), Health and Wellness (20), Lodging (18). A further 36 broad types (Table B), such as `establishment`, `food` and `neighborhood`, only come back in answers. Updated 2026-11-19. | [Place types][dev-place-types] | **Won't match:** Wayline's data is OpenStreetMap, so its kinds of place come from OpenStreetMap tags, not Google's list. The groups are still a useful checklist when adding pin families ([poi-symbols.ts](../../src/poi-symbols.ts)). |
| A place has many types but at most one primary type, with a translated label for it (`primaryTypeDisplayName`). A separate field, `googleMapsTypeLabel`, is the label the place has on Google Maps itself, such as "Restaurant" or "Cafe", and can differ from the API's own label. That is most likely the second line under a business name (our reading; Google doesn't call it a subtitle). | [Places reference][dev-places-ref] | **Matches.** One kind line under the name (PR #58), with names from the OpenStreetMap iD tagging schema ([place-subtitles.json](../../src/place-subtitles.json)). |
| Hours come two ways: the usual week, and the next seven days from today with special days such as holidays marked. Each day has a ready-made translated line, and the day order follows the language. Each place carries its own time zone (an IANA name) and current UTC offset. | [Places reference][dev-places-ref] | **Partly.** Hours use the place's own time zone and list the week from today (PR #41). **Not checked:** special days. |
| A place can be operational, closed for now, closed for good, or opening soon. | [Places reference][dev-places-ref] | **Not checked.** |
| Accessibility is four yes-or-no answers: parking, entrance, toilets and seating. | [Places reference][dev-places-ref] | **Partly.** One wheelchair answer from OpenStreetMap's `wheelchair` tag. |
| Price is one of five levels from free to very expensive, or a price range. Ratings run from 1 to 5. | [Places reference][dev-places-ref] | **Matches.** Price $ to $$$$ where places have it, and Mangrove ratings out of 5. |
| A place can have a short written overview and an AI summary marked "Summarized with Gemini". | [Places reference][dev-places-ref] | **Doesn't match.** No overviews or AI summaries. |

## The basemap

| Google Maps | Source | Wayline today |
|---|---|---|
| Google's styling lists every kind of thing on its map. Places of interest: emergency (fire, hospital, pharmacy, police), entertainment, food and drink, landmark, lodging, recreation (including beach, golf course, park, peak, trailhead, zoo), retail, services (including ATM, bank, EV charging, petrol, parking, post office, rest stop, toilets), airports, and others (bridge, cemetery, government, library, military, worship, school, town square). Infrastructure includes buildings, business corridors, railways, transit stations by kind, and roads down to parking aisles, crosswalks, sidewalks and road signs. | [Cloud styling feature list][dev-taxonomy] | **Partly.** Wayline has pins for most of these groups, including bridges (PR #59) and parks, golf, zoos and trailheads (PR #60). Compare a group here before adding new pins. |
| Each thing has a shape (fill and edge) and a label (text, halo and, for places, a pin with a glyph). Label colours change with zoom, and Google advises setting both the text and its halo, since text blurs when they are too close. | [JSON styling reference][dev-style-ref], [Design notes][dev-design] | **Matches.** Labels have a soft halo (PR #58), and names pass WCAG AA contrast (PR #50). |
| Zoom runs from 0 to 22. Styles can change at any zoom step, and colours blend between steps on vector maps. | [Zoom-level styling][dev-zoom] | **Partly.** Wayline stops at MapLibre 19, which is Google 20. |
| With detailed roads on, roads become true road surfaces from zoom 17. | [Zoom-level styling][dev-zoom] | **Won't match:** Wayline's tiles only have road centre lines ([architecture.md](../architecture.md)). |
| 3D buildings show from zoom 17 on vector maps; flat footprints are the other choice. | [Building styling][dev-buildings] | **Partly.** Flat buildings, full from MapLibre 16, which is Google 17 (PR #50). No 3D buildings. |
| Maximum tilt is 30° up to zoom 10, rising to 45° at 14, 60° at 15 and 67.5° from 15.5. | [Tilt and rotation][dev-tilt] | **Not checked.** Compare Wayline's pitch limits when adding 3D. |
| Landmarks get larger illustrated icons when zoomed in enough. A "POI density" setting shows more or fewer places. Both are experimental. | [Landmarks][dev-landmarks], [POI density][dev-poi-density] | **Doesn't match.** |
| A layer turned on shows "whenever the zoom level permits": Google keeps its own zoom limits for each kind of label and pin and doesn't publish them. Default colours are only shown inside Google's style editor. | [Visibility][dev-viz], [Zoom-level styling][dev-zoom] | Wayline's zoom levels come from [Observations](observations.md) and live in [map-detail.ts](../../src/map-detail.ts). |
| Places on the base map can be clicked and open Google's own card. | [Map reference][dev-map-ref], [POI click example][dev-poi-click] | **Matches.** Clicking a pin opens its place. |
| Developer markers can be set to always show, hide when they overlap, or always show and hide what they cover, including map labels. | [Marker collisions][dev-collision] | **Matches.** Pin names never overlap tile labels (PR #25). |

## Search

| Google Maps | Source | Wayline today |
|---|---|---|
| Autocomplete gives 5 predictions, places and searches mixed. Without a set area it guesses the area from the device's network address, and Google suggests about a 5 km radius. | [Autocomplete service][dev-autocomplete], [Autocomplete widget][dev-autocomplete-js] | **Matches.** Up to five places while typing, and an anchored Nearby search covers 5 km ([architecture.md](../architecture.md)). |
| Text search returns 20 results a page and 60 at most. A place named in the query beats the area bias. "Open now" leaves out places with no hours. Minimum rating goes in half stars. | [Text Search][dev-text-search] | **Partly.** Rating filters at 3, 4 and 4.5 stars. Wayline's list keeps loading as you scroll with no cap. **Not checked:** how Open now treats places with no hours. |
| Nearby search ranks by popularity unless asked to rank by distance, up to 20 results within 50 km. | [Nearby Search][dev-nearby] | **Not checked.** |

## Place cards

| Google Maps | Source | Wayline today |
|---|---|---|
| Google's ready-made full place card can show name, address, rating, type, price, an accessible entrance icon, hours, popular times, website, phone, AI summary, highlights, review summary, reviews, features and photos, always in Google's own order (not listed). | [Place Details element][dev-ui-details] | **Partly.** No popular times or AI summaries; see [Place pages](place-pages.md). |
| The compact card shows one photo, name, rating, type, price, accessibility icon and whether it's open now. | [Place Details element][dev-ui-details] | **Not checked.** Compare the map place preview ([map-place-preview.ts](../../src/map-place-preview.ts)). |

## Routes

| Google Maps | Source | Wayline today |
|---|---|---|
| Modes are driving, cycling, walking, motorised two-wheelers, trucks and transit. Cycling, walking and two-wheelers are in beta, and apps must warn that paths or sidewalks may be missing. | [Travel modes][dev-modes] | **Partly.** Walking, cycling, transit and driving. **Doesn't match:** two-wheelers, trucks, and the missing-paths warning. |
| Driving routes can ignore traffic (the default), use live traffic, or use it fully at the cost of speed. | [Routing preference][dev-routing-pref] | **Won't match:** there is no free worldwide traffic source. |
| Tolls, highways and ferries can be avoided for driving, and indoor paths for walking. Toll prices are shown in some cities. | [Route modifiers][dev-modifiers], [Tolls][dev-tolls] | **Doesn't match.** |
| Up to 3 other routes come back, but not when the route has stops. | [Alternative routes][dev-alternatives] | **Partly.** Up to 2 other routes, also only for routes without stops ([valhalla.ts](../../src/valhalla.ts)). |
| The API takes up to 25 stops between start and end; Maps links take 9 (3 in a phone browser). Arrive-by times are for transit only. | [Compute routes][dev-compute-routes], [Maps URLs][dev-urls] | **Matches** the app's 9 destinations. **Not checked:** which modes offer Arrive by. |
| Transit can prefer buses, subways, trains, light rail or rail, and less walking or fewer transfers. It takes no stops and no avoid options, and plans from 7 days back to 100 days ahead. A fare shows only when every part can be priced. | [Transit routes][dev-transit] | **Matches** the preferences. **Not checked:** the date range and fares. |
| Fuel-efficient routes are offered when they take about as long, in 48 countries. | [Eco routes][dev-eco] | **Doesn't match.** |
| Each step has one of 22 manoeuvre types, which picks its icon, and ready-made distance and time text. | [Compute routes][dev-compute-routes] | **Not checked.** Compare the navigation steps ([navigation-core.ts](../../src/navigation-core.ts)). |

## Links

| Google Maps | Source | Wayline today |
|---|---|---|
| Maps links open the map at zoom 15 unless told otherwise, can start navigation straight away, and can open a "shortlist" of up to 20 places to save and share. On phones they open the Maps app when it's installed. See [Saved, Recents and sharing](saved-recents-sharing.md) for the link shapes. | [Maps URLs][dev-urls] | **Doesn't match.** Wayline uses its own hash links. |

## Sources

All checked 2026-12-12, on developers.google.com. Dates are each page's own "last updated" where it shows one.

- [Maps Platform documentation][dev-home]
- [Place types][dev-place-types] (2026-11-19)
- [Places API reference][dev-places-ref]
- [Cloud styling feature list][dev-taxonomy]
- [JSON styling reference][dev-style-ref]
- [Design notes for styles][dev-design]
- [Zoom-level styling][dev-zoom]
- [Building styling][dev-buildings]
- [Tilt and rotation][dev-tilt]
- [Landmarks][dev-landmarks]
- [POI density][dev-poi-density]
- [Visibility][dev-viz]
- [Map reference][dev-map-ref]
- [POI click example][dev-poi-click] (2026-11-18)
- [Marker collisions][dev-collision] (2026-11-24)
- [Autocomplete service][dev-autocomplete] (2026-11-19)
- [Autocomplete widget][dev-autocomplete-js] (2026-11-24)
- [Text Search][dev-text-search] (2026-12-10)
- [Nearby Search][dev-nearby] (2026-12-10)
- [Place Details element][dev-ui-details] (2026-11-24)
- [Travel modes][dev-modes] (2026-09-04)
- [Routing preference][dev-routing-pref] (2026-09-04)
- [Route modifiers][dev-modifiers] (2026-11-18)
- [Tolls][dev-tolls] (2026-11-19)
- [Alternative routes][dev-alternatives] (2026-11-19)
- [Compute routes][dev-compute-routes]
- [Transit routes][dev-transit] (2026-11-19)
- [Eco routes][dev-eco] (2026-11-19)
- [Maps URLs][dev-urls] (2026-12-02)

[dev-home]: https://developers.google.com/maps/documentation
[dev-place-types]: https://developers.google.com/maps/documentation/places/web-service/place-types
[dev-places-ref]: https://developers.google.com/maps/documentation/places/web-service/reference/rest/v1/places
[dev-taxonomy]: https://developers.google.com/maps/documentation/javascript/cloud-customization/taxonomy
[dev-style-ref]: https://developers.google.com/maps/documentation/javascript/style-reference
[dev-design]: https://developers.google.com/maps/documentation/javascript/cloud-customization/design-resources
[dev-zoom]: https://developers.google.com/maps/documentation/javascript/cloud-customization/zoom-levels
[dev-buildings]: https://developers.google.com/maps/documentation/javascript/cloud-customization/building-style
[dev-tilt]: https://developers.google.com/maps/documentation/javascript/webgl/tilt-rotation
[dev-landmarks]: https://developers.google.com/maps/documentation/javascript/cloud-customization/landmarks
[dev-poi-density]: https://developers.google.com/maps/documentation/javascript/cloud-customization/poi-behavior-customization
[dev-viz]: https://developers.google.com/maps/documentation/javascript/cloud-customization/viz
[dev-map-ref]: https://developers.google.com/maps/documentation/javascript/reference/map
[dev-poi-click]: https://developers.google.com/maps/documentation/javascript/examples/event-poi
[dev-collision]: https://developers.google.com/maps/documentation/javascript/advanced-markers/collision-behavior
[dev-autocomplete]: https://developers.google.com/maps/documentation/places/web-service/place-autocomplete
[dev-autocomplete-js]: https://developers.google.com/maps/documentation/javascript/place-autocomplete-new
[dev-text-search]: https://developers.google.com/maps/documentation/places/web-service/text-search
[dev-nearby]: https://developers.google.com/maps/documentation/places/web-service/nearby-search
[dev-ui-details]: https://developers.google.com/maps/documentation/javascript/places-ui-kit/place-details
[dev-modes]: https://developers.google.com/maps/documentation/routes/reference/rest/v2/RouteTravelMode
[dev-routing-pref]: https://developers.google.com/maps/documentation/routes/reference/rest/v2/RoutingPreference
[dev-modifiers]: https://developers.google.com/maps/documentation/routes/reference/rest/v2/RouteModifiers
[dev-tolls]: https://developers.google.com/maps/documentation/routes/calculate_toll_fees
[dev-alternatives]: https://developers.google.com/maps/documentation/routes/alternative-routes
[dev-compute-routes]: https://developers.google.com/maps/documentation/routes/reference/rest/v2/TopLevel/computeRoutes
[dev-transit]: https://developers.google.com/maps/documentation/routes/transit-route
[dev-eco]: https://developers.google.com/maps/documentation/routes/eco-routes
[dev-urls]: https://developers.google.com/maps/documentation/urls/get-started
