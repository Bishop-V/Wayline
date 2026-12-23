# wayline-packs

The `packs` module: the areas people can keep on their device, so the map and search work there without a connection. It lists the packs that `wayline data sync` cut for the areas under `[data.packs]`, and hands out their files. It works nothing out itself: everything it answers with is in the data release. Layer 2: it depends only on `wayline-model` and `wayline-kit`, never on another module.

## Endpoints

- `GET /packs`: every pack with its name, size, version, edges and what it offers
- `GET /packs/{id}/manifest`: one pack's outline, files with their SHA-256 and sizes, source dates and who to credit
- `GET /packs/files/{file}`: one file, whole or in ranges, so a stopped download can go on from where it was
- `GET /coverage`: the same areas as a GeoJSON `FeatureCollection`, for drawing them on a map

A file is named after its contents. When a pack changes, the parts that came out the same keep their names, so an app that has them downloads only the rest. After a new data release the files of the one before it are still handed out, so a download under way can finish.

## What a pack holds

| Part | File | Contents |
| --- | --- | --- |
| `map` | `<sha256>.pmtiles` | The basemap's tiles for the area, as a [PMTiles](https://docs.protomaps.com/pmtiles/) archive |
| `map-assets` | `<sha256>.tar.gz` | The fonts and icons the map is drawn with (`fonts/<stack>/<range>.pbf`, `sprites/<name>`). Every pack of a server names the same file, so it is downloaded once |
| `places` | `<sha256>.sqlite.gz` | A gzipped SQLite database of the area's places, administrative areas and addresses |

The database has the same tables as the server's place store ([`wayline-places`](../wayline-places/README.md), `STORE_SCHEMA`), with only the area's rows, and two more for searching:

- `search_text`, an FTS5 index over names, other names, other words (what a place is, such as `cafe`, and its street; an address's postcode and city) and the names of the areas each thing is in. It splits words as the server's search does and ignores accents.
- `search_items`, with a row of the same number for each: its `kind` (`place`, `area` or `address`), its `item` (the `rowid` in `places`, `areas` or `addresses`) and its `importance`, the same number the server ranks with.

An area that reaches past the pack, such as the country it is in, is there by name with an empty outline.

`format` says how the files are laid out. An app that doesn't know the number leaves the packs alone. It goes up whenever an app that reads the last layout couldn't read the new one. A new kind of part doesn't raise it: apps leave out the kinds they don't know.

## Where things are

- `lib.rs`: the `Packs` module, and how it moves to a new data release
- `catalog.rs`: the list of packs as the build writes it, the folder's layout and `PACK_FORMAT`
- `config.rs`: its section of `wayline.toml`
- `routes.rs`: handlers and their OpenAPI descriptions
- The files are made by the `packs` stage of [`wayline-build`](../wayline-build/README.md#packs)

## Depends on

`wayline-kit` and `wayline-model`.

## Settings

`[modules.packs]` in `wayline.toml`, switched off unless `enabled = true`:

- `folder`: the folder of packs in the data release, such as `/var/lib/wayline/data/current/packs`. Needed. A folder without packs is fine: the lists are empty.

The areas themselves are named under `[data.packs]`. See [`server/config/wayline.example.toml`](../../config/wayline.example.toml).

## Tests

`cargo test -p wayline-packs`, and `cargo test -p wayline-build --test packs` for what the files hold.

## Common changes

- [Add an endpoint](../../../docs/backend/extending.md#add-an-endpoint)
- [Extending the server](../../../docs/backend/extending.md) for the rest
