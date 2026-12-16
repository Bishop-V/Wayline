# wayline-search

The `search` module: Wayline's place search. Layer 2. It holds the search index, which `wayline-build` writes and the server will read, and the Photon fallback for places outside the index, which for now answers the web app's old `/api/geocode` path. The v1 endpoints (`/search`, `/search/suggest`, `/reverse`) come next, as the [port plan](../../../docs/backend/port-plan.md) sets out for phase 4.

## Settings

Off unless `wayline.toml` has a `[modules.search]` section. Every key has a default; the example settings file lists them.

| Key | Default | Meaning |
| --- | --- | --- |
| `photon_url` | Photon's public server | A Photon-compatible geocoder's `/api/` address. Empty turns the fallback off, and `/api/geocode` is then not served |
| `photon_spacing_ms` | 1000 for the public server, 0 for any other | The least time between two calls to the geocoder |
| `photon_max_waiting` | 4 | Searches that may wait for their turn; more are answered 429 |
| `cache_entries` | 500 | Geocoder answers kept |
| `cache_hours` | 6 | How long an answer is kept |
| `http.timeout_ms` | 6500 | And the other [outbound limits](../wayline-kit/README.md) |

## The Photon fallback

`GET /api/geocode` is a port of the web app's `scripts/geocoder.mjs`, rule for rule, so the Node middleware can stop with no change in the browser. It's a compatibility route: it answers in the old shape, not as a problem, and isn't in the OpenAPI description.

- **The search.** `q` with its spaces tidied, at most 200 characters, `lang=en`, and `limit` from 1 to 10 (8 when not given). A missing or empty `q` is a bare 400.
- **The position.** `lat` and `lon` are passed on only together, rounded to a tenth of a degree (about 11 km), with `zoom` rounded and held to 0 to 18.
- **Nothing of the visitor's** is passed on: no address, cookies or headers. The geocoder sees Wayline's own `User-Agent`.
- **Taking turns.** Calls are spaced by `photon_spacing_ms`. A search that would wait behind `photon_max_waiting` others is a bare 429, as is a 429 from the geocoder. Anything else that goes wrong, including an answer that isn't JSON, is a bare 503.
- **The cache.** Answers are kept by their tidied query for `cache_hours`, the least recently used going first when full. The same search asked twice at once goes to the geocoder once. A failure is never kept.
- Answers go back as the geocoder sent them, with `Cache-Control: public, max-age=3600`.

## The index

A [tantivy](https://github.com/quickwit-oss/tantivy) index in one folder, opened memory-mapped and read-only. It holds one entry for each place, administrative area and address, with:

- **Names.** The shown name and every other name (other languages, old and short names). Words are split on anything that isn't a letter or digit, lower-cased and folded to plain letters, so "Café" is found by "cafe" and "Straße" by "strasse". `normalise` gives the words for any text, the same way for the index and for queries.
- **Kind**, such as `cafe` or `fast_food`, found by its words ("fast food"). Areas have the kind `administrative`.
- **Areas.** The names of the administrative areas it's in, smallest first, stored for showing under the name and searchable, so "cafe berlin" finds cafés in Berlin.
- **Other words**: a place's street, an address's postcode and city.
- **Position and importance**, kept as fast fields for ranking.

`wayline-index.json` beside tantivy's files records `INDEX_SCHEMA_VERSION`. `SearchIndex::open` refuses an index with another version, since its queries would quietly find less. Bump the version whenever the fields or the way words are split change, and the build writes the index again.

## Searching

Every word of a query must match a name, a kind or an area, with names counting the most. With `prefix` set, as while someone is typing, the last word also matches the start of a longer word. Words of five letters or more also match with one letter wrong, added, missing or swapped.

The score is tantivy's text score multiplied by `1 + importance`, and, when the query gives a position, by a closeness factor that runs from 1.5 at that position through 1.0 at 10 km to 0.5 far away. Importance comes from the build: areas by their level, towns and cities above other places, big parks and campuses by their size, and anything with a Wikidata item a little higher.

Words are split on letters and digits only, so a name written without spaces, as Chinese and Japanese names are, is one word: it's found by the whole name or its start, not by a word inside it. Splitting those scripts into words is a later step, in `wayline-core`, so the apps' offline search splits them the same way.

## Where things are

- `lib.rs`: the module, its settings and the `/api/geocode` handler
- `index.rs`: the fields, the word splitter, `IndexWriter`, `SearchIndex` and the ranking
- `photon.rs`: the geocoder's query, cache and turn-taking

## Depends on

tantivy (no zstd, so no C code), axum, tokio, serde and anyhow, and `wayline-kit` for the shared outbound client.

## Tests

`cargo test -p wayline-search` builds small indexes in the system's temporary folder: names with accents and in other scripts, areas, kinds, addresses, typing, typos, ranking by distance and importance, and refusing an index with another schema version. `tests/photon.rs` runs `/api/geocode` against a fake geocoder on this machine: the tidied query, nothing of the visitor's passed on, the cache, failures, spacing and the waiting limit. No test reaches the network.
