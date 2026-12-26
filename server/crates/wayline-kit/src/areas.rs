//! The areas `[data] areas` can name: the list in `areas.toml`, and the lookup of a name in it.

use std::sync::LazyLock;

use serde::Deserialize;

/// One area sync can build.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Area {
    /// Its name as people write it.
    pub name: String,
    /// The name of the province or territory a city is in.
    pub within: Option<String>,
    /// The download it comes from: the path of the province's extract on
    /// download.geofabrik.de, without `-latest.osm.pbf`.
    pub path: String,
    /// The city's name in OpenStreetMap, to cut it out by its boundary. None for a whole
    /// province or territory.
    pub city: Option<String>,
}

#[derive(Deserialize)]
struct List {
    region: Vec<Region>,
}

#[derive(Deserialize)]
struct Region {
    name: String,
    path: String,
    #[serde(default)]
    cities: Vec<City>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum City {
    Plain(String),
    Named { name: String, osm: String },
}

static AREAS: LazyLock<Vec<Area>> = LazyLock::new(|| {
    #[allow(
        clippy::expect_used,
        reason = "the list is compiled in, and a test reads it"
    )]
    let list: List = toml::from_str(include_str!("../areas.toml")).expect("areas.toml is valid");
    let mut areas = Vec::new();
    for region in list.region {
        areas.push(Area {
            name: region.name.clone(),
            within: None,
            path: region.path.clone(),
            city: None,
        });
        for city in region.cities {
            let (name, osm) = match city {
                City::Plain(name) => (name.clone(), name),
                City::Named { name, osm } => (name, osm),
            };
            areas.push(Area {
                name,
                within: Some(region.name.clone()),
                path: region.path.clone(),
                city: Some(osm),
            });
        }
    }
    areas
});

/// Every area there is, each province, state or country followed by its cities.
pub fn all_areas() -> &'static [Area] {
    &AREAS
}

/// A name as it is compared: case, accents, punctuation and hyphens don't count.
fn plain(name: &str) -> String {
    let letters: String = name
        .chars()
        .flat_map(char::to_lowercase)
        .filter_map(|c| match c {
            'é' | 'è' | 'ê' => Some('e'),
            '-' | '_' => Some(' '),
            '.' | '\'' | '’' => None,
            other => Some(other),
        })
        .collect();
    letters.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The full name of an area, such as `Ontario/Toronto`, which only one area has.
fn qualified(area: &Area) -> String {
    match &area.within {
        Some(within) => format!("{within}/{}", area.name),
        None => area.name.clone(),
    }
}

/// How many single-letter changes turn `a` into `b`.
fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, from) in a.chars().enumerate() {
        let mut next = vec![i + 1];
        for (j, to) in b.iter().enumerate() {
            let change = row.get(j).map_or(0, |d| d + usize::from(from != *to));
            let remove = row.get(j + 1).map_or(0, |d| d + 1);
            let add = next.get(j).map_or(0, |d| d + 1);
            next.push(change.min(remove).min(add));
        }
        row = next;
    }
    row.last().copied().unwrap_or(0)
}

fn find_in<'a>(areas: &'a [Area], name: &str) -> Result<&'a Area, String> {
    let wanted = plain(name);
    let full = |area: &Area| plain(&qualified(area));
    let matches: Vec<&Area> = if wanted.contains('/') {
        areas.iter().filter(|area| full(area) == wanted).collect()
    } else {
        areas
            .iter()
            .filter(|area| plain(&area.name) == wanted)
            .collect()
    };
    match matches.as_slice() {
        [one] => Ok(one),
        [] => {
            let mut near: Vec<(usize, &str)> = areas
                .iter()
                .map(|area| (distance(&wanted, &plain(&area.name)), area.name.as_str()))
                .collect();
            near.sort_unstable();
            near.dedup_by_key(|(_, name)| *name);
            let names: Vec<&str> = near.iter().take(3).map(|(_, name)| *name).collect();
            Err(format!(
                "there is no area called \"{name}\"; the closest are {}",
                names.join(", ")
            ))
        }
        several => {
            let names: Vec<String> = several.iter().map(|area| qualified(area)).collect();
            Err(format!(
                "\"{name}\" could be {}; write the one you mean",
                names.join(" or ")
            ))
        }
    }
}

/// The area called `name`, or why none or more than one is: the closest names, or the full
/// names to choose between.
pub fn find_area(name: &str) -> Result<&'static Area, String> {
    find_in(all_areas(), name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_names_however_they_are_written() {
        for (written, name) in [
            ("alberta", "Alberta"),
            ("British-Columbia", "British Columbia"),
            (" st johns ", "St. John's"),
            ("montréal", "Montreal"),
            ("ontario/toronto", "Toronto"),
        ] {
            assert_eq!(find_area(written).expect(written).name, name);
        }
        let city = find_area("quebec city").expect("a city");
        assert_eq!(city.city.as_deref(), Some("Québec"));
        assert_eq!(city.path, find_area("Quebec").expect("a province").path);
    }

    #[test]
    fn every_name_in_the_list_finds_itself() {
        for area in all_areas() {
            assert_eq!(find_area(&qualified(area)), Ok(area));
        }
    }

    #[test]
    fn covers_north_america() {
        for (written, path) in [
            ("vermont", "north-america/us/vermont"),
            ("new york", "north-america/us/new-york"),
            (
                "district of columbia",
                "north-america/us/district-of-columbia",
            ),
            ("mexico", "north-america/mexico"),
            ("new mexico", "north-america/us/new-mexico"),
            ("panama", "central-america/panama"),
        ] {
            assert_eq!(find_area(written).expect(written).path, path);
        }
    }

    #[test]
    fn no_two_areas_share_a_download_unless_one_is_a_city_in_the_other() {
        let mut paths: Vec<&str> = all_areas()
            .iter()
            .filter(|area| area.city.is_none())
            .map(|area| area.path.as_str())
            .collect();
        let count = paths.len();
        paths.sort_unstable();
        paths.dedup();
        assert_eq!(paths.len(), count);
    }

    #[test]
    fn an_unknown_name_gets_the_closest() {
        let error = find_area("Albreta").expect_err("unknown");
        assert!(error.contains("closest are Alberta"), "{error}");
    }

    #[test]
    fn a_name_two_areas_have_asks_which() {
        let city = |within: &str| Area {
            name: "Springfield".into(),
            within: Some(within.into()),
            path: "p".into(),
            city: Some("Springfield".into()),
        };
        let areas = [city("North"), city("South")];
        let error = find_in(&areas, "springfield").expect_err("two");
        assert!(
            error.contains("North/Springfield or South/Springfield"),
            "{error}"
        );
        assert_eq!(find_in(&areas, "south/springfield"), Ok(&areas[1]));
    }
}
