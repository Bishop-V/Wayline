# wayline-build

Builds Wayline's data from an OpenStreetMap extract, as a set of stages. Layer 3: a library under the `wayline` program, which runs it as `wayline data sync`, and the older `wayline-build` program. Neither runs inside a serving server. The plan for the whole build is in [data](../../../docs/backend/data.md).

Two stages run only when their settings ask for them: `basemap` when they name a source, and `packs` when they name areas:

| Stage | Reads | Writes |
| --- | --- | --- |
| `places` | The extract | `places.jsonl`: every named place, one JSON object a line |
| `admin-areas` | The extract | `areas.jsonl`: every administrative area with its outline, largest first |
| `addresses` | The extract | `addresses.jsonl`: every house number with its street or place, and the ones missing between them, one JSON object a line |
| `streets` | The extract, `areas.jsonl` | `streets.jsonl`: every named street and path, once for each town it's in, one JSON object a line |
| `search-index` | `places.jsonl`, `areas.jsonl`, `addresses.jsonl`, `streets.jsonl` | `search/`: the search index, with every place, area, address and street and the names of the areas each is in |
| `place-store` | `places.jsonl`, `areas.jsonl`, `addresses.jsonl` | `places.sqlite`: the read-only place store, with the areas each place and address is in |
| `main-roads` | The extract | `site/maps/main-roads.pmtiles`: motorways, trunk and primary roads for the zoomed-out map |
| `side-streets` | The basemap this sync cut | `site/maps/side-streets.pmtiles`: the basemap's side streets at zoom 11, one before it has them. Only with `[data.basemap]`; `data.side_streets = false` leaves it out |
| `street-markings` | The extract | `site/maps/street-markings/`: lane lines, lane arrows, crosswalks, road-only sidewalks, path surfaces, explicit lowered/flush kerbs, one-way junctions, railway tracks and embankments and the entrances to parking garages in 0.05° grid cells, with `cells.json` |
| `map-details` | The extract | `site/maps/map-details/`: traffic lights, parking lots and aisles, public restrooms and numbered or named station entrances in 0.25° grid cells, with `cells.json` |
| `micro-details` | The extract | `site/maps/micro-details/`: manhole covers, planters, fountains, public bike parking and speed bumps in 0.05° grid cells, with `cells.json` |
| `road-alerts` | The extract | `site/maps/road-alerts/`: railway crossings, speed bumps and school zones on roads, for alerts while driving, in 0.25° grid cells, with `cells.json` |
| `indoor` | The extract | `site/maps/indoor.geojson`: rooms, areas and corridors with the floors they are on, and a `facilities` list of stairs, lifts, toilets and the like, for the indoor floors |
| `rail-lines` | The extract | `site/maps/rail-lines.geojson`: the light rail, subway and tram routes, each with its `ref`, `name` and `colour`, for the transit lines layer (and a copy as `ctrain.geojson`, the name web apps from 0.3.0 and before ask for) |
| `area-outlines` | The extract | `site/maps/areas.geojson`: the outlines of cities, towns, villages (`place` or `admin_level` 6 and 8) and neighbourhoods (`place` or `admin_level` 10 and 11), each with its name, kind, label point and Wikidata item, and the parks, reserves, gardens, campuses and Indigenous lands of the same name that overlap it (`relatedLandmarks`), for the selected-area outline and the nearby neighbourhoods list |
| `place-reviews` | `places.jsonl` and Mangrove | `site/maps/place-reviews.json`: the Mangrove reviews inside the box around the places, matched by OpenStreetMap id or by name within 50 m, for the ratings in the web app's lists. When Mangrove can't be reached it keeps the earlier file, or writes an empty one. Only `wayline data sync` runs it |
| `place-overviews` | `places.jsonl`, `areas.jsonl` and Wikimedia | `site/maps/place-overviews.json`: short English blurbs for places and administrative areas with Wikidata tags. Countries, regions, cities, neighbourhoods, islands, Indigenous lands and administrative areas take their text from Wikipedia only; other places without an OpenStreetMap description try Wikivoyage, then Wikipedia, then Wikidata. When Wikimedia can't be reached it keeps the earlier file, or writes an empty one. Only `wayline data sync` runs it |
| `map-assets` | Nothing (downloads) | `site/maps/fonts/` and `site/maps/sprites/`: every glyph range of the map's label fonts and the light and dark icon sheets, from Protomaps' basemap assets. `wayline data sync` runs it; `wayline-build` does not |
| `basemap` | `[data.basemap]` settings | `site/maps/basemap/<archive>`: the basemap, cut from a larger PMTiles archive with `pmtiles` |
| `packs` | The basemap, `places.sqlite`, `areas.jsonl` and `[data.packs]` settings | `packs/`: the areas people can keep on their device, each a map and a place database, with `catalog.json` listing them |

## Data sync

Operators run the build with `wayline data sync`, which reads the `[data]` section of `wayline.toml`:

```toml
[data]
folder = "/var/lib/wayline/data"
extract_url = "https://download.example.org/region-latest.osm.pbf"   # or extract = "/path/to/region.osm.pbf"
keep_releases = 2
```

A sync gets the extract, runs the stages that are out of date in `work/`, and publishes what the server reads as a release:

```text
/var/lib/wayline/data/
  current -> releases/2027-01-08T031500.123Z-3f2a9c01
  releases/2027-01-08T031500.123Z-3f2a9c01/
    release.json        id, time, program version, stage fingerprint, every file with size and SHA-256
    search/
    places.sqlite
  work/                 every stage's output and stages.json, kept between runs
  inputs/               extract.osm.pbf and what its server said about it (extract.json)
```

- **The extract** is downloaded only when `extract_url` is set, and again only when its server says it changed (`If-None-Match` and `If-Modified-Since`). It's the only download. A new copy is written as `extract.osm.pbf.part` and renamed when complete. A download that receives nothing for two minutes fails, and the next sync tries again; there is no limit on the download as a whole.
- **Left-out stages.** When `data.stages` leaves out a stage that a listed one reads from, and no earlier sync left its file in the work folder, `wayline data sync` stops before anything runs and names both. `wayline doctor` says the same.
- **Outside programs.** A stage that runs one, such as `osmium`, names it in `tools()`. Sync stops before any stage runs when one isn't on `PATH`, naming it, and never downloads it.
- **Releases.** Each stage names the outputs the server reads in `release_files()`. They go into a new folder as hard links (copies across file systems), so a release costs almost no extra space. That is safe because stages replace an output by renaming a new one into place and never change a written file. The folder is written as `<id>.part`, the manifest goes in last, and then it's renamed.
- **The swap.** `current` is a relative link, replaced by renaming a new link over it, so a reader always finds a whole release. Point the server at `current/search` and `current/places.sqlite`; the server opens them when it starts and reloads them on SIGHUP.
- **Unchanged data.** When every stage's version and input hashes match the current release's fingerprint, no release is made and `current` stays. `--force` reruns every stage and makes a new release anyway.
- **Old releases.** All but the newest `keep_releases` (the current one always kept) are removed after a swap, with any `.part` folder a stopped sync left. To go back, point `current` at the older release and restart the server.
- **Copying to another machine.** A release holds everything the server reads and nothing outside it, and `current` is relative, so a sync can run on a bigger machine and the result be copied: copy the new release folder first, then `current`, for example `rsync -a data/releases/ host:/var/lib/wayline/data/releases/ && rsync -a data/current host:/var/lib/wayline/data/`. To verify and pack a release for publishing (writing `release.json` last), run `wayline data export --output <dir>` (add `--flat` for hosts without nested paths, which records each file's flat `asset` name in `release.json`).
- **Downloading a release.** Set `data.release_url` to an `https://` address holding `release.json` and its files so `wayline data sync` downloads instead of building locally. It checks free disk space, reuses unchanged files by verified SHA-256, resumes interrupted downloads in `downloads/` with HTTP `Range`, verifies every file's size and SHA-256, swaps `current` atomically, and records `last-sync.json`. Any failure leaves `current` untouched.
- **One at a time.** A sync holds `.sync.lock` in the data folder; a second one stops with a message. A lock left by a sync that stopped is taken over on Linux.

`wayline data sync` runs in the foreground and exits; a systemd timer or cron runs it on a schedule. After it publishes a release, send SIGHUP to the running server (for example, `sudo systemctl kill --signal=HUP wayline`) to load it without interrupting service. On a host that also serves the site, run sync at low priority, for example `nice -n 19 ionice -c 3 wayline data sync`.

## Areas

With `data.areas` set, sync makes its extract first (`areas.rs`), in `inputs/areas/`:

1. It asks each province's download for its size, and stops if the disk can't hold what is still to download, with room for the cut and the join when either has to be made. A sync that finds everything current asks for neither.
2. It downloads each province's extract from download.geofabrik.de, again only when it changed, and the `.poly` outline of each province built whole.
3. It cuts each city out of its province: `osmium tags-filter` finds the boundaries, the program picks the municipal one of the city's name, and `osmium extract --strategy smart` cuts inside it.
4. It joins the parts with `osmium merge`, then `osmium time-filter`, so an object two downloads share is kept once, as its newest version.
5. It writes `coverage.json`, the simplified outline, which the `coverage` stage puts into the release and the server states.

A part or a join is made again only when a file it came from changed. Files of areas no longer named are removed; releases keep their own files.

## Running the stages alone

`wayline-build` runs the stages in a work folder without making a release, as before `data sync`:

```sh
cargo run --release -p wayline-build -- --extract north-america-latest.osm.pbf --work .data/build
```

- `--extract` is any `.osm.pbf` file. No other tool is needed.
- `--work` is where every stage writes. Outputs stay there between runs.
- `--stage places` runs only the named stages. Repeat it to name more than one.
- `--force` reruns stages that are up to date.

A stage reruns only when its inputs (by SHA-256, read again only when a file's size or change time differs) or its version changed, or one of its outputs is missing. So running the build again after a failure picks up where it stopped, and a stage writes each file or folder under a `.part` name until it's finished. `stages.json` in the work folder records the last successful run of each stage.

## Size

The `places` stage keeps every named place in memory, with all its tags, and the OSM reader keeps the node positions of every named way and relation, and of every addressed building for the `addresses` stage. The `search-index` and `place-store` stages keep every administrative outline in memory. That suits a country or a continent on a host with as much memory as the server has; the planet would need tens of gigabytes. Writing places in batches and sorting on disk is the change that lifts this limit, and it's planned before the builder takes over from the Node scripts.

On a host that also serves the site, run it at low priority, for example `nice -n 19 ionice -c 3 wayline-build ...`.

## Main roads

The `main-roads` stage writes motorways and trunk roads from zoom 3 and primary roads from 7, up to zoom 8, in a `roads` layer with the basemap's `kind` and `kind_detail`, as a PMTiles archive. Ways of one class that share an end are joined before they're simplified, and its output was checked tile by tile against the previous Node implementation. By default it reads the sync's extract, so it needs no Osmium. Set `[data.main_roads] source` to a separate local file or `https://` address (either a wider-area `.osm.pbf` extract to build from, or a pre-built `.pmtiles` archive to validate and link or copy) when zoomed-out roads should cover more than `data.extract`. Files under `site/` in a release are served by `wayline serve` beside the web app at the same path, so this one is `/maps/main-roads.pmtiles`; build the web app with `WAYLINE_MAIN_ROADS=server` so it asks for it. `tiles.rs` holds the vector tile and PMTiles writers the map stages share.

## Street markings

The `street-markings` stage replaces the grid cells of `scripts/prepare-street-markings.mjs`. Its lane lines and arrows are the script's, checked line for line against it on thousands of generated roads in eight countries. Its crosswalks and sidewalks are its own ([what the cells hold](../../../docs/data.md)): the script draws only crosswalk points, across roads with lanes. It reads the extract three times (roads with lane or sidewalk tags, crossing footways and crossing points; then every road end that meets them; then the positions of the nodes those need) and keeps only those in memory. Which side people drive on comes from `data/left-driving.json`, the outlines that `@rapideditor/country-coder` (ISC, notice in `licenses/`) marks as driving on the left. The regional `street-markings.geojson` that the Android app and offline packs read still comes from the script, until packs are built here.

The `map-details` stage replaces the grid cells of `scripts/prepare-map-details.mjs` with the same rules and the same output, checked byte for byte against the script for the same features: signals that don't control an ordinary junction are left out and nearby signal nodes become one point per junction (also checked on thousands of generated points), lots underground, on a roof or in a garage are left out, staff-only restrooms are left out, a restroom mapped as an area becomes a point in its middle, and a station entrance (`railway=subway_entrance` or `train_station_entrance`) is kept only with a `ref` or a `name`. Areas come from closed ways and from multipolygon relations, whose rings it joins from the member ways itself, so it needs no Osmium. It reads the extract three times and keeps only the matching ways and their nodes in memory. The regional `map-details.geojson` that the Android app and offline packs read still comes from the script.

The `micro-details` stage writes manhole covers (`man_made=manhole` or `manhole=*`), planters (`man_made=planter`, `barrier=planter`), fountains (`amenity=fountain`), public bike parking (`amenity=bicycle_parking`, skipping `access=private` and `no`) and speed bumps (`traffic_calming=*`, skipping horizontal-only calming and `no`) in `0.05°` grid cells with six-decimal coordinates. Each feature keeps compact tag-derived properties (utility kind and shape, planter material and foliage, fountain style and lighting, bike parking style, cover and capacity bucket, and speed bump style and road bearing) and is placed in every cell any of its vertices touches. Areas come from closed ways and multipolygon relations, reusing `map-details`'s ring assembler.

The `road-alerts` stage reads `railway=level_crossing`, the `traffic_calming` values a car goes over (`bump`, `hump`, `table`, `cushion`, `mini_bumps`) and `hazard=school_zone`. A tagged node becomes a point and a tagged stretch of road a line. Coordinates keep six decimals, so that a point lies exactly on the route that passes it and on no other road: that is how the web app tells them apart. A crossing point on a railway that is gone (`railway=abandoned`, `disused` and the like) is left out, unless another railway in use goes through it. The log says how many of each there are, which shows how well an area is mapped.

## Basemap

With `[data.basemap] source` set, the `basemap` stage keeps the union of the `boundaries` outlines (downloaded as GeoJSON), or the `bbox`, up to `max_zoom`. When `source` is a local file whose PMTiles v3 header bounds and `max_zoom` already cover or fit the requested area and zoom (or when none are set), it hard-links or atomically copies the archive directly without running `pmtiles extract`, and local sources do not require `pmtiles` on `PATH` upfront. An archive used this way is refused when it is shorter than its header says, as a half-copied one is. Otherwise it runs `pmtiles extract` and `pmtiles verify` from `PATH`, removing any `.part` file if extraction or verification fails. For remote sources its input is `basemap.json` in the work folder, written only when settings change; for local sources it also tracks the local file itself. It owns `site/maps/basemap/` and empties it before each cut; a release keeps its own link to the archive it was made with.

## Packs

With areas under `[data.packs]`, the `packs` stage cuts a map and a place database for each one. An area is one or more administrative areas from the extract, by OpenStreetMap id, or a box:

```toml
[data.packs.berlin]
name = "Berlin"
areas = ["osm:relation:62422"]
```

- **Map.** `pmtiles extract` cuts the area's outline out of the `basemap` stage's archive, up to `max_zoom`.
- **Fonts and icons.** What the `map-assets` stage downloaded, as one archive that all the packs share.
- **Places.** The rows of `places.sqlite` whose point is inside the outline, in the same tables, with a text index added. [What a pack holds](../wayline-packs/README.md#what-a-pack-holds) describes the file.
- **Names from contents.** Each file is named after its SHA-256, and the same data always makes the same file, so an area that didn't change keeps its files and its version.

The stage makes the whole folder under another name and moves it into place, so a run that stops keeps the packs from before.

## Places

The `places` stage keeps the same objects and fields as the web app's place catalog (`scripts/prepare-places.mjs`), so the two agree:

- **Which objects.** Nodes, closed ways and multipolygon or boundary relations with a `name` or `name:en` tag. Open ways have no area, so they're left out. A relation whose outline isn't all in the extract is left out and counted in the log.
- **Kind.** The first of `tourism`, `amenity`, `shop`, `leisure`, a bus stop or trailhead, `railway`, `public_transport`, an aerodrome, `historic`, a bridge, a building, then a town or other locality that has a Wikidata item.
- **Point.** The node, or the point inside the largest polygon farthest from its edges (the polylabel algorithm), to six decimals.
- **Names, address and dates.** The English name where there is one, every other name as aliases, a one-line address, the newest in-person check date and the day of the last edit.
- **Area** for parks, reserves, gardens, campuses and Indigenous lands, and a `campus` mark on buildings and car parks inside a campus of a hectare or more.
- **Tags.** Every tag is kept, so place pages can show details such as opening hours without asking OpenStreetMap.

Two differences from the Node script: it reads the whole extract rather than one configured region, and a locality counts as a place when it has a Wikidata item, without needing the basemap's list of places.

## Administrative areas

The `admin-areas` stage keeps closed ways and boundary or multipolygon relations tagged `boundary=administrative` with a numeric `admin_level` and a name. Each area has its names, level, Wikidata item, a label point, its bounds and its whole outline. What a level means differs between countries (a level 4 is a state in one country and a region in another), so the level is kept as OpenStreetMap has it and never turned into a word like "state" in code.

## Addresses

The `addresses` stage keeps every node, closed way or relation with `addr:housenumber` and either `addr:street` or, where houses are numbered by a hamlet or block instead of a street, `addr:place`. Most of these have no name, which is why this stage reads the extract on its own. Each address has its number, street or place, unit, postcode, the city it gives, and a point: the node, or the label point of the building. Addresses on nodes are written as they are read. Addresses on buildings wait in memory, with the positions of their corners, until all the ways have been read, since an extract lists positions before the ways that use them; memory grows with the number of addressed buildings. Addresses on ways that aren't closed, such as a numbered stretch of fence, are skipped.

### Missing house numbers

OpenStreetMap often has only some of a street's houses, so the stage also works out numbers that are missing between them. Their ids start with `estimated:`, and the API marks them `estimated`, so nothing passes a guess off as a mapped address. There are two sources:

- **`addr:interpolation` lines.** A mapper drew a line between two numbered houses and said what lies between: even numbers, odd ones, all of them, or a step. The numbers are spaced evenly along the line. A line whose ends don't fit its step, or that would add more than 200 numbers or run over 2 km, is left out, and so are `alphabetic` lines and those tagged `addr:inclusion=potential`.
- **Short gaps.** Between 10 and 16 on a street where the houses beside the gap go up by 2, there is a 12 and a 14, if there is room for them. The gap may miss at most 4 houses, and must be 0.6 to 1.6 times as long as the houses beside it suggest. That matters because many streets, above all in North America, number their houses by 4 or 10: there nothing is filled in, since a number in between doesn't exist.

A number that is already on the same street within 400 m, in any form (`14`, `14a`, `12-14`), is never added. Houses numbered by a block or hamlet have no street to follow, so they aren't used.

For this the stage keeps a record of 24 bytes for each numbered house, and each street's name once. It reads the extract once more for the lines, and a third time for their corners when there are any.

## The search index

The `search-index` stage writes the index that [wayline-search](../wayline-search/README.md) defines and reads. Each place, area and address carries the names of the areas it's in, found with the same outline test as the place store. An area and a place with the same Wikidata item, such as a city's boundary and its town node, are one thing to someone searching, so only the area is kept; the log counts the places left out. Importance, which raises a result above others that match as well:

- **Areas:** from 0.4 to 0.9 by level, the largest highest, and 0.1 more with a Wikidata item.
- **Places:** 0.1 for most, 0.05 for stops and car parks, which are often named after what they serve, up to 0.9 for a country node, 0.6 for a city and less for towns and villages; up to 0.2 more for size, about 0.1 for a square kilometre; and 0.1 more with a Wikidata item.
- **Addresses:** none.

The folder is written as `search.part` and swapped into place when finished.

## The place store

One `places` table with the fields above, `aliases` and `tags` as JSON, and indexes by kind, position and Wikidata item. Each place's `areas` lists the ids of the administrative areas it is in, smallest first, so a place page can say "in Mitte, Berlin, Germany" without a lookup. Each place also gets its `time_zone`, found from its position with the time zone outlines bundled in `tzf-rs`, so the server can say whether it is open now without that data.

An `addresses` table holds every address with the areas it is in, indexed by position and by street, for reverse lookup and address search.

An `areas` table holds every area with its outline as JSON and its `parents`, the larger areas around its label point. `areas_by_bounds`, an R-tree of their bounds, makes reverse lookup two steps: the R-tree finds the few areas whose bounds hold a point, then their outlines decide. While building, `lookup.rs` tests millions of places against outlines with hundreds of thousands of points by laying a grid over each outline and settling the cells no border passes through once. SQLite's `user_version` holds the schema version, `PLACE_STORE_SCHEMA_VERSION`, so a reader can refuse a store it doesn't understand. The file is written once and only read after that.

## Where things are

- `main.rs`: the command
- `stage.rs`: the `Stage` trait, the runner that skips stages that are up to date, and the fingerprint of a finished build
- `sync.rs`: `wayline data sync`: the data folder, releases, cleaning leftover `*.part` files in `work/` and `inputs/` at startup, the `current` swap and removing old releases
- `fetch.rs`: downloads the extract when it changed
- `tiles.rs`: vector tiles and PMTiles archives for the map stages
- `stages/`: one file per stage, and `stages::all()`, the order they run in. `area_set.rs` reads the areas back for the stages that need to know which areas a point is in
- `osm.rs`: reads named objects and assembles their outlines
- `place.rs`: the place record and its rules
- `area.rs`: the administrative area record
- `address.rs`: the address record
- `lookup.rs`: fast point-in-area tests for large outlines
- `geometry.rs`: areas, point-in-polygon and polylabel

## Depends on

osmpbf, sqlx (SQLite), sha2, serde_json, clap, tokio, chrono for release names, flate2 for gzip, reqwest with rustls for the extract download, `tzf-rs` for time zones (its bundled outlines come from timezone-boundary-builder, under the ODbL), and `wayline-search` for the search index. The text rules shared with the apps will come from `wayline-core`.

## Tests

`cargo test -p wayline-build`. `tests/build.rs` writes a small extract with places on four continents, in several scripts, runs the stages and checks what they wrote. `tests/sync.rs` checks releases, the `current` swap, skipping unchanged data, removing old releases, missing tools, the lock, and downloading the extract again only when it changed, from a small server in the test. `tests/support` writes PBF files, so the tests need no downloads.

## Common changes

- **A new data source:** a new stage in `stages/`, added to `stages::all()` after the stages it reads. If the server reads its output, return it from `release_files()`; if it runs an outside program, name it in `tools()`.
- **A change to a stage's output:** bump its `version()`, so the next build reruns it and the stages after it.
- **A new place field:** add it to `Place` and to the place store's table, and bump both stages' versions and `PLACE_STORE_SCHEMA_VERSION`.
