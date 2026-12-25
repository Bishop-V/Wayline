# wayline-core

Plain Rust library with no I/O for search logic shared across platforms (Layer 1).

Each platform reads candidate places from its own store (for example, a browser worker reading an offline pack with SQLite) and hands them to `rank_candidates`. Keeping the core free of filesystem, network, and platform dependencies lets it compile cleanly for native targets and WebAssembly (`wasm32-unknown-unknown`).

## Public API

- `normalize(input: &str) -> String`: lower-cases, strips Latin combining marks, folds common accented letters, removes punctuation, and collapses whitespace.
- `one_edit(a: &str, b: &str) -> bool`: exact match for words shorter than 4 characters, or single insertion, deletion, substitution, or adjacent transposition.
- `rank_candidates(query: &SearchQuery, candidates: &[Candidate]) -> Vec<RankedResult>`: ranks exact, prefix, word-prefix, alias, and 1-edit typo matches with optional `kind` filtering, `importance`, and proximity weighting.

## Tests

`cargo test -p wayline-core`
