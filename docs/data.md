# Preparing map and place data

`wayline data sync` builds the map data from the server's data settings, rebuilding only outputs that have changed. A server needs nothing else. The `npm run data:prepare` command remains for a web app built without `WAYLINE_DATA=server`, which reads its place files itself, and for the regional files used by the Android app. [Architecture](architecture.md) explains how the map uses this data, and [moving a server](migration.md) lists what a live server needs after each change.

## Map fonts

`wayline data sync` fetches all 256 glyph ranges of every font stack the map style uses, including Noto Sans Devanagari for names in that script. It also builds the style's icon sheets. Ranges a font has no letters in are kept as empty files. A regional offline pack carries these files.

## Place overviews

`wayline data sync` runs the `place-overviews` stage to write `site/maps/place-overviews.json` with English blurbs for landmarks and localities that carry OpenStreetMap Wikidata tags. The place panel uses the OpenStreetMap description when available, then checks for a Wikivoyage lead, a Wikipedia lead, or a Wikidata description. Countries, regions, cities, neighbourhoods, islands and Indigenous lands are the exception: their text comes from Wikipedia only, and they have none without an article. `npm run data:prepare -- --overviews` remains for refreshing the regional `public/maps/place-overviews.json` used by offline packs. Article excerpts are credited under CC BY-SA 4.0 and Wikidata descriptions under CC0.

## Area outlines

`wayline data sync` builds city, town, village and neighbourhood outlines from the OpenStreetMap extract. Wayline uses the local boundaries to name dropped pins and outline neighbourhoods, including while offline.

## Traffic lights and parking

`wayline data sync` builds map-detail grid cells for traffic lights, public restrooms, parking lots, parking aisles and station exits from the OpenStreetMap extract. The basemap leaves them out, so the map draws them at street zooms; station exits are only named in [transit trips](transit.md#station-exits). `npm run data:prepare -- --details` still builds the regional `map-details.geojson` file used by Android and offline packs. To cover more than the region, see [Adding traffic lights and parking](migrations-old.md#adding-traffic-lights-and-parking).

The `road-alerts` stage builds cells of the same size with what a driver should know ahead: railway crossings (`railway=level_crossing`), speed bumps (`traffic_calming`) and school zones (`hazard=school_zone`). They aren't drawn on the map. How many there are depends on what people have mapped, and the sync's log says so.

The `micro-details` stage builds smaller `0.05°` cells with manhole covers (`man_made=manhole` / `manhole=*`), planters (`man_made=planter`, `barrier=planter`), fountains (`amenity=fountain`), public bike parking (`amenity=bicycle_parking`, leaving out `access=private` or `no`) and speed bumps (`traffic_calming=*`). Each feature carries tag-derived properties (utility kind and shape, planter material and foliage, fountain style and lighting, bike parking style, cover and capacity bucket, and speed bump style and road bearing) so the web map draws matching simple graphics close in, below every label. Bumps mapped as points are drawn from the street markings instead (below), all but dips.

## Indoor floors and toilets

The `indoor` stage writes `maps/indoor.geojson`. Its `features` are the rooms, areas and corridors that name a floor in `level` or `repeat_on`, with `use` set to `toilets` or `stairs` where the room is one. Its `facilities` list holds a point for each thing that names a floor: `facility` is `stairs` (`highway=steps`, or an indoor `room=stairs` or `stairs=yes`), `escalator` (steps with `conveying`), `elevator` (`highway=elevator`), `information` (`tourism=information` other than signs and boards, or `amenity=reception_desk`), `phone` (`amenity=telephone`), `toilets` (`amenity=toilets` or `room=toilets`) or `changing` (baby changing: `changing_table=yes`, `amenity=changing_table` or `room=baby_changing`). A floor tag is what counts as being inside; the stage doesn't check for a building around it.

Toilets, here and in the map-detail cells, carry `male`, `female`, `unisex`, `wheelchair` and `changing_table`, each only when `true`. Toilets with `access=private` or `no` are left out.

## Lane lines and crosswalks

`wayline serve` also hands out street tiles, the shapes of streets and sidewalks worked out from the basemap and these markings when someone looks at them ([how](../server/crates/wayline-streets/README.md)). They need no stage of their own.

The `street-markings` stage in `wayline data sync` builds view cells for lane lines from `lanes` (with `lanes:forward`, `lanes:backward` and `lanes:both_ways`), lane arrows from `turn:lanes` (kept out of a `highway=cycleway` that runs inside the road), crosswalks, sidewalks that are noted only on their road, and the junctions on one-way roads, where the map draws no arrow. The web map loads these cells near street level; the Android app and offline packs use `public/maps/street-markings.geojson`, still generated by `npm run data:prepare -- --details` and limited to the region. The regional file holds only the crosswalks mapped as points; the others there come from the basemap.

The cells carry thirteen more kinds of `marking`:

- **`crossing`:** a crosswalk from curb to curb, from a `highway=crossing` point or a `footway=crossing` or `cycleway=crossing` way, once where both are mapped. The curbs are those of the road as the map draws it, so its width follows its `highway` kind, not its `width` tag. `style` is `zebra`, `lines`, `ladder`, `dashes`, `dots`, `surface`, `marked` (painted, pattern not said) or `unknown`. It comes from `crossing:markings` first, then `crossing_ref=zebra` or `crossing=zebra`, then `crossing=marked`, `uncontrolled` or `unmarked`; the way's and the point's tags are both read, and the more exact one wins.
- **`crossing_unmarked`:** the same, where nothing is painted (`style` is `none`). The map marks it close in with two faint broken lines, and the street tiles hold it in `crossing` with that style.
- **`sidewalk`:** beside a road tagged `sidewalk=both`, `left` or `right`, or `sidewalk:left`, `sidewalk:right` or `sidewalk:both=yes`, with its `side` in the way's direction. `yes` without a side, `no`, `none` and `separate` draw nothing. `surface` is there when `sidewalk:<side>:surface`, `sidewalk:both:surface` or `sidewalk:surface` says something other than concrete.
- **`path`:** a sidewalk or footpath mapped as its own way, only where its `surface` tag gives it a look of its own. `path` is `sidewalk` or `footpath` (`highway=footway` or `pedestrian`), and `surface` is one of the looks below. Crossings, bridges, tunnels, covered ways and areas are left out, and so are concrete sidewalks, as that is how a sidewalk draws anyway.
- **`bike_lane`:** an on-street lane (`cycleway=lane` or `track`, on either side) with its `side`, stopping short of junctions and crosswalks. `colour` (`green`, `red` or `blue`) is there when a `cycleway…surface:colour` tag says so, and `buffered` is `true` when a `buffer` or `separation` tag of that side says something other than `no`.
- **`bike_path`:** a bike path mapped as its own way (`highway=cycleway`, or `path` or `footway` with `bicycle=designated`) that says something about how it looks: `segregated` is `true` for `segregated=yes`, and `colour` is as above from `surface:colour`. A `highway=cycleway` also keeps `shared` (`true` for `foot=designated` or `yes`), `surface` (one of the looks above) and `lines` (`true` for `lane_markings=yes`). The street tiles draw a bike path as a lane in the road's style only where it runs beside a street and is neither split, shared nor made of something other than asphalt, and, on the ground, has no name of its own (a name that holds no street's, such as a greenway's). Any other is a pale path coloured by its surface, with a dashed line down the middle only where `lines` says one is painted, and a solid one where it is `segregated`.
- **`kerb`:** a point where OpenStreetMap explicitly tags `barrier=kerb` or `highway=crossing` with `kerb=lowered` or `kerb=flush` (not underground or indoor). `kerb` is `lowered` or `flush`, and `tactile` is `true` when `tactile_paving=yes`.
- **`bump`:** a point where OpenStreetMap tags `traffic_calming` on a node, with `style` `bump`, `hump`, `table`, `cushion` or `rumble_strip`. The street tiles draw it as a band from curb to curb, square to the road or lane within 3 m, or not at all.
- **`plaza`:** the outline of a paved area for walking (`highway=pedestrian` or `footway` with `area=yes`, or `area:highway=pedestrian`) whose `surface` has one of the looks below. Only closed ways count so far: one mapped as a multipolygon keeps the basemap's plain look. The street tiles pave it up to the sidewalks and footpaths beside it.
- **`bay`:** the outline of parking beside a street that is mapped as its own area (`amenity=parking` with `parking=street_side` or `lane`). The street tiles draw it as part of the road, with the sidewalk round the outside, and the map details don't draw it as a lot. Parking on another level or on a bridge, or mapped as a multipolygon, stays a lot.
- **`spot`:** the outline of one parking spot, a closed way with `amenity=parking_space`. Spots indoors, underground, in garages, on roofs or on another `level` or `layer` are left out.
- **`spot_lines`:** the lines painted along each side of a car on that spot, and those between it and a spot before or behind it. A line that two spots share is there once.
- **`spot_accessible`:** the middle of a spot for people with a disabled parking permit (`parking_space=disabled`, `capacity:disabled`, or `disabled` or `access:disabled` with `designated`, `only` or `official`), with the degrees its sign turns in `turn`.

The looks group OpenStreetMap's `surface` values: `concrete` (also plates and lanes), `asphalt` (and `chipseal`), `stone` (`paving_stones`, `sett`, `cobblestone`, `unhewn_cobblestone`, `stone`, `tiles`), `brick`, `wood`, `gravel` (`gravel`, `fine_gravel`, `compacted`, `pebblestone`, `unpaved`), `earth` (`ground`, `dirt`, `earth`, `mud`, `woodchips`), `sand` and `grass`. Any other value, `paved` among them, says too little and draws the usual way.

See [Adding lane lines and crosswalks](migrations-old.md#adding-lane-lines-and-crosswalks).

## Main roads when zoomed out

The Protomaps basemap keeps only motorways below map zoom 6, so the trunk and primary highways between towns are missing when the map is zoomed out. `wayline data sync` builds the `main-roads.pmtiles` archive from the OpenStreetMap extract for zooms 3 to 8. Primary roads with no route number are kept apart there, as `primary_street`, so the map can draw them paler than the routes. The basemap numbers no road below zoom 7, so the archive's zoom 6 tiles also hold the route numbers of motorways and trunk roads, which the map shows as shields. The map draws the archive below zoom 9, and regional offline packs include it. To cover more than the region, see [Main roads when zoomed out](migrations-old.md#main-roads-when-zoomed-out).

The basemap also has no side streets before map zoom 12, so a city view shows only its main roads on empty land. With `[data.basemap]` set, `wayline data sync` gathers the zoom 12 streets into `side-streets.pmtiles` (the `side-streets` stage), and the web app draws them as thin pale lines at zoom 11. It reads the basemap on disk and downloads nothing. It takes under a hundredth of the basemap's size in disk; `data.side_streets = false` leaves it out, and the map is then as before.

## Search filters

Category and cuisine searches use the offline place index. Rating filters use imported Mangrove reviews. The Price control is available when matching places have price tiers, which no part of the data build sets today.
