//! How typed text and names become words: split, lower-cased and folded to plain letters, the
//! other ways to read them (without apostrophes, with a postcode's halves apart or together),
//! and which misspellings still count.

use std::cell::RefCell;

use tantivy::tokenizer::{
    AsciiFoldingFilter, LowerCaser, RemoveLongFilter, SimpleTokenizer, TextAnalyzer,
};

use crate::abbreviations::same_word;

/// Words longer than this are dropped, so a stray long string can't bloat the index.
const LONGEST_WORD: usize = 40;

/// Words at least this long match with one letter wrong, added, missing or swapped, unless
/// they are all digits: a postcode or house number one digit off is another place.
const FUZZY_FROM: usize = 5;

/// How text is split into words, for names in the index and for queries alike.
pub(crate) fn analyzer() -> TextAnalyzer {
    TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(LONGEST_WORD))
        .filter(LowerCaser)
        .filter(AsciiFoldingFilter)
        .build()
}

/// The words the index would find `text` by: split, lower-cased and folded to plain letters.
pub fn normalise(text: &str) -> Vec<String> {
    thread_local! {
        static NORMALISER: RefCell<TextAnalyzer> = RefCell::new(analyzer());
    }
    NORMALISER.with(|cell| {
        let mut analyzer = cell.borrow_mut();
        let mut stream = analyzer.token_stream(text);
        let mut words = Vec::new();
        while stream.advance() {
            words.push(stream.token().text.clone());
        }
        words
    })
}

/// `text` with its apostrophes closed up, so that "Joe's" is also the word "joes". `None` when
/// it has none.
pub(crate) fn without_apostrophes(text: &str) -> Option<String> {
    const APOSTROPHES: [char; 4] = ['\'', '\u{2019}', '\u{2018}', '\u{2bc}'];
    text.contains(APOSTROPHES)
        .then(|| text.replace(APOSTROPHES, ""))
}

/// The other ways to split typed text into words: with its apostrophes closed up, and with a
/// postcode's halves apart or together, so that "t2p1j9" also looks for "T2P 1J9".
pub(crate) fn other_readings(text: &str) -> Vec<Vec<String>> {
    let mut readings: Vec<Vec<String>> = without_apostrophes(text)
        .map(|joined| normalise(&joined))
        .into_iter()
        .collect();
    let typed = normalise(text);
    readings.extend(split_postcode(&typed));
    readings.extend(joined_postcode(&typed));
    readings
}

/// The words with a postcode that was typed as one word cut in two, or `None` without one.
fn split_postcode(words: &[String]) -> Option<Vec<String>> {
    let at = words.iter().position(|word| second_half(word).is_some())?;
    let (first, second) = words[at].split_at(second_half(&words[at])?);
    let mut split = words.to_vec();
    split.splice(at..=at, [first.to_owned(), second.to_owned()]);
    Some(split)
}

/// The words with a postcode that was typed as two words made one, or `None` without one.
fn joined_postcode(words: &[String]) -> Option<Vec<String>> {
    let (at, whole) = words.windows(2).enumerate().find_map(|(at, pair)| {
        let whole = pair.concat();
        (second_half(&whole) == Some(pair[0].len())).then_some((at, whole))
    })?;
    let mut joined = words.to_vec();
    joined.splice(at..at + 2, [whole]);
    Some(joined)
}

/// Where the second half of a postcode starts, in a word shaped like one that is written with a
/// space: "t2p1j9" in Canada, "sw1a1aa" in the United Kingdom or "1012ab" in the Netherlands.
fn second_half(word: &str) -> Option<usize> {
    let shape: String = word
        .chars()
        .map(|c| match c {
            '0'..='9' => '9',
            'a'..='z' => 'a',
            _ => '-',
        })
        .collect();
    match shape.as_str() {
        "a9a9a9" | "a9a9aa" => Some(3),
        "9999aa" => Some(4),
        "a99aa" | "a999aa" | "aa99aa" | "aa999aa" | "aa9a9aa" => Some(shape.len() - 3),
        _ => None,
    }
}

/// How many of the words typed are misspelt, if they are the whole of a name, allowing for the
/// mistakes the search allows.
pub(crate) fn whole_name(typed: &[String], prefix: bool, name: &[String]) -> Option<usize> {
    if typed.is_empty() || typed.len() != name.len() {
        return None;
    }
    let mut mistakes = 0;
    for (index, (word, meant)) in typed.iter().zip(name).enumerate() {
        let unfinished = prefix && index + 1 == typed.len();
        if same_word(word, meant) || (unfinished && meant.starts_with(word.as_str())) {
            continue;
        }
        if !can_be_misspelt(word) || !one_mistake(word, meant) {
            return None;
        }
        mistakes += 1;
    }
    Some(mistakes)
}

/// Whether a word is long enough for one wrong letter to leave it recognisable. A number with a
/// wrong digit is another number, and a postcode with a wrong letter is somewhere else.
pub(crate) fn can_be_misspelt(word: &str) -> bool {
    word.chars().count() >= FUZZY_FROM
        && !word.chars().all(|c| c.is_ascii_digit())
        && second_half(word).is_none()
}

/// Whether one letter was missed, added or changed, or two neighbours swapped.
pub(crate) fn one_mistake(typed: &str, meant: &str) -> bool {
    let mut t_start = 0;
    let mut m_start = 0;
    for (a, b) in typed.chars().zip(meant.chars()) {
        if a != b {
            break;
        }
        t_start += a.len_utf8();
        m_start += b.len_utf8();
    }
    let mut t_end = typed.len();
    let mut m_end = meant.len();
    for (a, b) in typed[t_start..]
        .chars()
        .rev()
        .zip(meant[m_start..].chars().rev())
    {
        if a != b {
            break;
        }
        t_end -= a.len_utf8();
        m_end -= b.len_utf8();
    }
    let mut t_rem = typed[t_start..t_end].chars();
    let mut m_rem = meant[m_start..m_end].chars();
    match (
        (t_rem.next(), t_rem.next(), t_rem.next()),
        (m_rem.next(), m_rem.next(), m_rem.next()),
    ) {
        ((_, _, Some(_)), _) | (_, (_, _, Some(_))) => false,
        ((Some(a), Some(b), None), (Some(c), Some(d), None)) => a == d && b == c,
        ((Some(_), Some(_), None), _) | (_, (Some(_), Some(_), None)) => false,
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_are_lower_cased_and_folded() {
        assert_eq!(
            normalise("Café Müller-Straße 4B"),
            ["cafe", "muller", "strasse", "4b"]
        );
        assert_eq!(normalise("  "), Vec::<String>::new());
    }

    #[test]
    fn one_wrong_letter_is_still_the_whole_name() {
        let mistakes = |typed: &str, prefix: bool, name: &str| {
            whole_name(&normalise(typed), prefix, &normalise(name))
        };
        for (typed, name, expected) in [
            ("museo del oro", "Museo del Oro", 0),
            ("muzeo del oro", "Museo del Oro", 1),
            ("pasteis de belem", "Pastéis de Belém", 0),
            ("osaka caslte", "Osaka Castle", 1),
            ("osaka castl", "Osaka Castle", 1),
            ("osaka casttle", "Osaka Castle", 1),
        ] {
            assert_eq!(mistakes(typed, false, name), Some(expected), "{typed}");
        }
        for (typed, name) in [
            ("museo", "Museo del Oro"),
            ("museo del oro", "Museo del Oro Precolombino"),
            ("museo dal oro", "Museo del Oro"),
            ("osaka cattel", "Osaka Castle"),
            ("route 10001", "Route 10002"),
        ] {
            assert_eq!(mistakes(typed, false, name), None, "{typed}");
        }
        assert_eq!(mistakes("museo del or", true, "Museo del Oro"), Some(0));
        assert_eq!(mistakes("museo del or", false, "Museo del Oro"), None);
    }

    #[test]
    fn one_mistake_handles_edits_swaps_and_multibyte_utf8() {
        for (typed, meant) in [
            ("castle", "castle"),
            ("castel", "castle"),
            ("castl", "castle"),
            ("casttle", "castle"),
            ("cattle", "castle"),
            ("café", "caff"),
            ("café", "caéf"),
        ] {
            assert!(one_mistake(typed, meant), "{typed} vs {meant}");
        }
        for (typed, meant) in [
            ("cattel", "castle"),
            ("cast", "castle"),
            ("castless", "castle"),
            ("café", "cbff"),
            ("café", "cféa"),
        ] {
            assert!(!one_mistake(typed, meant), "{typed} vs {meant}");
        }
    }
}
