//! Short forms people type for words that map data spells out, such as "st" for "Street", and
//! the ways of writing a numbered street, such as "5 Ave", "5th Avenue" and "Fifth Avenue".
//!
//! A typed short form also matches its long form; it still matches itself, so a name that is
//! written short is found as before, and a short form with two meanings finds both.

/// The other ways the word typed may be written in a name. `word` is as [`crate::normalise`]
/// gives it.
pub(crate) fn also_written(word: &str) -> Vec<String> {
    let mut forms: Vec<String> = short_form(word).iter().map(|&w| w.to_owned()).collect();
    forms.extend(numbered(word));
    forms
}

fn short_form(word: &str) -> &'static [&'static str] {
    match word {
        "st" => &["street", "saint"],
        "saint" => &["st"],
        "ste" => &["sainte", "suite"],
        "sainte" => &["ste"],
        "ave" | "av" => &["avenue"],
        "blvd" => &["boulevard"],
        "cir" => &["circle"],
        "cres" => &["crescent"],
        "ct" => &["court"],
        "dr" => &["drive"],
        "ft" => &["fort"],
        "hwy" => &["highway"],
        "ln" => &["lane"],
        "mt" => &["mount"],
        "pkwy" => &["parkway"],
        "pl" => &["place"],
        "rd" => &["road"],
        "sq" => &["square"],
        "ter" => &["terrace"],
        "trl" => &["trail"],
        "n" => &["north"],
        "s" => &["south"],
        "e" => &["east"],
        "w" => &["west"],
        "ne" => &["northeast"],
        "nw" => &["northwest"],
        "se" => &["southeast"],
        "sw" => &["southwest"],
        // Many towns write these short in their streets' names.
        "north" => &["n"],
        "south" => &["s"],
        "east" => &["e"],
        "west" => &["w"],
        "northeast" => &["ne"],
        "northwest" => &["nw"],
        "southeast" => &["se"],
        "southwest" => &["sw"],
        _ => &[],
    }
}

/// The first ten ordinals as words, in order.
const SPELLED: [&str; 10] = [
    "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth",
];

/// The other ways a number in a street name may be written. A spelled ordinal never stands for
/// the bare number, so "fifth" is not taken for house number 5.
fn numbered(word: &str) -> Vec<String> {
    if let Some(index) = SPELLED.iter().position(|&spelled| spelled == word) {
        return vec![ordinal(index as u32 + 1)];
    }
    let digits = word.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    let Ok(number) = digits.parse::<u32>() else {
        return Vec::new();
    };
    if digits == word {
        return vec![ordinal(number)];
    }
    if ordinal(number) != word {
        return Vec::new();
    }
    let mut forms = vec![digits.to_owned()];
    let spelled = (number as usize)
        .checked_sub(1)
        .and_then(|i| SPELLED.get(i));
    forms.extend(spelled.map(|&w| w.to_owned()));
    forms
}

/// `17` as "17th".
fn ordinal(number: u32) -> String {
    let suffix = match (number % 10, number % 100) {
        (_, 11..=13) => "th",
        (1, _) => "st",
        (2, _) => "nd",
        (3, _) => "rd",
        _ => "th",
    };
    format!("{number}{suffix}")
}

/// Whether the word typed is the word in a name, as it is or written out.
pub(crate) fn same_word(typed: &str, name: &str) -> bool {
    typed == name || also_written(typed).iter().any(|form| form == name)
}
