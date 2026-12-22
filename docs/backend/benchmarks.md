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
