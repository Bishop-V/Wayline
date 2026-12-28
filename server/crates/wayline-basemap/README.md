# wayline-basemap

Also reads its side streets for the `side-streets` build stage (`each_street_tile`): the `minor_road` lines of the `roads` layer at zoom 12, less service roads and parking aisles, gathered one tile of zoom 11 at a time.

Reads the named places out of the basemap archive the web app's map is drawn from, so that whatever the map shows can also be listed and searched where the server's place data doesn't reach. Layer 1: the `places` and `search` modules and the data build use it.

## What it reads

A PMTiles v3 archive of vector tiles such as Protomaps', and in it the `pois` layer at zoom 15 (or the archive's highest, if lower), where every place is. A place needs a name, a kind (`kind`, or `pmap:kind` in older archives) and a feature id that names an OpenStreetMap object, which gives the same `osm:node:123` ids as the place store. `cuisine` is read when present. The map holds no opening hours, addresses or ratings, so those are left out, not guessed.

The archive is the one `wayline data sync` puts at `site/maps/basemap/` in the data release, found beside the module's own data, so a server that builds its basemap needs no new setting. A module's `basemap` setting names another file, or `off`.

## Read when asked, not indexed

Places are read from the tiles as a request needs them, from the middle of the area outwards, up to a number of tiles each caller sets. Measured on a sample Protomaps archive of a city centre (49 tiles, 5,357 named places): 34 ms from disk the first time, 2.5 ms from the kept tiles. At about 0.7 ms a tile, a list of 1,000 tiles is under a second at worst. Indexing during `wayline data sync` would instead read every tile of the archive on each new basemap, which for a continent is millions of tiles (an estimate, not measured) and more disk for a small server.

Up to 200,000 places of read tiles are kept in memory.

An archive whose metadata lists its layers without `pois`, such as a map of roads alone, is refused, so it doesn't widen what the server says it has places for.

`Tiles` gives an archive's tiles as they are, for `wayline-streets`.

## Where things are

- `lib.rs`: reading the places in a box, the kept tiles, and the basemap a module follows across data releases
- `archive.rs`: the PMTiles header, directories and tiles
- `tile.rs`: decoding the `pois` layer, and lines
- `streets.rs`: the side streets
- `fixture.rs`: small archives for tests, behind the `fixture` feature

## Depends on

`flate2` for the archive's gzip, `serde_json` for its metadata, `anyhow` and `tracing`.

## Tests

`cargo test -p wayline-basemap --features fixture`.
