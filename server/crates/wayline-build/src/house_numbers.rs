//! House numbers OpenStreetMap leaves out, worked out from the ones it has: along
//! `addr:interpolation` lines, and in short gaps on streets that are otherwise numbered evenly.
//!
//! It must never guess at a street whose numbering it can't see. Numbers go up by 2 for each
//! house in much of the world, but by 4, 10 or whatever fits the lot in many North American
//! cities, so a gap is filled only where the houses beside it show the step and there is room
//! for the missing houses.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};

use anyhow::Context as _;
use osmpbf::{Element, ElementReader};
use wayline_places::tags::street_names;
use wayline_search::ESTIMATED_ID;

use crate::{
    address::{Address, round7},
    geometry::Point,
};

/// Most numbers filled in between two houses of a line. A longer run is a mistake in the data.
const MOST_ON_A_LINE: usize = 200;
/// Longest stretch of a line between two numbered houses, in metres.
const LONGEST_LINE: f64 = 2_000.0;
/// Most houses missing in a gap that is filled without a line.
const MOST_IN_A_GAP: u32 = 4;
/// Farthest apart two houses are and still neighbours on a street, in metres.
const NEIGHBOURS_WITHIN: f64 = 250.0;
/// How the room in a gap may differ from the room its neighbours take.
const ROOM: std::ops::RangeInclusive<f64> = 0.6..=1.6;
/// A number already on the same street this close is the same house, in metres.
const SAME_HOUSE_WITHIN: f64 = 400.0;

const METRES_PER_DEGREE: f64 = 111_320.0;
const SCALE: f64 = 1e7;

/// One house number on a street, kept small as a country has millions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct House {
    street: u32,
    number: u32,
    lon: i32,
    lat: i32,
    city: u32,
    /// A plain number, such as `14`. Others, such as `14a` or `37-12`, only say that the
    /// number is taken.
    plain: bool,
}

impl House {
    fn point(self) -> Point {
        [f64::from(self.lon) / SCALE, f64::from(self.lat) / SCALE]
    }
}

/// Words given a number, so each is kept once.
#[derive(Debug, Default)]
struct Words {
    numbers: HashMap<String, u32>,
    words: Vec<String>,
}

impl Words {
    fn number(&mut self, word: &str) -> u32 {
        if let Some(&number) = self.numbers.get(word) {
            return number;
        }
        let number = u32::try_from(self.words.len()).unwrap_or(u32::MAX);
        self.numbers.insert(word.to_owned(), number);
        self.words.push(word.to_owned());
        number
    }

    fn word(&self, number: u32) -> String {
        self.words[number as usize].clone()
    }
}

/// The numbered houses of the extract, and what is missing between them.
#[derive(Debug, Default)]
pub struct HouseNumbers {
    houses: Vec<House>,
    words: Words,
    sorted: bool,
}

impl HouseNumbers {
    /// Remembers an address that OpenStreetMap has. Houses numbered by a hamlet or block
    /// instead of a street don't follow one another along anything, so they are left out.
    pub fn add(&mut self, address: &Address) {
        if address.street.is_empty() {
            return;
        }
        let city = address.city.as_deref().unwrap_or_default();
        let plain = plain_number(&address.house_number);
        let taken = plain.map_or_else(|| numbers_in(&address.house_number), |number| vec![number]);
        for number in taken {
            self.push(
                &address.street,
                city,
                number,
                address.point,
                plain.is_some(),
            );
        }
    }

    fn push(&mut self, street: &str, city: &str, number: u32, point: Point, plain: bool) {
        let [lon, lat] = point.map(|degrees| {
            #[expect(
                clippy::cast_possible_truncation,
                reason = "180 degrees at this scale fits, and a cast stops at the ends"
            )]
            let scaled = (degrees * SCALE).round() as i32;
            scaled
        });
        let house = House {
            street: self.words.number(street.trim()),
            number,
            lon,
            lat,
            city: self.words.number(city.trim()),
            plain,
        };
        self.houses.push(house);
        self.sorted = false;
    }

    fn push_id(&mut self, street: u32, city: u32, number: u32, point: Point, plain: bool) {
        let [lon, lat] = point.map(|degrees| {
            #[expect(
                clippy::cast_possible_truncation,
                reason = "180 degrees at this scale fits, and a cast stops at the ends"
            )]
            let scaled = (degrees * SCALE).round() as i32;
            scaled
        });
        self.houses.push(House {
            street,
            number,
            lon,
            lat,
            city,
            plain,
        });
        self.sorted = false;
    }

    fn sort(&mut self) {
        if !self.sorted {
            self.houses.sort_unstable();
            self.sorted = true;
        }
    }

    /// The houses with a number from `first` to `last` within a sorted street slice.
    fn numbered_in(houses: &[House], first: u32, last: u32) -> &[House] {
        let from = houses.partition_point(|house| house.number < first);
        let to = houses[from..].partition_point(|house| house.number <= last) + from;
        &houses[from..to]
    }

    /// The houses with a number from `first` to `last` on a street.
    fn numbered(&self, street: u32, first: u32, last: u32) -> &[House] {
        let from = self
            .houses
            .partition_point(|house| (house.street, house.number) < (street, first));
        let to = self.houses[from..]
            .partition_point(|house| (house.street, house.number) <= (street, last))
            + from;
        &self.houses[from..to]
    }

    /// The house of that number on the street nearest to a point, within `reach` metres.
    fn nearest_in(houses: &[House], number: u32, point: Point, reach: f64) -> Option<(House, f64)> {
        Self::numbered_in(houses, number, number)
            .iter()
            .map(|&house| (house, metres(house.point(), point)))
            .filter(|&(_, distance)| distance <= reach)
            .min_by(|a, b| a.1.total_cmp(&b.1))
    }

    /// The house of that number on the street nearest to a point, within `reach` metres.
    fn nearest(&self, street: u32, number: u32, point: Point, reach: f64) -> Option<(House, f64)> {
        self.numbered(street, number, number)
            .iter()
            .map(|&house| (house, metres(house.point(), point)))
            .filter(|&(_, distance)| distance <= reach)
            .min_by(|a, b| a.1.total_cmp(&b.1))
    }

    /// The numbers along the extract's `addr:interpolation` lines, then those in short gaps.
    /// Everything OpenStreetMap has must be added first.
    pub fn missing(mut self, extract: &Path) -> anyhow::Result<Vec<Address>> {
        self.sort();
        let mut found = Vec::new();
        let mut on_lines: Vec<(u32, u32, Point)> = Vec::new();
        let empty_city = self.words.number("");
        for line in read_lines(extract)? {
            let street = self.words.number(&line.street);
            let city = line.city.as_deref().unwrap_or_default();
            for (number, point) in line.numbers() {
                if self
                    .nearest(street, number, point, SAME_HOUSE_WITHIN)
                    .is_none()
                {
                    found.push(estimate(&line.street, city, number, point));
                    on_lines.push((street, number, point));
                }
            }
        }
        // A gap that a line already fills is no gap.
        for (street, number, point) in on_lines {
            self.push_id(street, empty_city, number, point, false);
        }
        self.sort();
        found.extend(self.gaps());
        let mut seen = HashSet::with_capacity(found.len());
        found.retain(|address| seen.insert(address.id.clone()));
        Ok(found)
    }

    fn gaps(&self) -> Vec<Address> {
        let mut found = Vec::new();
        for street_houses in self.houses.chunk_by(|a, b| a.street == b.street) {
            for &house in street_houses {
                if house.plain {
                    self.fill_after(street_houses, house, &mut found);
                }
            }
        }
        found
    }

    /// Fills the gap between a house and the next one on its side of the street.
    fn fill_after(&self, street_houses: &[House], house: House, found: &mut Vec<Address>) {
        let House { street, number, .. } = house;
        let here = house.point();
        // The lowest number nearby on the same side: the next house along.
        let Some((missing, (next, gap))) = (0..=MOST_IN_A_GAP).find_map(|missing| {
            let next = number.checked_add(2 * (missing + 1))?;
            Some((
                missing,
                Self::nearest_in(street_houses, next, here, NEIGHBOURS_WITHIN)?,
            ))
        }) else {
            return;
        };
        if missing == 0 || !next.plain {
            return;
        }
        // The street's own step: the houses just before and just after the gap.
        let before = number
            .checked_sub(2)
            .and_then(|before| Self::nearest_in(street_houses, before, here, NEIGHBOURS_WITHIN));
        let after = next.number.checked_add(2).and_then(|after| {
            Self::nearest_in(street_houses, after, next.point(), NEIGHBOURS_WITHIN)
        });
        let steps: Vec<f64> = [before, after]
            .into_iter()
            .flatten()
            .filter(|(neighbour, _)| neighbour.plain)
            .map(|(_, distance)| distance)
            .collect();
        if steps.is_empty() {
            return;
        }
        let count = u32::try_from(steps.len()).unwrap_or(u32::MAX);
        let step = steps.iter().sum::<f64>() / f64::from(count);
        if step < 1.0 || !ROOM.contains(&(gap / (step * f64::from(missing + 1)))) {
            return;
        }
        let there = next.point();
        let city = if house.city == next.city {
            self.words.word(house.city)
        } else {
            String::new()
        };
        for place in 1..=missing {
            let part = f64::from(place) / f64::from(missing + 1);
            found.push(estimate(
                &self.words.word(street),
                &city,
                number + 2 * place,
                between(here, there, part),
            ));
        }
    }
}

fn estimate(street: &str, city: &str, number: u32, point: Point) -> Address {
    let point = point.map(round7);
    let [lon, lat] = point;
    Address {
        id: format!("{ESTIMATED_ID}{number}:{lat:.7},{lon:.7}"),
        house_number: number.to_string(),
        street: street.to_owned(),
        other_streets: Vec::new(),
        place: None,
        unit: None,
        postcode: None,
        city: (!city.is_empty()).then(|| city.to_owned()),
        point,
    }
}

/// `14`, and nothing else.
fn plain_number(text: &str) -> Option<u32> {
    let text = text.trim();
    let digits = !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    digits
        .then(|| text.parse().ok())?
        .filter(|&number| number > 0)
}

/// Every number in text such as `14a`, `12-14` or `3;5`.
fn numbers_in(text: &str) -> Vec<u32> {
    text.split(|character: char| !character.is_ascii_digit())
        .filter_map(|part| part.parse().ok())
        .collect()
}

fn metres([lon, lat]: Point, [other_lon, other_lat]: Point) -> f64 {
    let east = (other_lon - lon) * ((lat + other_lat) / 2.0).to_radians().cos();
    east.hypot(other_lat - lat) * METRES_PER_DEGREE
}

fn between([lon, lat]: Point, [other_lon, other_lat]: Point, part: f64) -> Point {
    [
        lon + (other_lon - lon) * part,
        lat + (other_lat - lat) * part,
    ]
}

/// An `addr:interpolation` line: its corners, some of them numbered houses.
#[derive(Debug)]
struct Line {
    street: String,
    city: Option<String>,
    /// How much the number goes up by from one house to the next.
    step: u32,
    /// Where each corner is, with its house number.
    corners: Vec<(Point, Option<u32>)>,
}

impl Line {
    /// The numbers between each two numbered corners, spaced evenly along the line.
    fn numbers(&self) -> Vec<(u32, Point)> {
        let mut found = Vec::new();
        let mut start: Option<usize> = None;
        for (index, (_, number)) in self.corners.iter().enumerate() {
            if number.is_none() {
                continue;
            }
            if let Some(start) = start {
                self.between_corners(&self.corners[start..=index], &mut found);
            }
            start = Some(index);
        }
        found
    }

    fn between_corners(&self, part: &[(Point, Option<u32>)], found: &mut Vec<(u32, Point)>) {
        let (Some(&(_, Some(first))), Some(&(_, Some(last)))) = (part.first(), part.last()) else {
            return;
        };
        let (low, high) = (first.min(last), first.max(last));
        // Ends that don't fit the step, such as 3 to 10 on a line of odd numbers, say that one
        // of the three is wrong.
        if high - low <= self.step || !(high - low).is_multiple_of(self.step) {
            return;
        }
        let length: f64 = part
            .windows(2)
            .map(|pair| metres(pair[0].0, pair[1].0))
            .sum();
        let numbers = (low + self.step..high).step_by(self.step as usize);
        if length > LONGEST_LINE || numbers.len() > MOST_ON_A_LINE {
            return;
        }
        for number in numbers {
            let share = f64::from(number.abs_diff(first)) / f64::from(high - low);
            if let Some(point) = along(part, length * share) {
                found.push((number, point));
            }
        }
    }
}

/// The point that many metres along a line.
fn along(part: &[(Point, Option<u32>)], mut distance: f64) -> Option<Point> {
    for pair in part.windows(2) {
        let (from, to) = (pair[0].0, pair[1].0);
        let length = metres(from, to);
        if distance <= length && length > 0.0 {
            return Some(between(from, to, distance / length));
        }
        distance -= length;
    }
    part.last().map(|&(point, _)| point)
}

/// The step an `addr:interpolation` value means. `alphabetic` runs from 14a to 14d, which has
/// no numbers between.
fn step(value: &str) -> Option<u32> {
    match value.trim() {
        "even" | "odd" => Some(2),
        "all" => Some(1),
        number => plain_number(number),
    }
}

/// Reads the interpolation lines: first the lines themselves, then their corners.
fn read_lines(extract: &Path) -> anyhow::Result<Vec<Line>> {
    struct Read {
        tags: BTreeMap<String, String>,
        step: u32,
        refs: Vec<i64>,
    }
    let mut lines = Vec::new();
    ElementReader::from_path(extract)
        .with_context(|| format!("opening {}", extract.display()))?
        .for_each(|element| {
            let Element::Way(way) = element else {
                return;
            };
            let tag = |key: &str| way.tags().find(|&(name, _)| name == key).map(|(_, v)| v);
            let Some(step) = tag("addr:interpolation").and_then(step) else {
                return;
            };
            // Numbers set aside for houses that may not exist.
            if tag("addr:inclusion") == Some("potential") {
                return;
            }
            lines.push(Read {
                tags: address_tags(way.tags()),
                step,
                refs: way.refs().collect(),
            });
        })
        .context("reading the house number lines")?;
    if lines.is_empty() {
        return Ok(Vec::new());
    }

    let wanted: HashSet<i64> = lines.iter().flat_map(|line| &line.refs).copied().collect();
    let mut corners: HashMap<i64, (Point, BTreeMap<String, String>)> =
        HashMap::with_capacity(wanted.len());
    ElementReader::from_path(extract)
        .with_context(|| format!("opening {}", extract.display()))?
        .for_each(|element| match element {
            Element::Node(node) if wanted.contains(&node.id()) => {
                corners.insert(
                    node.id(),
                    ([node.lon(), node.lat()], address_tags(node.tags())),
                );
            }
            Element::DenseNode(node) if wanted.contains(&node.id()) => {
                corners.insert(
                    node.id(),
                    ([node.lon(), node.lat()], address_tags(node.tags())),
                );
            }
            _ => {}
        })
        .context("reading the corners of the house number lines")?;

    Ok(lines
        .into_iter()
        .filter_map(|line| {
            let read: Vec<_> = line
                .refs
                .iter()
                .map(|id| corners.get(id))
                .collect::<Option<_>>()?;
            // The street is on the houses, and in newer mapping on the line as well.
            let shared = |key: &str| {
                let mut values = read.iter().filter_map(|(_, tags)| tags.get(key));
                let first = line.tags.get(key).or_else(|| values.next())?;
                values.all(|value| value == first).then(|| first.clone())
            };
            Some(Line {
                street: street_names(&BTreeMap::from([(
                    "addr:street".to_owned(),
                    shared("addr:street")?,
                )]))
                .next()?
                .to_owned(),
                city: shared("addr:city"),
                step: line.step,
                corners: read
                    .iter()
                    .map(|(point, tags)| {
                        let number = tags.get("addr:housenumber");
                        (*point, number.and_then(|number| plain_number(number)))
                    })
                    .collect(),
            })
        })
        .collect())
}

fn address_tags<'a>(tags: impl Iterator<Item = (&'a str, &'a str)>) -> BTreeMap<String, String> {
    tags.filter(|(key, value)| {
        ["addr:housenumber", "addr:street", "addr:city"].contains(key) && !value.trim().is_empty()
    })
    .map(|(key, value)| (key.to_owned(), value.trim().to_owned()))
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn address(number: &str, street: &str, point: Point) -> Address {
        Address {
            id: format!("osm:node:{number}"),
            house_number: number.to_owned(),
            street: street.to_owned(),
            other_streets: Vec::new(),
            place: None,
            unit: None,
            postcode: None,
            city: None,
            point,
        }
    }

    /// Houses along a street, each with how many metres along it is.
    fn gaps(street: &str, lat: f64, houses: &[(&str, f64)]) -> Vec<String> {
        let mut numbers = HouseNumbers::default();
        for &(number, along) in houses {
            let lon = 2.0 + along / METRES_PER_DEGREE / lat.to_radians().cos();
            numbers.add(&address(number, street, [lon, lat]));
        }
        numbers.sort();
        numbers
            .gaps()
            .into_iter()
            .map(|address| address.house_number)
            .collect()
    }

    #[test]
    fn a_short_gap_with_room_for_the_houses_is_filled() {
        let street = [("8", 0.0), ("10", 15.0), ("16", 60.0), ("18", 75.0)];
        assert_eq!(gaps("Rua do Sol", 38.7, &street), ["12", "14"]);
        // The same street south of the equator, and far north.
        assert_eq!(gaps("Moi Avenue", -1.3, &street), ["12", "14"]);
        assert_eq!(gaps("Storgata", 69.6, &street), ["12", "14"]);
    }

    #[test]
    fn a_street_whose_step_is_unknown_is_left_alone() {
        // Every number goes up by 4, as on many North American streets.
        assert!(
            gaps(
                "8 Avenue",
                51.0,
                &[("804", 0.0), ("808", 15.0), ("812", 30.0), ("816", 45.0)]
            )
            .is_empty()
        );
        // Two houses alone say nothing about the ones between.
        assert!(gaps("Lane", 51.0, &[("2", 0.0), ("8", 60.0)]).is_empty());
    }

    #[test]
    fn a_gap_without_room_or_with_too_much_is_left_alone() {
        // 10 and 14 stand side by side, so there is no 12.
        assert!(gaps("Lane", 51.0, &[("8", 0.0), ("10", 15.0), ("14", 30.0)]).is_empty());
        // A park between them.
        assert!(gaps("Lane", 51.0, &[("8", 0.0), ("10", 15.0), ("14", 200.0)]).is_empty());
    }

    #[test]
    fn a_number_that_is_taken_another_way_is_not_missing() {
        for taken in ["12a", "12-14", "12;12b"] {
            assert!(
                gaps(
                    "Lane",
                    51.0,
                    &[("8", 0.0), ("10", 15.0), (taken, 30.0), ("14", 45.0)]
                )
                .is_empty(),
                "{taken}"
            );
        }
        // Block and house numbers, as in Queens.
        assert!(
            gaps(
                "74th Street",
                40.7,
                &[("37-10", 0.0), ("37-12", 15.0), ("37-18", 60.0)]
            )
            .is_empty()
        );
    }

    #[test]
    fn streets_of_the_same_name_far_apart_are_not_one_street() {
        let mut numbers = HouseNumbers::default();
        for (number, point) in [
            ("8", [2.0, 48.0]),
            ("10", [2.0002, 48.0]),
            ("14", [9.0, 50.0]),
            ("16", [9.0002, 50.0]),
        ] {
            numbers.add(&address(number, "Main Street", point));
        }
        numbers.sort();
        assert!(numbers.gaps().is_empty());
    }

    #[test]
    fn a_line_numbers_the_houses_evenly_along_its_length() {
        // East for 100 m, then north for 100 m, drawn from the high number to the low one.
        let hundred = 100.0 / METRES_PER_DEGREE;
        let line = Line {
            street: "Calle Mayor".to_owned(),
            city: None,
            step: 2,
            corners: vec![
                ([0.0, 0.0], Some(9)),
                ([hundred, 0.0], None),
                ([hundred, hundred], Some(1)),
            ],
        };
        let found = line.numbers();
        assert_eq!(
            found.iter().map(|&(number, _)| number).collect::<Vec<_>>(),
            [3, 5, 7]
        );
        let near = |point: Point, expected: Point| metres(point, expected) < 0.5;
        assert!(near(found[1].1, [hundred, 0.0]), "5 is at the corner");
        assert!(near(found[2].1, [hundred / 2.0, 0.0]), "7 is before it");
    }

    #[test]
    fn a_line_that_contradicts_itself_adds_nothing() {
        let line = |step, ends: [u32; 2]| Line {
            street: "Calle Mayor".to_owned(),
            city: None,
            step,
            corners: vec![([0.0, 0.0], Some(ends[0])), ([0.001, 0.0], Some(ends[1]))],
        };
        assert!(line(2, [3, 10]).numbers().is_empty());
        assert!(line(1, [1, 100_000]).numbers().is_empty());
        assert!(line(2, [4, 6]).numbers().is_empty());
        assert_eq!(line(1, [4, 7]).numbers().len(), 2);
        assert_eq!(step("alphabetic"), None);
    }
}
