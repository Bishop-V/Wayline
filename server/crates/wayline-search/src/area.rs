//! "What and where": a search such as "coffee oslo" or "pharmacy near Kyoto" names a place to look
//! in as well as what to look for. These are the rules for telling the two apart. A search that is
//! the whole name of something ("Tower Bridge London" when a thing is called that) is never split.

use wayline_model::{ResultType, SearchArea, SearchResult};

use crate::index::{normalise, one_mistake};

/// Words that put what's looked for before the area.
const SEPARATORS: [&str; 2] = ["in", "near"];

/// Words that name nothing on their own, so they can't be what is looked for.
const FILLERS: [&str; 6] = ["in", "near", "of", "the", "at", "on"];

/// One way of reading a search as what to look for and where.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Split {
    pub(crate) what: String,
    pub(crate) place: String,
}

fn split(what: &[&str], place: &[&str]) -> Option<Split> {
    let what = what.join(" ");
    normalise(&what)
        .iter()
        .any(|word| !FILLERS.contains(&word.as_str()))
        .then(|| Split {
            what,
            place: place.join(" "),
        })
}

/// The reading of "X in Y" or "X near Y".
pub(crate) fn separated(text: &str) -> Option<Split> {
    let words: Vec<&str> = text.split_whitespace().collect();
    let at = words
        .iter()
        .rposition(|word| SEPARATORS.contains(&word.to_lowercase().as_str()))?;
    let place = &words[at + 1..];
    // "near me" means the position the app sends, not a place called Me.
    if place.is_empty() || normalise(&place.join(" ")) == ["me"] {
        return None;
    }
    split(&words[..at], place)
}

/// The readings with the area's name at the end or the start, longest area first, so "new york"
/// is tried before "york".
pub(crate) fn unseparated(text: &str) -> Vec<Split> {
    let words: Vec<&str> = text.split_whitespace().collect();
    (1..words.len())
        .rev()
        .flat_map(|length| {
            let (what, place) = words.split_at(words.len() - length);
            let (first, rest) = words.split_at(length);
            [split(what, place), split(rest, first)]
        })
        .flatten()
        .collect()
}

/// Whether every word is among these, give or take one wrong letter in a longer word.
fn holds(words: &[String], wanted: &[String]) -> bool {
    wanted.iter().all(|want| {
        words
            .iter()
            .any(|word| word == want || one_mistake(want, word))
    })
}

/// Whether something found is called all of what was typed. An address also counts the areas it
/// is in, as people type them after it.
pub(crate) fn named(results: &[SearchResult], text: &str) -> bool {
    let wanted = normalise(text);
    results.iter().any(|result| {
        let mut words = normalise(&result.name);
        if result.result_type == ResultType::Address {
            words.extend(result.areas.iter().flat_map(|area| normalise(area)));
        }
        holds(&words, &wanted)
    })
}

/// Whether a result answers a search for `what` inside an area: something called that, rather
/// than an area or a thing that only shares the area's name.
pub(crate) fn answers(result: &SearchResult, what: &str) -> bool {
    result.result_type != ResultType::Area && named(std::slice::from_ref(result), what)
}

/// Half the height of the box searched around an area that has no extent, in degrees: about 5 km.
const AROUND: f64 = 0.045;

/// The area a split search looked in, with a box around its centre when it has no extent.
pub(crate) fn search_area(
    what: &str,
    name: &str,
    [lon, lat]: [f64; 2],
    extent: Option<[f64; 4]>,
) -> SearchArea {
    let across = AROUND / lat.to_radians().cos().max(0.2);
    SearchArea {
        name: name.to_owned(),
        what: what.to_owned(),
        lat,
        lon,
        bbox: extent.unwrap_or([
            (lon - across).max(-180.0),
            (lat - AROUND).max(-90.0),
            (lon + across).min(180.0),
            (lat + AROUND).min(90.0),
        ]),
    }
}

/// Whether a point is inside the area's box.
pub(crate) fn within(area: &SearchArea, lon: f64, lat: f64) -> bool {
    let [west, south, east, north] = area.bbox;
    (west..=east).contains(&lon) && (south..=north).contains(&lat)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairs(splits: Vec<Split>) -> Vec<(String, String)> {
        splits
            .into_iter()
            .map(|split| (split.what, split.place))
            .collect()
    }

    fn pair(what: &str, place: &str) -> (String, String) {
        (what.to_owned(), place.to_owned())
    }

    #[test]
    fn longer_area_names_are_tried_first_at_either_end() {
        assert_eq!(
            pairs(unseparated("fedex new york")),
            [
                pair("fedex", "new york"),
                pair("york", "fedex new"),
                pair("fedex new", "york"),
                pair("new york", "fedex"),
            ]
        );
        assert!(unseparated("oslo").is_empty());
    }

    #[test]
    fn in_and_near_separate_what_from_where() {
        let read = |text: &str| separated(text).map(|split| (split.what, split.place));
        assert_eq!(read("Ramen in Kyoto"), Some(pair("Ramen", "Kyoto")));
        assert_eq!(
            read("bank of scotland near Leith Walk"),
            Some(pair("bank of scotland", "Leith Walk"))
        );
        assert_eq!(read("fedex near me"), None);
        assert_eq!(read("in Lisbon"), None);
        assert_eq!(read("the in Lisbon"), None);
    }

    #[test]
    fn a_box_surrounds_an_area_with_no_extent() {
        let area = search_area("fedex", "Riverton", [20.0, 60.0], None);
        assert!(within(&area, 20.08, 60.04));
        assert!(!within(&area, 20.0, 60.1));
        let drawn = search_area(
            "fedex",
            "Riverton",
            [20.0, 60.0],
            Some([19.0, 59.0, 21.0, 61.0]),
        );
        assert!(within(&drawn, 19.5, 60.9));
    }
}
