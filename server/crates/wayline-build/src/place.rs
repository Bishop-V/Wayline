//! One place record, made from an OpenStreetMap object by the rules of the web app's place
//! catalog (`scripts/prepare-places.mjs`), so the server and today's catalog agree.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::{
    geometry::{Point, Shape, label_point, polygons_double_area},
    osm::Feature,
};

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

/// Kinds whose area is recorded, so search can rank big parks and campuses above small ones.
pub const NAMED_AREA_KINDS: &[&str] = &[
    "park",
    "nature_reserve",
    "national_park",
    "garden",
    "dog_park",
    "aboriginal_lands",
    "college",
    "university",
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

/// A place, as the place store and the search index read it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    /// `osm:node:123`, `osm:way:45` or `osm:relation:6`.
    pub id: String,
    /// The English name where there is one, otherwise the name.
    pub name: String,
    /// What it is: a tag value such as `cafe`, `park` or `city`.
    pub kind: String,
    /// Longitude and latitude of its label point, to six decimals.
    pub point: Point,
    /// Area in square metres, for parks, reserves, campuses and Indigenous lands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub area_m2: Option<i64>,
    /// One line: house number, street, unit, city, province and postcode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    /// The street, when the place has a house number.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub street: Option<String>,
    /// The house number, when it has a street.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub house_number: Option<String>,
    /// Every other name it goes by.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    /// The religion, for a place of worship.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub religion: Option<String>,
    /// Whether it is a shop that's open for business.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_shop: bool,
    /// Whether it is a building or car park inside a college or university campus.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub campus: bool,
    /// The newest date someone confirmed it in person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check_date: Option<String>,
    /// The day it was last edited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_edited: Option<String>,
    /// Its Wikidata item.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wikidata: Option<String>,
    /// Every OpenStreetMap tag, so the place page can show details without a fresh read.
    pub tags: BTreeMap<String, String>,
}

impl Place {
    /// The place an object makes, or `None` for objects that aren't places.
    pub fn from_feature(feature: &Feature) -> Option<Self> {
        let tags = &feature.tags;
        let tag = |key: &str| {
            tags.get(key)
                .map(String::as_str)
                .filter(|value| !value.is_empty())
        };
        let name = display_name(tags)?;
        let kind = place_kind(tags)?;

        let [lon, lat] = label_point(&feature.shape)?;
        let point = [round6(lon), round6(lat)];

        let area_m2 = match &feature.shape {
            Shape::Polygons(polygons) if NAMED_AREA_KINDS.contains(&kind.as_str()) => {
                let square_degrees = polygons_double_area(polygons) / 2.0;
                let metres = 111_195.0_f64;
                Some(
                    (square_degrees * metres * metres * (point[1].to_radians()).cos()).round()
                        as i64,
                )
            }
            _ => None,
        };

        let street_line = [tag("addr:housenumber"), tag("addr:street")]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ");
        let first = match (street_line.is_empty(), tag("addr:unit")) {
            (false, Some(unit)) => format!("{street_line} #{unit}"),
            _ => street_line.clone(),
        };
        let region = [tag("addr:province"), tag("addr:postcode")]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ");
        let address = [
            first.as_str(),
            tag("addr:city").unwrap_or(""),
            region.as_str(),
        ]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(", ");
        let has_street = !street_line.is_empty();

        let aliases = aliases(tags, &name);

        let wikidata = wikidata(tags);

        Some(Self {
            id: format!("osm:{}:{}", feature.kind.as_str(), feature.id),
            religion: (kind == "place_of_worship")
                .then(|| tag("religion").map(str::to_owned))
                .flatten(),
            is_shop: tag("shop")
                .is_some_and(|shop| !["no", "vacant", "disused", "abandoned"].contains(&shop)),
            name,
            kind,
            point,
            area_m2,
            address: (!address.is_empty()).then_some(address),
            street: has_street
                .then(|| tag("addr:street").map(str::to_owned))
                .flatten(),
            house_number: has_street
                .then(|| tag("addr:housenumber").map(str::to_owned))
                .flatten(),
            aliases,
            campus: false,
            check_date: check_date(tags),
            last_edited: feature.timestamp.and_then(day_of),
            wikidata,
            tags: tags.clone(),
        })
    }
}

/// What kind of place the tags describe, in the same order of precedence as the web app.
pub(crate) fn place_kind(tags: &BTreeMap<String, String>) -> Option<String> {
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
fn check_date(tags: &BTreeMap<String, String>) -> Option<String> {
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
fn is_date(value: &str) -> bool {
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

/// `YYYY-MM-DD` of a time in milliseconds since 1970, in UTC.
fn day_of(milliseconds: i64) -> Option<String> {
    if milliseconds <= 0 {
        return None;
    }
    let days = milliseconds.div_euclid(86_400_000);
    // Howard Hinnant's days-to-civil algorithm.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

fn round6(value: f64) -> f64 {
    (value * 1_000_000.0).round() / 1_000_000.0
}

/// The English name where there is one, otherwise the name.
pub(crate) fn display_name(tags: &BTreeMap<String, String>) -> Option<String> {
    let tag = |key: &str| tags.get(key).filter(|value| !value.is_empty());
    tag("name:en").or_else(|| tag("name")).cloned()
}

/// Every other name an object goes by: its own-language name when the display name is the
/// English one, then short, alternative, local, official, old and other names.
pub(crate) fn aliases(tags: &BTreeMap<String, String>, name: &str) -> Vec<String> {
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

/// The object's Wikidata item, when the tag holds a well-formed one.
pub(crate) fn wikidata(tags: &BTreeMap<String, String>) -> Option<String> {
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
    use crate::osm::ObjectKind;

    fn feature(tags: &[(&str, &str)]) -> Feature {
        Feature {
            kind: ObjectKind::Node,
            id: 7,
            tags: tags
                .iter()
                .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
                .collect(),
            timestamp: Some(1_765_843_200_000),
            shape: Shape::Point([13.404_954_4, 52.520_008_1]),
        }
    }

    #[test]
    fn a_cafe_keeps_its_names_and_address() {
        let place = Place::from_feature(&feature(&[
            ("name", "Café Morgen"),
            ("name:en", "Morning Café"),
            ("alt_name", "Morgen;Café Morgen"),
            ("amenity", "cafe"),
            ("addr:housenumber", "12"),
            ("addr:street", "Lindenstraße"),
            ("addr:unit", "B"),
            ("addr:city", "Berlin"),
            ("addr:postcode", "10117"),
            ("wikidata", "Q123"),
        ]))
        .expect("a place");
        assert_eq!(place.id, "osm:node:7");
        assert_eq!(place.name, "Morning Café");
        assert_eq!(place.kind, "cafe");
        assert_eq!(place.point, [13.404_954, 52.520_008]);
        assert_eq!(place.aliases, vec!["Café Morgen", "Morgen"]);
        assert_eq!(
            place.address.as_deref(),
            Some("12 Lindenstraße #B, Berlin, 10117")
        );
        assert_eq!(place.street.as_deref(), Some("Lindenstraße"));
        assert_eq!(place.wikidata.as_deref(), Some("Q123"));
        assert_eq!(place.last_edited.as_deref(), Some("2025-12-16"));
    }

    #[test]
    fn kinds_follow_the_web_apps_order() {
        let kind_of = |tags: &[(&str, &str)]| {
            let mut tags = tags.to_vec();
            tags.push(("name", "A"));
            Place::from_feature(&feature(&tags)).map(|place| place.kind)
        };
        assert_eq!(
            kind_of(&[("shop", "bakery"), ("building", "yes")]).as_deref(),
            Some("bakery")
        );
        assert_eq!(
            kind_of(&[("historic", "wayside_cross")]).as_deref(),
            Some("historic")
        );
        assert_eq!(
            kind_of(&[("boundary", "protected_area"), ("protect_class", "24")]).as_deref(),
            Some("aboriginal_lands")
        );
        assert_eq!(
            kind_of(&[("place", "town"), ("wikidata", "Q1")]).as_deref(),
            Some("town")
        );
        assert_eq!(kind_of(&[("place", "town")]), None);
        assert_eq!(kind_of(&[("highway", "residential")]), None);
        assert_eq!(kind_of(&[("amenity", "no")]), None);
    }

    #[test]
    fn check_dates_take_the_newest_real_date() {
        let tags: BTreeMap<String, String> = [
            ("check_date", "2024-05-01;2025-13-01"),
            ("survey:date", "2025-02"),
        ]
        .iter()
        .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
        .collect();
        assert_eq!(check_date(&tags).as_deref(), Some("2025-02"));
    }

    #[test]
    fn days_are_counted_in_utc() {
        assert_eq!(day_of(0), None);
        assert_eq!(day_of(951_782_400_000).as_deref(), Some("2000-02-29"));
    }
}
