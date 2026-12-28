//! What a place's OpenStreetMap tags say about it, by the rules of the web app's place catalog.
//! The data build reads every place with them, and the server a place it refreshes after an
//! edit, so both say the same.

use std::collections::BTreeMap;

use wayline_model::Courier;

/// Other names a place goes by, besides `name`. Brand is left out: a chain's name lists
/// branches.
const OTHER_NAME_KEYS: &[&str] = &[
    "short_name",
    "alt_name",
    "loc_name",
    "official_name",
    "old_name",
    "nat_name",
    "reg_name",
    "int_name",
];

const HISTORIC_KINDS: &[&str] = &[
    "monument",
    "memorial",
    "castle",
    "fort",
    "ruins",
    "archaeological_site",
    "ship",
];

/// Kinds of `place=*` that are towns and the like rather than features.
const LOCALITY_KINDS: &[&str] = &[
    "country",
    "state",
    "province",
    "region",
    "county",
    "city",
    "town",
    "village",
    "hamlet",
    "borough",
    "suburb",
    "quarter",
    "neighbourhood",
    "island",
    "islet",
    "locality",
];

/// The names of the street an address is on. A street with two names has both in one tag, as in
/// `8 Avenue SW;Stephen Avenue`. Addresses are shown with the first.
pub fn street_names(tags: &BTreeMap<String, String>) -> impl Iterator<Item = &str> {
    tags.get("addr:street")
        .into_iter()
        .flat_map(|value| value.split(';'))
        .map(str::trim)
        .filter(|name| !name.is_empty())
}

/// The address in one line: house number, street, unit, city, province and postcode.
pub fn address(tags: &BTreeMap<String, String>) -> Option<String> {
    let tag = |key: &str| {
        tags.get(key)
            .map(String::as_str)
            .filter(|value| !value.is_empty())
    };
    let joined =
        |parts: [Option<&str>; 2]| parts.into_iter().flatten().collect::<Vec<_>>().join(" ");
    let street = joined([tag("addr:housenumber"), street_names(tags).next()]);
    let first = match (street.is_empty(), tag("addr:unit")) {
        (false, Some(unit)) => format!("{street} #{unit}"),
        _ => street,
    };
    let region = joined([tag("addr:province"), tag("addr:postcode")]);
    let address = [
        first.as_str(),
        tag("addr:city").unwrap_or(""),
        region.as_str(),
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect::<Vec<_>>()
    .join(", ");
    (!address.is_empty()).then_some(address)
}

/// The religion, for a place of worship.
pub fn religion(tags: &BTreeMap<String, String>, kind: &str) -> Option<String> {
    (kind == "place_of_worship")
        .then(|| tags.get("religion").filter(|value| !value.is_empty()))
        .flatten()
        .cloned()
}

/// What kind of place the tags describe, in the same order of precedence as the web app.
pub fn place_kind(tags: &BTreeMap<String, String>) -> Option<String> {
    let tag = |key: &str| {
        tags.get(key)
            .map(String::as_str)
            .filter(|value| !value.is_empty())
    };
    // First Nations reserves and other Indigenous lands, tagged either way OpenStreetMap allows.
    let indigenous = tag("boundary") == Some("aboriginal_lands")
        || (tag("boundary") == Some("protected_area") && tag("protect_class") == Some("24"));
    let kind = if indigenous {
        Some("aboriginal_lands")
    } else {
        tag("tourism")
            .or_else(|| tag("amenity"))
            .or_else(|| tag("shop"))
            .or_else(|| tag("leisure"))
            .or_else(|| tag("highway").filter(|value| ["bus_stop", "trailhead"].contains(value)))
            .or_else(|| tag("railway"))
            .or_else(|| tag("public_transport"))
            .or_else(|| tag("aeroway").filter(|value| *value == "aerodrome"))
            .or_else(|| historic_kind(tag("historic")))
            // A named bridge is a place of its own, with a pin.
            .or_else(|| {
                (tag("man_made") == Some("bridge") || tag("building") == Some("bridge"))
                    .then_some("bridge")
            })
            .or_else(|| {
                tag("building")
                    .filter(|value| *value != "no")
                    .map(|_| "building")
            })
            // Towns and the like, when they have a Wikidata item to tell them apart.
            .or_else(|| {
                tag("place")
                    .filter(|value| LOCALITY_KINDS.contains(value) && tag("wikidata").is_some())
            })
    }?;
    (kind != "no").then(|| kind.to_owned())
}

fn historic_kind(value: Option<&str>) -> Option<&str> {
    match value {
        None | Some("no") => None,
        Some(value) if HISTORIC_KINDS.contains(&value) => Some(value),
        Some(_) => Some("historic"),
    }
}

/// The most recent date someone confirmed the place in person, from `check_date` and its
/// older spellings.
pub fn check_date(tags: &BTreeMap<String, String>) -> Option<String> {
    [
        "check_date",
        "check_date:opening_hours",
        "survey:date",
        "survey_date",
    ]
    .iter()
    .filter_map(|key| tags.get(*key))
    .flat_map(|value| value.split(';'))
    .map(str::trim)
    .filter(|value| is_date(value))
    .max()
    .map(str::to_owned)
}

/// `YYYY-MM` or `YYYY-MM-DD` with a real month and a day from 01 to 31.
pub(crate) fn is_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    let digits = |range: std::ops::Range<usize>| {
        bytes
            .get(range)
            .is_some_and(|part| part.iter().all(u8::is_ascii_digit))
    };
    let number =
        |range: std::ops::Range<usize>| value.get(range).and_then(|part| part.parse::<u32>().ok());
    if !(digits(0..4) && bytes.get(4) == Some(&b'-') && digits(5..7)) {
        return false;
    }
    if !number(5..7).is_some_and(|month| (1..=12).contains(&month)) {
        return false;
    }
    match bytes.len() {
        7 => true,
        10 => {
            bytes[7] == b'-'
                && digits(8..10)
                && number(8..10).is_some_and(|day| (1..=31).contains(&day))
        }
        _ => false,
    }
}

/// The English name where there is one, otherwise the name.
pub fn display_name(tags: &BTreeMap<String, String>) -> Option<String> {
    let tag = |key: &str| tags.get(key).filter(|value| !value.is_empty());
    tag("name:en").or_else(|| tag("name")).cloned()
}

/// Every other name an object goes by: its own-language name when the display name is the
/// English one, then short, alternative, local, official, old and other names.
pub fn aliases(tags: &BTreeMap<String, String>, name: &str) -> Vec<String> {
    let tag = |key: &str| {
        tags.get(key)
            .map(String::as_str)
            .filter(|value| !value.is_empty())
    };
    let mut aliases: Vec<String> = Vec::new();
    let candidates = std::iter::once(tag("name")).chain(
        OTHER_NAME_KEYS
            .iter()
            .flat_map(|key| [tag(&format!("{key}:en")), tag(key)]),
    );
    for value in candidates.flatten() {
        for alias in value.split(';').map(str::trim) {
            if !alias.is_empty() && alias != name && !aliases.iter().any(|seen| seen == alias) {
                aliases.push(alias.to_owned());
            }
        }
    }
    aliases
}

/// The tags whose value names the couriers or posts a place handles.
const COURIER_KEYS: [&str; 7] = [
    "post_office:service_provider",
    "post_office:brand",
    "post_office:parcel_from",
    "post_office:parcel_to",
    "post_office:parcel_pickup",
    "post_office:letter_from",
    "post_office:letter",
];

/// Values those tags take that name no one.
const NOT_COURIERS: [&str; 8] = [
    "yes", "no", "only", "limited", "none", "unknown", "some", "fixme",
];

/// The names listed in a tag's value.
fn courier_names<'a>(
    tags: &'a BTreeMap<String, String>,
    key: &str,
) -> impl Iterator<Item = &'a str> {
    tags.get(key)
        .into_iter()
        .flat_map(|value| value.split(';').map(str::trim))
        .filter(|name| !name.is_empty() && !NOT_COURIERS.contains(&name.to_lowercase().as_str()))
}

/// The couriers and posts whose parcels or letters a place handles, such as a shop that takes
/// in parcels, and what it does for each. They find the place in a search but aren't its names.
pub fn couriers(tags: &BTreeMap<String, String>) -> Vec<Courier> {
    let providers: Vec<&str> = ["post_office:service_provider", "post_office:brand"]
        .into_iter()
        .flat_map(|key| courier_names(tags, key))
        .collect();
    let mut couriers: Vec<Courier> = Vec::new();
    for key in COURIER_KEYS {
        let drop_off = key == "post_office:parcel_from";
        let pickup = matches!(key, "post_office:parcel_to" | "post_office:parcel_pickup");
        // `parcel_pickup=yes` is said of whoever the place's provider is.
        let of_providers = (drop_off || pickup)
            && tags
                .get(key)
                .is_some_and(|value| value.trim().eq_ignore_ascii_case("yes"));
        let named =
            courier_names(tags, key).chain(providers.iter().copied().filter(|_| of_providers));
        for name in named {
            let capitals = |name: &str| name.chars().filter(|c| c.is_uppercase()).count();
            let lower = name.to_lowercase();
            if let Some(courier) = couriers
                .iter_mut()
                .find(|courier| courier.name.to_lowercase() == lower)
            {
                // The spelling with capitals is the courier's own.
                if capitals(name) > capitals(&courier.name) {
                    name.clone_into(&mut courier.name);
                }
                courier.drop_off |= drop_off;
                courier.pickup |= pickup;
            } else {
                couriers.push(Courier {
                    name: name.to_owned(),
                    drop_off,
                    pickup,
                });
            }
        }
    }
    couriers
}

/// The object's Wikidata item, when the tag holds a well-formed one.
pub fn wikidata(tags: &BTreeMap<String, String>) -> Option<String> {
    tags.get("wikidata")
        .filter(|value| {
            value.len() > 1
                && value.starts_with('Q')
                && value[1..].bytes().all(|byte| byte.is_ascii_digit())
        })
        .cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(tags: &[(&str, &str)]) -> Vec<(String, bool, bool)> {
        let tags: BTreeMap<String, String> = tags
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect();
        couriers(&tags)
            .into_iter()
            .map(|courier| (courier.name, courier.drop_off, courier.pickup))
            .collect()
    }

    fn courier(name: &str, drop_off: bool, pickup: bool) -> (String, bool, bool) {
        (name.to_owned(), drop_off, pickup)
    }

    #[test]
    fn couriers_are_read_once_in_the_spelling_with_capitals() {
        assert_eq!(
            read(&[
                ("post_office", "post_partner"),
                ("post_office:service_provider", "fedex;DHL"),
                ("post_office:parcel_from", "FedEx; Purolator;DHL"),
                ("post_office:letter_from", "yes"),
                ("post_office:parcel_to", "no"),
                ("post_office:brand", "Canada Post"),
            ]),
            [
                courier("FedEx", true, false),
                courier("DHL", true, false),
                courier("Canada Post", false, false),
                courier("Purolator", true, false),
            ]
        );
    }

    /// A shop that takes in one courier's parcels, with no `amenity=post_office`.
    #[test]
    fn a_shop_that_takes_in_parcels_names_its_courier_once() {
        assert_eq!(
            read(&[
                ("shop", "convenience"),
                ("brand", "Corner Market"),
                ("post_office", "post_partner"),
                ("post_office:parcel_from", "FedEx"),
                ("post_office:parcel_pickup", "FedEx"),
                ("post_office:service_provider", "FedEx"),
            ]),
            [courier("FedEx", true, true)]
        );
    }

    #[test]
    fn yes_speaks_of_the_provider_and_no_of_no_one() {
        assert_eq!(
            read(&[
                ("post_office:service_provider", "DHL"),
                ("post_office:parcel_pickup", "yes"),
                ("post_office:parcel_from", "no"),
            ]),
            [courier("DHL", false, true)]
        );
        assert!(read(&[("post_office:parcel_from", "yes")]).is_empty());
    }
}
