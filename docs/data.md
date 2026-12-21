# Preparing map and place data

`npm run data:prepare` builds the map and place data for the region in [`config/region.json`](../config/region.json). Flags add or refresh one kind of data at a time. Several of them run Osmium on an OpenStreetMap extract. [Architecture](architecture.md) explains how the map uses this data, and [moving a server](migration.md) lists what a live server needs after each change.

## Map fonts

`npm run data:prepare` downloads the label fonts into `public/maps/fonts`: all 256 glyph ranges of each font stack the map style uses (Noto Sans Regular, and Noto Sans Devanagari for names in that script), so names in any city draw in full. Ranges a font has no letters in are kept as empty files. Run `npm run data:fonts` to fetch just the fonts, or `npm run data:fonts -- --refresh` to download them again. A test checks that every font the style names is on the list in `scripts/prepare-fonts.mjs`. A regional offline pack carries all of these files.

## Place overviews

Run `npm run data:prepare -- --pois --overviews` to rebuild the place catalog and import English blurbs for landmarks and localities with OpenStreetMap Wikidata tags. Use `--overviews` alone to refresh blurbs against the existing catalog. The place panel uses the OpenStreetMap description when available, then checks for a Wikivoyage lead, a Wikipedia lead, or a Wikidata description. The generated `public/maps/place-overviews.json` is served locally and included in the offline map pack. Article excerpts are credited under CC BY-SA 4.0 and Wikidata descriptions under CC0.

## Area outlines

Run `npm run data:prepare -- --areas` to extract area boundaries from OpenStreetMap with Osmium. Rebuilding the place catalog also refreshes these outlines. Wayline uses the local boundaries to name dropped pins and outline neighbourhoods, including while offline.

## Traffic lights and parking

Run `npm run data:prepare -- --details` to extract traffic lights, public restrooms, parking lots and parking aisles from OpenStreetMap with Osmium. The basemap leaves them out, so the map draws them from `public/maps/map-details.geojson` at street zooms. Rebuilding the place catalog also refreshes them. To cover more than the region, see [Adding traffic lights and parking](migration.md#adding-traffic-lights-and-parking).

## Lane lines and crosswalks

The same `--details` run builds street markings: lines between lanes from `lanes` (with `lanes:forward`, `lanes:backward` and `lanes:both_ways`), lane arrows from `turn:lanes`, and crosswalks mapped only as a `highway=crossing` point on a road with lane tags. It keeps only roads with lane tags and crosswalks from the extract, then asks Osmium (`getparents`) for every road that shares a node with them to find the junctions where the lines stop, so a continent's extract stays light. The web map loads `public/maps/street-markings/` (0.05° cells) near street level; the Android app and offline packs use `public/maps/street-markings.geojson`, limited to the region. Crosswalks mapped as footways come from the basemap. See [Adding lane lines and crosswalks](migration.md#adding-lane-lines-and-crosswalks). On a server that runs `wayline data sync`, its `street-markings` and `map-details` stages build the same cells into the data release with no Osmium, and `wayline serve` serves them at the same paths.

## Main roads when zoomed out

The Protomaps basemap keeps only motorways below map zoom 6, so the trunk and primary highways between towns are missing when the map is zoomed out. Run `npm run data:prepare -- --main-roads` (or `--details`, which builds them too) to cut motorways, trunk roads and primary roads from the OpenStreetMap extract with Osmium into `public/maps/main-roads.pmtiles`, a small archive for zooms 3 to 8. The build picks it up and both maps draw it below zoom 9. A regional offline pack includes it. To cover more than the region, see [Main roads when zoomed out](migration.md#main-roads-when-zoomed-out). On a server that runs `wayline data sync`, its `main-roads` stage builds the same archive into the data release instead, and the app built with `WAYLINE_MAIN_ROADS=server` asks `wayline serve` for it.

## Search filters

Category and cuisine searches use the offline place index. Rating filters use imported Mangrove reviews. To make known price tiers searchable, add a `priceLevel` from 1 to 4 under the place’s OSM type and ID in `config/search-overrides.json`. The Price control is available when matching places have price tiers.
