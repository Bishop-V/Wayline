# Benchmarks

`cargo xtask bench` times the questions a busy server answers most: search, places in view and place pages. It runs by hand, not on every pull request, because its times depend on the machine. Run it before and after a change that could make the server faster or slower, on the same machine, and put both tables in the pull request.

## What it does

It makes up a country, Examplia: 400 towns with made-up names, spread over 40 by 20 degrees, with 500,000 shops, cafés, parks, schools and bus stops (most of them in the 10 large towns) and 250,000 addresses. It writes them as the `places`, `admin-areas` and `addresses` stages would, builds the place store and search index with the real stages, then asks each question 200 times and prints the median and the slowest 5% of the answers.

The data is the same on every run, and it's kept in the system's temporary folder (`wayline-bench-<places>`), so later runs skip the build. Delete that folder after changing how the store or index is built. `--places N` makes a smaller or larger country, as in `cargo xtask bench --places 2000000`.

Each question runs on its own, one after another, so the times are for one request at a time with the data in memory. [Operations](operations.md) has numbers for a running server under load.

## First results

22 Dec 2026, on a 4-core Intel Xeon at 2.1 GHz with 15 GB of memory, 500,000 places (750,809 entries in the search index). Building the store took 37 s and the index 13 s.

| Question | Median | Slowest 5% | Results |
| --- | --- | --- | --- |
| Search while typing, no position | 3.60 ms | 4.73 ms | 10 |
| Search while typing, near a town | 6.39 ms | 10.43 ms | 10 |
| Search for a town by name | 1.05 ms | 1.27 ms | 10 |
| Misspelt search | 3.52 ms | 5.40 ms | 10 |
| Address search | 4.20 ms | 7.17 ms | 10 |
| Nearest places within 500 m | 9.14 ms | 13.60 ms | 10 |
| Places in a small view (about 1 km) | 0.82 ms | 1.17 ms | 58 |
| Places in a medium view (about 10 km) | 12.95 ms | 17.23 ms | 200 |
| Places in a large view (about 200 km) | 53.89 ms | 69.76 ms | 200 |
| A place page | 0.28 ms | 0.47 ms | 1 |

Places in a large view is the slowest by far: the store's index on latitude and longitude can only narrow a box by latitude, so it reads every place in that band of the country, then sorts them by distance.

## Places in view with an R*Tree

The place store now keeps positions in an R*Tree too, and places in a view are found from its middle outward. Times vary a lot from one hour to the next on a shared machine, so these come from the old and new programs run one after the other, three times each, on the same data (medians of the three medians):

| Question | Before | After |
| --- | --- | --- |
| Places in a small view (about 1 km) | 0.36 ms | 0.39 ms |
| Places in a medium view (about 10 km) | 7.80 ms | 5.73 ms |
| Places in a large view (about 200 km) | 39.88 ms | 5.60 ms |
| Places in a large view between towns | 2.13 ms | 2.56 ms |

A small view, and a view where the nearest places reach across most of it (as between towns), still read through the index on latitude and longitude, which is quicker there; the second costs a few small looks first. 3,000 random views, with and without kinds and with limits from 1 to 500, gave the same places in the same order both ways.

## Full data sync: small and large extracts

25 Dec 2026, on a 4-core Intel Xeon Platinum 8581C at 2.10 GHz with 15 GiB of memory and 85 GiB free disk, running `wayline data sync --no-reload` with the release binary against two Geofabrik extracts:

- **Small:** Liechtenstein (`liechtenstein-latest.osm.pbf`, 3.4 MB) — 2,012 places, 14 administrative areas, 12,808 addresses (+ 2,088 estimated), 16,910 search entries.
- **Large:** Alberta (`alberta-latest.osm.pbf`, 337 MB) — 72,412 places, 1,392 administrative areas, 667,715 addresses (+ 1,127,760 estimated), 1,868,895 search entries.

### Totals

| Metric | Liechtenstein | Alberta |
| --- | --- | --- |
| Extract size | 3.4 MB | 337 MB |
| Wall time | 9.01 s | 265.92 s (4 m 26 s) |
| Highest stage `peak_mb` (`VmHWM`) | 71 MB | 948 MB (`search-index`) |
| `ru_maxrss` | 72.0 MB | 779.9 MB |
| Work folder size | 25 MB | 1.1 GB |
| Standalone release size | 22 MB | 793 MB |

After `place-store`, later stages reported a flat floor of `777 MB` (`peak_mb`) on Alberta because the allocator retains memory from earlier stages even after `reset_peak_memory()`.

### Per-stage breakdown (before optimization)

| Stage | Liechtenstein time | Liechtenstein peak | Liechtenstein output | Alberta time | Alberta peak | Alberta output |
| --- | --- | --- | --- | --- | --- | --- |
| `places` | 0.2 s | 20 MB | 780 KB | 28.8 s | 240 MB | 27 MB |
| `admin-areas` | 0.2 s | 18 MB | 392 KB | 16.3 s | 155 MB | 7.7 MB |
| `addresses` | 0.6 s | 32 MB | 2.0 MB | 55.1 s | 799 MB | 244 MB |
| `search-index` | 0.3 s | 60 MB | 1.7 MB | 31.2 s | 948 MB | 192 MB |
| `place-store` | 0.2 s | 68 MB | 4.8 MB | 16.4 s | 777 MB | 501 MB |
| `main-roads` | 0.1 s | 68 MB | 4 KB | 12.6 s | 777 MB | 48 KB |
| `street-markings` | 0.2 s | 68 MB | 252 KB | 19.7 s | 811 MB | 64 MB |
| `map-details` | 0.2 s | 68 MB | 248 KB | 20.3 s | 777 MB | 14 MB |
| `indoor` | 0.1 s | 68 MB | 4 KB | 19.1 s | 777 MB | 452 KB |
| `rail-lines` | 0.2 s | 68 MB | 4 KB | 17.0 s | 777 MB | 164 KB |
| `area-outlines` | 0.3 s | 68 MB | 244 KB | 21.4 s | 777 MB | 5.5 MB |
| `place-reviews` | 0.6 s | 71 MB | 4 KB | 0.9 s | 780 MB | 8 KB |
| `map-assets` | 5.5 s | 71 MB | 15 MB | 5.3 s | 780 MB | 15 MB |

On the large extract, `places.sqlite` (501 MB) and `search/` (192 MB) dominate the release size; `fonts/` (15 MB) dominates the small release. Every OSM-reading stage runs one or more full sequential passes over the `.osm.pbf` file, which accounts for most of the 12–22 s per stage on Alberta.

### Reducing `addresses` peak memory

In `wayline-build`'s `house_numbers.rs`, `HouseNumbers::missing` previously cloned the street `String` for every interpolated house (~1.1 million clones on Alberta), looked up the street id inside the inner loop for every number on a line, and binary-searched the full sorted `houses` slice on every gap lookup. Storing the interned `street: u32` id, resolving each street once per line, and restricting gap lookups to each street's contiguous slice (`chunk_by`) kept `addresses.jsonl` byte-for-byte identical on both extracts:

| Extract | `addresses` before | `addresses` after | Total elapsed before | Total elapsed after |
| --- | --- | --- | --- | --- |
| Liechtenstein | 0.6 s, 32 MB | 0.6 s, 32 MB | 9.01 s | 8.64 s |
| Alberta | 55.1 s, 799 MB | 57.0 s, 774 MB | 265.92 s | 272.53 s |

Peak memory in `addresses` dropped by 25 MB on Alberta; wall time is dominated by full-file PBF passes and stayed within run-to-run jitter on the shared machine.

## Shared search ranking in WebAssembly (prototype)

25 Dec 2026, on the same 4-core Intel Xeon Platinum 8581C, compiling `wayline-core` (pure, safe Rust with no I/O) to `wasm32-unknown-unknown` (`--release`, `opt-level = "z"`, `lto = true`, `strip = true`) via a temporary JSON C-ABI harness and benchmarking it in Node.js against the equivalent JavaScript ranking over 5,000 synthetic places across 200 queries:

| Metric | Value |
| --- | --- |
| `.wasm` size (raw) | 94,982 bytes (92.8 KiB) |
| `.wasm` size (gzip) | 40,888 bytes (39.9 KiB) |
| Parity vs JS (8 test queries) | 8 / 8 exact match |
| JS ranking (median / slowest 5%) | 4.20 ms / 4.80 ms |
| Wasm, pre-encoded JSON input (median / slowest 5%) | 9.91 ms / 10.49 ms |
| Wasm, including per-query JSON encode (median / slowest 5%) | 12.97 ms / 13.54 ms |

Because `wayline-core` is intentionally free of `unsafe` and I/O, the prototype passed candidates as JSON across the WebAssembly boundary. That serialization and parsing overhead makes the Wasm call ~2.4× slower (pre-encoded) to ~3.1× slower (encoding every query) than JS on 5,000 places, while adding ~40 KiB gzipped on top of the existing `@sqlite.org/sqlite-wasm` worker.

**Recommendation:** keep `src/place-search.ts` on JavaScript for now. Revisit switching to `wayline-core` in WebAssembly once `wayline-search` shares the same ranking logic and a binary or persistent candidate-buffer boundary (avoiding per-query JSON marshalling) is in place.
