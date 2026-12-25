//! Shared, pure (no-I/O) search logic designed to run on the server and inside clients
//! (such as WebAssembly in the browser).
//!
//! Each platform reads candidates from its own store (for example, SQLite in a browser worker
//! reading an offline pack) and passes them to [`rank_candidates`], so this crate stays free of
//! filesystem, network, and platform dependencies.

use serde::{Deserialize, Serialize};

const METRES_PER_DEGREE: f64 = 111_320.0;

/// A search query with optional view center and kind filter.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SearchQuery {
    /// Raw text typed by the user.
    pub text: String,
    /// Optional view center as `[lon, lat]` in degrees, used for proximity weighting.
    #[serde(default)]
    pub near: Option<[f64; 2]>,
    /// Optional exact `kind` filter (e.g. `"cafe"`, `"park"`).
    #[serde(default)]
    pub kind: Option<String>,
    /// Maximum number of results to return.
    #[serde(default = "default_limit")]
    pub limit: usize,
}

fn default_limit() -> usize {
    20
}

/// One candidate place or area handed to the core by the host platform's storage layer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Candidate {
    /// Stable identifier (e.g. `"node/123"`).
    pub id: String,
    /// Display name.
    pub name: String,
    /// Alternate names (local/multilingual/old names).
    #[serde(default)]
    pub aliases: Vec<String>,
    /// Place kind (e.g. `"cafe"`, `"city"`, `"park"`).
    #[serde(default)]
    pub kind: Option<String>,
    /// Position as `[lon, lat]` in degrees.
    pub point: [f64; 2],
    /// Precomputed importance score in `0.0..=1.0`.
    #[serde(default)]
    pub importance: f64,
}

/// A ranked match returned by [`rank_candidates`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RankedResult {
    /// Candidate identifier.
    pub id: String,
    /// Combined match, importance, and proximity score (higher is better).
    pub score: f64,
    /// Distance in metres from `query.near`, if provided.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub distance_m: Option<f64>,
}

/// Normalises text for comparison: lower-cases, removes punctuation and common Latin combining
/// marks, folds a few accented Latin letters, and collapses whitespace to single spaces.
pub fn normalize(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut last_space = true;
    for ch in input.chars().flat_map(char::to_lowercase) {
        if is_combining_mark(ch) {
            continue;
        }
        let folded = fold_latin(ch);
        if folded.is_alphanumeric() {
            out.push(folded);
            last_space = false;
        } else if !last_space {
            out.push(' ');
            last_space = true;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

fn is_combining_mark(ch: char) -> bool {
    matches!(ch, '\u{0300}'..='\u{036F}')
}

fn fold_latin(ch: char) -> char {
    match ch {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
        'ç' | 'ć' | 'č' => 'c',
        'ď' | 'đ' => 'd',
        'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
        'ì' | 'í' | 'î' | 'ï' | 'ī' | 'ĭ' | 'į' => 'i',
        'ł' => 'l',
        'ñ' | 'ń' | 'ň' => 'n',
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' => 'o',
        'ř' => 'r',
        'ś' | 'š' | 'ş' => 's',
        'ť' => 't',
        'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => 'u',
        'ý' | 'ÿ' => 'y',
        'ź' | 'ż' | 'ž' => 'z',
        other => other,
    }
}

/// Returns true when two normalised words are within one character edit (insert, delete,
/// substitute, or adjacent transposition). Short words (< 4 chars) require an exact match.
pub fn one_edit(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let a_chars: Vec<char> = a.chars().collect();
    let b_chars: Vec<char> = b.chars().collect();
    let (m, n) = (a_chars.len(), b_chars.len());
    if m.min(n) < 4 || m.abs_diff(n) > 1 {
        return false;
    }
    if m == n {
        let mut diffs = Vec::with_capacity(2);
        for i in 0..m {
            if a_chars[i] != b_chars[i] {
                diffs.push(i);
                if diffs.len() > 2 {
                    return false;
                }
            }
        }
        return match diffs.as_slice() {
            [_] => true,
            [i, j] => *j == *i + 1 && a_chars[*i] == b_chars[*j] && a_chars[*j] == b_chars[*i],
            _ => false,
        };
    }
    let (short, long) = if m < n {
        (&a_chars, &b_chars)
    } else {
        (&b_chars, &a_chars)
    };
    let (mut i, mut j) = (0, 0);
    let mut skipped = false;
    while i < short.len() && j < long.len() {
        if short[i] == long[j] {
            i += 1;
            j += 1;
        } else if skipped {
            return false;
        } else {
            skipped = true;
            j += 1;
        }
    }
    true
}

/// Scores and ranks `candidates` for `query`, returning up to `query.limit` matches.
pub fn rank_candidates(query: &SearchQuery, candidates: &[Candidate]) -> Vec<RankedResult> {
    let q = normalize(&query.text);
    let q_words: Vec<&str> = q.split_whitespace().collect();
    if q_words.is_empty() && query.kind.is_none() {
        return Vec::new();
    }
    let limit = query.limit;
    if limit == 0 {
        return Vec::new();
    }

    let mut ranked: Vec<(RankedResult, &str)> = Vec::new();
    for candidate in candidates {
        if let Some(kind_filter) = &query.kind
            && candidate.kind.as_deref() != Some(kind_filter.as_str())
        {
            continue;
        }
        let text_score = if q_words.is_empty() {
            1.0
        } else {
            match_score(&q, &q_words, candidate)
        };
        if text_score <= 0.0 {
            continue;
        }
        let distance_m = query.near.map(|origin| metres(origin, candidate.point));
        let proximity = distance_m.map_or(0.0, |d| 1.0 / (1.0 + d / 2_500.0));
        let importance = candidate.importance.clamp(0.0, 1.0);
        let score = text_score + importance * 0.6 + proximity * 0.5;
        ranked.push((
            RankedResult {
                id: candidate.id.clone(),
                score,
                distance_m,
            },
            candidate.id.as_str(),
        ));
    }

    ranked.sort_by(|a, b| b.0.score.total_cmp(&a.0.score).then_with(|| a.1.cmp(b.1)));
    ranked.truncate(limit);
    ranked.into_iter().map(|(r, _)| r).collect()
}

fn match_score(q: &str, q_words: &[&str], candidate: &Candidate) -> f64 {
    let primary = normalize(&candidate.name);
    let mut best = score_name(q, q_words, &primary);
    for alias in &candidate.aliases {
        let norm = normalize(alias);
        let s = score_name(q, q_words, &norm) * 0.92;
        if s > best {
            best = s;
        }
    }
    best
}

fn score_name(q: &str, q_words: &[&str], name: &str) -> f64 {
    if name.is_empty() {
        return 0.0;
    }
    if name == q {
        return 4.0;
    }
    if name.starts_with(q) {
        return 3.0;
    }
    let name_words: Vec<&str> = name.split_whitespace().collect();
    if name_words.iter().any(|word| word.starts_with(q)) {
        return 2.4;
    }
    // Every query word must match some word in the name (exact, prefix, or 1-edit typo).
    let mut total = 0.0;
    for qw in q_words {
        let best_word = name_words
            .iter()
            .map(|nw| {
                if nw == qw {
                    1.0
                } else if nw.starts_with(qw) {
                    0.85
                } else if one_edit(qw, nw) {
                    0.6
                } else {
                    0.0
                }
            })
            .fold(0.0_f64, f64::max);
        if best_word <= 0.0 {
            return 0.0;
        }
        total += best_word;
    }
    1.2 * (total / q_words.len() as f64)
}

fn metres([lon, lat]: [f64; 2], [other_lon, other_lat]: [f64; 2]) -> f64 {
    let east = (other_lon - lon) * ((lat + other_lat) / 2.0).to_radians().cos();
    east.hypot(other_lat - lat) * METRES_PER_DEGREE
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(
        id: &str,
        name: &str,
        aliases: &[&str],
        kind: &str,
        point: [f64; 2],
        importance: f64,
    ) -> Candidate {
        Candidate {
            id: id.to_owned(),
            name: name.to_owned(),
            aliases: aliases.iter().map(|s| (*s).to_owned()).collect(),
            kind: Some(kind.to_owned()),
            point,
            importance,
        }
    }

    #[test]
    fn normalizes_diacritics_punctuation_and_whitespace() {
        assert_eq!(normalize("  Café  Tortoni! "), "cafe tortoni");
        assert_eq!(normalize("Zürich-Hauptbahnhof"), "zurich hauptbahnhof");
        assert_eq!(normalize("東京駅"), "東京駅");
    }

    #[test]
    fn matches_single_edit_typos_and_transpositions() {
        assert!(one_edit("coffee", "cofee"));
        assert!(one_edit("coffee", "coffe"));
        assert!(one_edit("library", "libarry"));
        assert!(one_edit("station", "staton"));
        assert!(!one_edit("bar", "car"));
        assert!(!one_edit("coffee", "tea"));
    }

    #[test]
    fn ranks_exact_prefix_alias_typo_and_proximity() {
        let candidates = vec![
            place("a", "Café Tortoni", &[], "cafe", [-58.38, -34.60], 0.5),
            place("b", "Tortoni Bakery", &[], "bakery", [-58.39, -34.61], 0.2),
            place(
                "c",
                "Centro Cultural",
                &["Tortoni Hall"],
                "theatre",
                [-58.37, -34.60],
                0.3,
            ),
            place("d", "Far Cafe", &[], "cafe", [10.0, 50.0], 0.2),
            place("e", "Near Cafe", &[], "cafe", [-58.381, -34.601], 0.2),
        ];

        // Exact + accent folding.
        let r = rank_candidates(
            &SearchQuery {
                text: "cafe tortoni".to_owned(),
                limit: 5,
                ..Default::default()
            },
            &candidates,
        );
        assert_eq!(r[0].id, "a");

        // Typo tolerance.
        let typo = rank_candidates(
            &SearchQuery {
                text: "tortni".to_owned(),
                limit: 5,
                ..Default::default()
            },
            &candidates,
        );
        assert!(typo.iter().any(|x| x.id == "a"));

        // Alias match.
        let alias = rank_candidates(
            &SearchQuery {
                text: "tortoni hall".to_owned(),
                limit: 5,
                ..Default::default()
            },
            &candidates,
        );
        assert_eq!(alias[0].id, "c");

        // Proximity + kind filter.
        let nearby = rank_candidates(
            &SearchQuery {
                text: "cafe".to_owned(),
                near: Some([-58.381, -34.601]),
                kind: Some("cafe".to_owned()),
                limit: 5,
            },
            &candidates,
        );
        let e_pos = nearby
            .iter()
            .position(|x| x.id == "e")
            .expect("near cafe present");
        let d_pos = nearby
            .iter()
            .position(|x| x.id == "d")
            .expect("far cafe present");
        assert!(e_pos < d_pos);
        assert!(nearby.iter().all(|x| x.id != "b" && x.id != "c"));
    }
}
