//! One place record, made from an OpenStreetMap object by the rules of the web app's place
//! catalog (`scripts/prepare-places.mjs`), so the server and today's catalog agree.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use wayline_places::tags::{address, check_date, religion, street_names};
pub(crate) use wayline_places::tags::{aliases, display_name, place_kind, wikidata};

use crate::{
    geometry::{Point, Shape, label_point, polygons_double_area},
    osm::Feature,
};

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

        let has_street = tag("addr:housenumber").is_some() || street_names(tags).next().is_some();

        let aliases = aliases(tags, &name);

        let wikidata = wikidata(tags);

        Some(Self {
            id: format!("osm:{}:{}", feature.kind.as_str(), feature.id),
            religion: religion(tags, &kind),
            is_shop: tag("shop")
                .is_some_and(|shop| !["no", "vacant", "disused", "abandoned"].contains(&shop)),
            name,
            kind,
            point,
            area_m2,
            address: address(tags),
            street: has_street
                .then(|| street_names(tags).next().map(str::to_owned))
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
    fn a_street_with_two_names_shows_the_first() {
        let place = Place::from_feature(&feature(&[
            ("name", "Corner Café"),
            ("amenity", "cafe"),
            ("addr:housenumber", "118"),
            ("addr:street", "8 Avenue SW; Stephen Avenue"),
        ]))
        .expect("a place");
        assert_eq!(place.address.as_deref(), Some("118 8 Avenue SW"));
        assert_eq!(place.street.as_deref(), Some("8 Avenue SW"));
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
