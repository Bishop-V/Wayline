//! Short forms people type for words that map data spells out, such as "st" for "Street".
//!
//! A typed short form also matches its long form; it still matches itself, so a name that is
//! written short is found as before, and a short form with two meanings finds both.

/// The other ways the word typed may be written in a name. `word` is as [`crate::normalise`]
/// gives it.
pub(crate) fn also_written(word: &str) -> &'static [&'static str] {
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
        _ => &[],
    }
}

/// Whether the word typed is the word in a name, as it is or written out.
pub(crate) fn same_word(typed: &str, name: &str) -> bool {
    typed == name || also_written(typed).contains(&name)
}
