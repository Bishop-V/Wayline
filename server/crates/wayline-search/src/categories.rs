//! The categories the apps show as chips under the search box, and the everyday words that
//! mean a kind of place rather than a name: "coffee", "gas station", "gyms near me".
//!
//! The web app has the same lists in `src/places.ts` and `src/place-search.ts`, which it uses
//! until its search moves to the server. Change both together until then.

use crate::normalise;

/// One category chip.
pub(crate) struct CategoryDef {
    pub(crate) id: &'static str,
    pub(crate) title: &'static str,
    pub(crate) icon: &'static str,
    pub(crate) kinds: &'static [&'static str],
}

/// The chips, in the order the apps show them.
pub(crate) const CATEGORIES: [CategoryDef; 6] = [
    CategoryDef {
        id: "food",
        title: "Restaurants",
        icon: "utensils",
        kinds: &["restaurant", "fast_food", "food_court"],
    },
    CategoryDef {
        id: "hotels",
        title: "Hotels",
        icon: "bed-double",
        kinds: &["hotel", "motel", "hostel", "guest_house", "resort"],
    },
    CategoryDef {
        id: "bars",
        title: "Bars and pubs",
        icon: "martini",
        kinds: &["bar", "pub", "biergarten"],
    },
    CategoryDef {
        id: "coffee",
        title: "Coffee",
        icon: "coffee",
        kinds: &["cafe", "coffee_shop"],
    },
    CategoryDef {
        id: "parks",
        title: "Parks",
        icon: "trees",
        kinds: &["park", "nature_reserve", "garden"],
    },
    CategoryDef {
        id: "transit",
        title: "Transit",
        icon: "tram-front",
        kinds: &[
            "bus_stop",
            "station",
            "tram_stop",
            "railway_station",
            "light_rail",
            "platform",
            "stop",
        ],
    },
];

/// Words for a whole category.
const CATEGORY_WORDS: [(&str, &str); 21] = [
    ("food", "food"),
    ("restaurant", "food"),
    ("restaurants", "food"),
    ("fast food", "food"),
    ("hotel", "hotels"),
    ("hotels", "hotels"),
    ("motel", "hotels"),
    ("motels", "hotels"),
    ("bar", "bars"),
    ("bars", "bars"),
    ("pub", "bars"),
    ("pubs", "bars"),
    ("bars and pubs", "bars"),
    ("cafe", "coffee"),
    ("cafes", "coffee"),
    ("coffee", "coffee"),
    ("coffee shop", "coffee"),
    ("coffee shops", "coffee"),
    ("park", "parks"),
    ("parks", "parks"),
    ("transit", "transit"),
];

/// Words for one kind of place.
const KIND_WORDS: [(&str, &[&str]); 8] = [
    (
        "fuel",
        &[
            "fuel",
            "gas",
            "gas station",
            "gas stations",
            "petrol",
            "petrol station",
        ],
    ),
    (
        "supermarket",
        &["groceries", "grocery store", "grocery stores"],
    ),
    (
        "books",
        &["bookstore", "bookstores", "book shop", "book shops"],
    ),
    (
        "charging_station",
        &["ev charging", "ev charger", "ev chargers"],
    ),
    (
        "toilets",
        &[
            "toilet",
            "toilets",
            "restroom",
            "restrooms",
            "washroom",
            "washrooms",
        ],
    ),
    (
        "fitness_centre",
        &["gym", "gyms", "fitness center", "fitness centers"],
    ),
    ("veterinary", &["vet", "vets"]),
    ("parking", &["car park", "car parks", "parkade", "parkades"]),
];

/// The category with this id.
pub(crate) fn category(id: &str) -> Option<&'static CategoryDef> {
    CATEGORIES.iter().find(|category| category.id == id)
}

/// The kinds a search for a kind of place means, when the whole text names one: "coffee",
/// "Gas stations near me". `None` when it is a search by name.
pub(crate) fn kinds_meant(text: &str) -> Option<Vec<String>> {
    let mut words = normalise(text);
    // "near me" only says to search near the position the app sends.
    if words.len() > 2 && words[words.len() - 2..] == ["near", "me"] {
        words.truncate(words.len() - 2);
    }
    let phrase = words.join(" ");
    if let Some((_, id)) = CATEGORY_WORDS.iter().find(|(words, _)| *words == phrase) {
        return category(id)
            .map(|category| category.kinds.iter().map(|&kind| kind.to_owned()).collect());
    }
    KIND_WORDS
        .iter()
        .find(|(_, words)| words.contains(&phrase.as_str()))
        .map(|(kind, _)| vec![(*kind).to_owned()])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn everyday_words_mean_kinds_of_place() {
        assert_eq!(
            kinds_meant("Coffee"),
            Some(vec!["cafe".to_owned(), "coffee_shop".to_owned()])
        );
        assert_eq!(
            kinds_meant("gas stations near me"),
            Some(vec!["fuel".to_owned()])
        );
        assert_eq!(
            kinds_meant("  Bars   and pubs "),
            Some(
                category("bars")
                    .map(|bars| bars.kinds.iter().map(|&kind| kind.to_owned()).collect())
                    .unwrap_or_default()
            )
        );
        assert_eq!(kinds_meant("Mill Cafe"), None);
        assert_eq!(kinds_meant("near me"), None);
        assert_eq!(kinds_meant(""), None);
    }

    #[test]
    fn every_word_list_names_a_real_category() {
        for (_, id) in CATEGORY_WORDS {
            assert!(category(id).is_some(), "{id}");
        }
        let ids: Vec<&str> = CATEGORIES.iter().map(|category| category.id).collect();
        let mut unique = ids.clone();
        unique.dedup();
        assert_eq!(ids, unique);
    }
}
