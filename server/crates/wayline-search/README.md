# wayline-search

The `search` module: Wayline's place search. Layer 2. It holds the search index, which `wayline-build` writes, the v1 endpoints that read it, and the Photon fallback for places outside the index. The [port plan](../../../docs/backend/port-plan.md) sets out the rest of phase 4: categories, place details, and moving the apps over.

## Endpoints

Under `/api/wayline/v1/`. Each answer carries `source` and an `attribution` list, and none of them needs an account.

| Endpoint | What it does |
| --- | --- |
| `GET /search?q=&lat=&lon=&limit=` | Places, areas and addresses matching every word of `q`, best first, 10 by default and at most 20. With `lat` and `lon` (both or neither), nearer results rank higher. When the index finds nothing, or there is no index, the Photon fallback is asked and its results say `"found_in": "worldwide"` |
| `GET /search?category=&q=` | Places of a category's kinds, nearest and most important first; `q` narrows them by name. A `q` that is an everyday word for a kind of place ("coffee", "gas stations near me") searches the same way, so a place named just "Park" or "The Pub" isn't found by that word, as in the web app. These read the index alone, since the fallback only finds names |
| `GET /search/categories` | The category chips in the order the apps show them: `id`, `title`, `icon` (a Lucide icon name) and `kinds` |
| `GET /search/suggest?q=&lat=&lon=&limit=` | The same while typing: the last word may be cut short once it has two letters. 5 by default, at most 10. Reads the index alone, since a shared geocoder allowing one call a second can't keep up with key presses |
| `GET /reverse?lat=&lon=` | The nearest address within 60 m and the nearest place within 40 m, with the areas they're in. An address worked out from its neighbours (`estimated`) is given only when it is less than half as far as a mapped one. Reads the index alone, so a visitor's exact position never leaves the server. `covered` is false when there is no index |

Results have an `id` (`osm:node:1`), a `type` (`place`, `area` or `address`), a `name`, a `kind` for places (an OpenStreetMap value such as `cafe`), `lat` and `lon`, and `areas` (smallest first). Answers from the index may be cached for 5 minutes, answers from the fallback for an hour, or a minute when it found nothing. Only a name search the index can't answer leaves the server, as its words and a position rounded to a tenth of a degree (for [what and where](#what-and-where), the words of each half and the area's box). Bad parameters are `invalid-request` problems; a fallback that is busy or down, when the index had nothing, is `upstream-unavailable` with `Retry-After`.

## What and where

A search that nothing is called can name an area as well as what to look for. When the index has nothing for the words:

- **"X in Y" or "X near Y".** Y is looked up in the index, then with the geocoder. When it is an area, X is searched for inside it; when it isn't, the whole text is searched as typed.
- **Otherwise** the whole text is searched first. If no result is called all of it (an address also counts the areas it's in), and words at the start or end are the name of an area, in the geocoder's answer or in the index, the rest is searched for inside that area. Longer names are tried first.

Inside an area, a kind of place ("coffee") comes from the index, and a name is asked of the geocoder with the area's extent as `bbox` (a box of about 5 km each way when it has none). Only results called what was looked for are kept. The answer then has `area`, with its `name`, `what` was looked for, its centre and box; no results means nothing there is called that. A search asks the geocoder at most twice. `/search/suggest` doesn't split.

A limit: an area outside the index that the geocoder's answer for the whole text doesn't include is only found when "in" or "near" names it.

## Settings

Off unless `wayline.toml` has a `[modules.search]` section. Every key has a default; the example settings file lists them.

| Key | Default | Meaning |
| --- | --- | --- |
| `index` | empty | The search index folder (`work/search` in the build's work folder). Opened when the server starts, which fails if it can't be read or has another schema version. A new build takes effect after SIGHUP. Empty means no index |
| `photon_url` | Photon's public server | A Photon-compatible geocoder's `/api/` address. Empty turns the fallback off |
| `photon_spacing_ms` | 1000 for the public server, 0 for any other | The least time between two calls to the geocoder |
| `photon_max_waiting` | 4 | Searches that may wait for their turn; more are answered 429 |
| `cache_entries` | 500 | Geocoder answers kept |
| `cache_hours` | 6 | How long an answer is kept |
| `http.timeout_ms` | 6500 | And the other [outbound limits](../wayline-kit/README.md) |

## The Photon fallback

When the index has nothing, or only a word of what was typed, `/search` asks a Photon-compatible geocoder. `/search/suggest` never does.

- **The search.** `q` with its spaces tidied, at most 200 characters, `lang=en`, and `limit` from 1 to 10.
- **The position.** `lat` and `lon` are passed on only together, rounded to a tenth of a degree (about 11 km).
- **Nothing of the visitor's** is passed on: no address, cookies or headers. The geocoder sees Wayline's own `User-Agent`.
- **Taking turns.** Calls are spaced by `photon_spacing_ms`. A search that would wait behind `photon_max_waiting` others gives up on the geocoder, as does a 429 from it, or anything else that goes wrong, including an answer that isn't JSON. A search with nothing else to answer with is then an `upstream-unavailable` problem.
- **The cache.** Answers are kept by their tidied query for `cache_hours`, the least recently used going first when full. The same search asked twice at once goes to the geocoder once. A failure is never kept.

## The index

A [tantivy](https://github.com/quickwit-oss/tantivy) index in one folder, opened memory-mapped and read-only. It holds one entry for each place, administrative area and address, with:

- **Names.** The shown name and every other name (other languages, old and short names). Words are split on anything that isn't a letter or digit, lower-cased and folded to plain letters, so "Café" is found by "cafe" and "Straße" by "strasse". `normalise` gives the words for any text, the same way for the index and for queries.
- **Kind**, such as `cafe` or `fast_food`, found by its words ("fast food"). Areas have the kind `administrative`.
- **Areas.** The names of the administrative areas it's in, smallest first, stored for showing under the name and searchable, so "cafe berlin" finds cafés in Berlin.
- **Other words**: a place's street, an address's postcode and city.
- **Couriers**: the couriers and posts a place handles parcels or letters for, from its `post_office:*` tags, so a shop that takes in parcels is found by "fedex". They count as other words do, so a place called that comes first, and a result lists them in `couriers` since its name may not say, each with `drop_off` (from `post_office:parcel_from`) and `pickup` (from `parcel_to` or `parcel_pickup`). An index built before this finds nothing by them until the next `wayline data sync`.
- **Reviews**: positive or unrated Mangrove review text (rating 60/100 or higher, or unrated), ordered highest-rated then newest and capped at 20 reviews of 500 characters per place. They are searched with a lower weight (`0.4`) than name, kind and area so places named or categorised for the query still come first. When a query word matches a place's reviews rather than its own name, kind, area or couriers, the result carries `review_snippet` (`text` trimmed to word boundaries around the match, and `mentions` counting matching reviews) and the response credits Mangrove in `attribution`. Older indexes without these fields still open cleanly until the next `wayline data sync`.
- **Position and importance**, kept as fast fields for ranking.

`wayline-index.json` beside tantivy's files records `INDEX_SCHEMA_VERSION`. `SearchIndex::open` refuses an index with another version, since its queries would quietly find less. Bump the version whenever the fields or the way words are split change, and the build writes the index again.

## Searching

Every word of a query must match a name, a kind or an area, with names counting the most. With `prefix` set, as while someone is typing, the last word also matches the start of a longer word. A common short form also matches the word written out, so "40 main st" finds "40 Main Street" and "n birch ave" finds "North Birch Avenue"; [`abbreviations.rs`](src/abbreviations.rs) lists them. A postcode matches with or without its space, so "t2p1j9" finds "T2P 1J9". Numbered streets match however the number is written: "17th ave" finds "17 Avenue", and "fifth street" finds "5th Street". Words of five letters or more also match with one letter wrong, added, missing or swapped, except words that are all digits, since a postcode or house number one digit off is somewhere else.

A query's `kinds` keeps only entries of those kinds. With kinds and no words, every entry of those kinds matches equally, and importance and distance alone rank them.

`SearchIndex::nearest` finds the entries of given kinds within a distance of a point, nearest first, for `/reverse`.

**A street's whole name.** When what was typed is all of a street's name, short or written out ("17 ave sw", "17th Avenue Southwest"), that street comes before everything that only has those words in a longer name, such as the shops and addresses named after it, and before the stops and car parks called the same. An area or another place called exactly that still competes by its score. Several streets of the name come nearest first, three at most. They are looked for on their own, among streets only, since a street can otherwise score too low to be compared at all. A house number or a word more makes it no longer the street's whole name. A street is one point in each town, near its middle, so which of two streets is nearest is judged by those points. None of this needs the index built again.

The score is tantivy's text score multiplied by `1 + importance`, and, when the query gives a position, by a closeness factor that runs from 1.5 at that position through 1.0 at 10 km to 0.5 far away. When what was typed is the whole of a place's name, or of another name it has, give or take one wrong letter in a word, the text score is evened out between such places, so importance and distance decide: otherwise the many names of a well-known place would count against it. A name spelt exactly as typed is never evened out with one that is a letter off. Importance comes from the build: areas by their level, towns and cities above other places, big parks and campuses by their size, and anything with a Wikidata item a little higher.

Words are split on letters and digits only, so a name written without spaces, as Chinese and Japanese names are, is one word: it's found by the whole name or its start, not by a word inside it. Splitting those scripts into words is a later step, in `wayline-core`, so the apps' offline search splits them the same way.

## The basemap

Given a position, a search by name or kind also finds the places of [the basemap](../wayline-basemap/README.md) within about 15 km that the index lacks, so a name or kind the map shows is found outside the index's area. The index's results within about 50 km come first, then the map's, nearest first, then the index's farther ones. When the index has nothing, the geocoder is still asked: results called exactly what was typed come first, then the map's, then its others, and if it can't be reached the map's still answer. When the index does have places but none is called exactly what was typed, the geocoder is asked too, unless the text has a number (likely an address) or it has other searches waiting, for at most 3 seconds. Only its towns, regions and countries called exactly that, and its stations named that with or without “station”, are added, first, three at most. A name ending in “station”, with no station among the places here, is instead asked for without the word, among stations only, as many are mapped under the bare name. A name matches when it holds every word (in suggestions the last may be cut short), without the index's allowance for typos. The setting `basemap` names an archive or is `off`; empty takes the one beside `index`. The map doesn't widen the coverage the server states for `search`: it holds no addresses or streets, and the web app takes outside-geocoder results only where `search` isn't stated to cover.

## Where things are

- `lib.rs`: the module, its settings, its OpenAPI description
- `api.rs`: the `/search`, `/search/suggest`, `/search/categories` and `/reverse` handlers
- `area.rs`: telling what is looked for from where
- `categories.rs`: the category chips and the everyday words for kinds of place. The web app keeps the same lists in `src/places.ts` and `src/place-search.ts` until its search moves to the server; change both together until then
- `index.rs`: the fields, `IndexWriter`, `SearchIndex`, the ranking and `nearest`
- `words.rs`: how text becomes words, postcodes typed with or without their space, and misspellings
- `near.rs`: distances, and how much being close counts
- `map.rs`: what the basemap adds, and how the three sources are ordered
- `photon.rs`: the geocoder's query, cache and turn-taking, and reading its answers as results

## Depends on

tantivy (no zstd, so no C code), axum, tokio, serde, utoipa, tracing and anyhow, `wayline-model` for the API types and `wayline-kit` for the shared outbound client.

## Tests

`cargo test -p wayline-build --test search_quality` asks for real places in Osaka, Lisbon, Nairobi and Bogotá, with and without accents, in Japanese and English, misspelt and half typed, and checks what comes first. It also puts made-up long streets in several cities among many shops and addresses named after them, and checks that the street's name finds the street. Add a search that went wrong to `wayline-build/tests/fixtures/cities.json`. `cargo xtask compare search` asks the web app's own ranking the same.

`cargo test -p wayline-search` builds small indexes in the system's temporary folder: names with accents and in other scripts, areas, kinds, addresses, typing, typos, ranking by distance and importance, and refusing an index with another schema version. `tests/photon.rs` runs `/search` against a fake geocoder on this machine: the tidied query, nothing of the visitor's passed on, the cache, failures, spacing and the waiting limit. `tests/api.rs` runs the v1 endpoints over a small index with a fake geocoder: the fallback asked only when the index has nothing, kinds of place by word and by category, the category chips, suggestions, `/reverse`, no index, and bad parameters. No test reaches the network.
