//! Crosswalks and the sidewalks noted only on their road: what OpenStreetMap says about each,
//! and where its line runs.

use std::collections::BTreeMap;

use super::{EARTH_CIRCUMFERENCE, Road};

/// What is painted on a crosswalk, as `OpenStreetMap` tells it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Style {
    /// How exact the tag behind the answer is. When a way and its node disagree, the higher wins.
    pub exactness: u8,
    /// The `style` property: a pattern, `marked`, `unknown` or `none`.
    pub name: &'static str,
}

impl Style {
    const UNKNOWN: Self = Self {
        exactness: 0,
        name: "unknown",
    };

    /// A bike crossing (`cycleway=crossing`).
    pub const CYCLE: Self = Self {
        exactness: 6,
        name: "cycle",
    };

    fn new(exactness: u8, name: &'static str) -> Self {
        Self { exactness, name }
    }

    /// The more exact of two, the first when they are equally exact.
    #[must_use]
    pub fn or_more_exact(self, other: Self) -> Self {
        if other.exactness > self.exactness {
            other
        } else {
            self
        }
    }

    /// Whether nothing is painted.
    pub fn unmarked(self) -> bool {
        self.name == "none"
    }
}

/// What one way's or node's tags say: `crossing:markings` first, then the older `crossing_ref`
/// and `crossing`.
pub fn crossing_style<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> Style {
    // Several patterns are separated by `;`, and a variant follows a `:`, as `ladder:skewed`.
    let patterns = tag("crossing:markings").map(|value| {
        value
            .split(';')
            .map(|part| part.split(':').next().unwrap_or_default().trim())
    });
    let mut said = Style::UNKNOWN;
    for pattern in patterns.into_iter().flatten() {
        let found = match pattern {
            "zebra" => Style::new(5, "zebra"),
            "lines" => Style::new(5, "lines"),
            "ladder" => Style::new(5, "ladder"),
            "dashes" => Style::new(5, "dashes"),
            "dots" => Style::new(5, "dots"),
            "surface" => Style::new(5, "surface"),
            "no" => Style::new(4, "none"),
            "" => continue,
            // `yes`, and patterns the map has no drawing for.
            _ => Style::new(2, "marked"),
        };
        said = said.or_more_exact(found);
    }
    let crossing = tag("crossing");
    if tag("crossing_ref") == Some("zebra") || crossing == Some("zebra") {
        said = said.or_more_exact(Style::new(3, "zebra"));
    }
    match crossing {
        Some("marked" | "uncontrolled") => said.or_more_exact(Style::new(1, "marked")),
        Some("unmarked") => said.or_more_exact(Style::new(1, "none")),
        _ => said,
    }
}

/// Which sides of a road, left and right in the way's direction, have a sidewalk that only the
/// road's own tags note. `separate` means it is mapped as its own way.
pub fn sidewalk_sides(tags: &BTreeMap<String, String>) -> [bool; 2] {
    let get = |key: &str| tags.get(key).map(String::as_str);
    ["left", "right"].map(
        |side| match get(&format!("sidewalk:{side}")).or(get("sidewalk:both")) {
            Some(value) => value == "yes",
            None => get("sidewalk").is_some_and(|value| value == "both" || value == side),
        },
    )
}

fn is_on_street_bike_lane(value: &str) -> bool {
    matches!(value, "lane" | "track" | "opposite_lane" | "opposite_track")
}

/// Which sides of a road, left and right in the way's direction, have an on-street bike lane
/// (`cycleway=*` / `cycleway:left=*` / `cycleway:right=*` / `cycleway:both=*`). `separate` means
/// it is mapped as its own way.
pub fn bike_lane_sides(tags: &BTreeMap<String, String>, drives_left: bool) -> [bool; 2] {
    let get = |key: &str| tags.get(key).map(String::as_str);
    if get("cycleway:left").is_some()
        || get("cycleway:right").is_some()
        || get("cycleway:both").is_some()
    {
        return ["left", "right"].map(|side| {
            get(&format!("cycleway:{side}"))
                .or(get("cycleway:both"))
                .is_some_and(is_on_street_bike_lane)
        });
    }
    let Some(value) = get("cycleway") else {
        return [false, false];
    };
    let oneway = get("oneway");
    let reversed = oneway == Some("-1");
    let one_way = reversed
        || matches!(oneway, Some("yes" | "1" | "true"))
        || (get("highway") == Some("motorway") && oneway != Some("no"));
    match value {
        "lane" | "track" => {
            if !one_way {
                [true, true]
            } else if reversed {
                if drives_left {
                    [false, true]
                } else {
                    [true, false]
                }
            } else if drives_left {
                [true, false]
            } else {
                [false, true]
            }
        }
        "opposite_lane" | "opposite_track" => {
            if !one_way {
                [false, false]
            } else if reversed {
                if drives_left {
                    [true, false]
                } else {
                    [false, true]
                }
            } else if drives_left {
                [false, true]
            } else {
                [true, false]
            }
        }
        _ => [false, false],
    }
}

/// The colour a lane or path is painted, of those the map draws.
pub fn paint_colour(value: &str) -> Option<&'static str> {
    match value {
        "green" => Some("green"),
        "red" => Some("red"),
        "blue" => Some("blue"),
        _ => None,
    }
}

/// What a road's tags say is painted on the bike lane of one side, `left` or `right`: its colour,
/// and whether a buffer or a barrier keeps it apart from the traffic.
pub fn lane_paint(tags: &BTreeMap<String, String>, side: &str) -> (Option<&'static str>, bool) {
    let get = |suffix: &str| {
        [
            format!("cycleway:{side}:{suffix}"),
            format!("cycleway:both:{suffix}"),
            format!("cycleway:{suffix}"),
        ]
        .iter()
        .find_map(|key| tags.get(key))
        .map(String::as_str)
    };
    let colour = get("surface:colour").and_then(paint_colour);
    let apart = |value: &str| !matches!(value, "no" | "none" | "0");
    let buffered = get("buffer").is_some_and(apart) || get("separation").is_some_and(apart);
    (colour, buffered)
}

/// Whether the road has any `cycleway` tag that could produce an on-street bike lane on either
/// side of the road, regardless of driving side.
pub fn has_bike_lane_tag(tags: &BTreeMap<String, String>) -> bool {
    bike_lane_sides(tags, false) != [false, false] || bike_lane_sides(tags, true) != [false, false]
}

/// The width in metres the map draws a road at, from zoom 17 on, for every kind of way that
/// vehicles drive along. The widths of `roadWidth` in `src/map-detail.ts`.
pub fn road_width(highway: &str, lat: f64) -> Option<f64> {
    let pixels = match highway {
        // The map draws every slip road and ramp as wide as a side street.
        "motorway_link" | "trunk_link" | "primary_link" | "secondary_link" | "tertiary_link" => {
            Road::Local.pixels_18()
        }
        "service" | "busway" => 24.0,
        _ => Road::of(highway)?.pixels_18(),
    };
    Some(pixels * EARTH_CIRCUMFERENCE * lat.to_radians().cos() / (512.0 * f64::from(1_u32 << 18)))
}

pub(super) fn unit([x, y]: [f64; 2]) -> [f64; 2] {
    let length = x.hypot(y);
    if length == 0.0 {
        [0.0, 0.0]
    } else {
        [x / length, y / length]
    }
}

/// The part of `arm`, a path that starts at the origin, up to `reach` metres along it, carried
/// straight on when the path is shorter.
fn walk(arm: &[[f64; 2]], reach: f64) -> Vec<[f64; 2]> {
    let mut out = vec![[0.0, 0.0]];
    let mut left = reach;
    let mut heading = [0.0, 0.0];
    for point in arm.iter().skip(1) {
        let [x, y] = out[out.len() - 1];
        let step = [point[0] - x, point[1] - y];
        let length = step[0].hypot(step[1]);
        if length == 0.0 {
            continue;
        }
        heading = unit(step);
        if length >= left {
            break;
        }
        out.push(*point);
        left -= length;
    }
    let [x, y] = out[out.len() - 1];
    out.push([x + heading[0] * left, y + heading[1] * left]);
    out
}

/// A crosswalk's line from curb to curb, in metres around the node it shares with the road.
/// `along_road` is the road's direction there. `arms` are the mapped crossing's paths away from
/// the node; without any, the line goes straight across.
pub fn crosswalk_line(along_road: [f64; 2], width: f64, arms: &[Vec<[f64; 2]>]) -> Vec<[f64; 2]> {
    let road = unit(along_road);
    let first_step = |arm: &Vec<[f64; 2]>| {
        arm.iter()
            .find(|[x, y]| x.hypot(*y) > 0.0)
            .map(|point| unit(*point))
    };
    // A path that leaves the road at a slant is longer between the curbs, up to twice as long.
    let reach = |arm: &Vec<[f64; 2]>| {
        let [x, y] = first_step(arm).unwrap_or_default();
        width / 2.0 / (x * road[1] - y * road[0]).abs().max(0.5)
    };
    let mut usable = arms.iter().filter(|arm| first_step(arm).is_some());
    let Some(one) = usable.next() else {
        let across = [road[1] * width / 2.0, -road[0] * width / 2.0];
        return vec![[-across[0], -across[1]], across];
    };
    // The other side is the path that sets off most nearly the opposite way.
    let ahead = first_step(one).unwrap_or_default();
    let back = |arm: &Vec<[f64; 2]>| {
        let [x, y] = first_step(arm).unwrap_or_default();
        x * ahead[0] + y * ahead[1]
    };
    let other = usable.min_by(|a, b| back(a).total_cmp(&back(b)));
    let near = walk(one, reach(one));
    let far = match other.filter(|arm| back(arm) < 0.0) {
        Some(arm) => walk(arm, reach(arm)),
        // Mapped on one side of the road only: the other half carries straight on.
        None => vec![[0.0, 0.0], {
            let length = reach(one);
            [-ahead[0] * length, -ahead[1] * length]
        }],
    };
    far.into_iter()
        .rev()
        .chain(near.into_iter().skip(1))
        .collect()
}

/// A line moved `distance` metres to its left, or to its right when negative.
pub fn offset_line(line: &[[f64; 2]], distance: f64) -> Vec<[f64; 2]> {
    let normal = |a: [f64; 2], b: [f64; 2]| {
        let [x, y] = unit([b[0] - a[0], b[1] - a[1]]);
        [-y, x]
    };
    (0..line.len())
        .map(|i| {
            let before = (i > 0).then(|| normal(line[i - 1], line[i]));
            let after = (i + 1 < line.len()).then(|| normal(line[i], line[i + 1]));
            let a = before.or(after).unwrap_or_default();
            let b = after.or(before).unwrap_or_default();
            // Along the corner's bisector, far enough to stay `distance` from both sides, but no
            // more than twice that at a sharp one.
            let sum = [a[0] + b[0], a[1] + b[1]];
            let scale = distance / (1.0 + a[0] * b[0] + a[1] * b[1]).max(0.5);
            [line[i][0] + sum[0] * scale, line[i][1] + sum[1] * scale]
        })
        .collect()
}

/// What a path is made of, as the few looks the map draws, from an OpenStreetMap `surface` value.
/// Nothing for one that says too little, such as `paved`.
pub fn surface_look(surface: &str) -> Option<&'static str> {
    Some(match surface {
        "concrete" | "concrete:plates" | "concrete:lanes" => "concrete",
        "asphalt" | "chipseal" => "asphalt",
        "paving_stones"
        | "paving_stones:lanes"
        | "sett"
        | "cobblestone"
        | "unhewn_cobblestone"
        | "stone"
        | "tiles" => "stone",
        "brick" | "bricks" => "brick",
        "wood" | "boards" => "wood",
        "gravel" | "fine_gravel" | "compacted" | "pebblestone" | "unpaved" => "gravel",
        "ground" | "dirt" | "earth" | "mud" | "woodchips" => "earth",
        "sand" => "sand",
        "grass" | "grass_paver" => "grass",
        _ => return None,
    })
}

/// The look of a road's own sidewalk on one side, `left` or `right`.
pub fn sidewalk_surface(tags: &BTreeMap<String, String>, side: &str) -> Option<&'static str> {
    tags.get(&format!("sidewalk:{side}:surface"))
        .or_else(|| tags.get("sidewalk:both:surface"))
        .or_else(|| tags.get("sidewalk:surface"))
        .and_then(|surface| surface_look(surface))
        .filter(|look| *look != DEFAULT_SIDEWALK)
}

/// Sidewalks draw as concrete slabs unless told otherwise, so one of concrete has nothing to say.
pub const DEFAULT_SIDEWALK: &str = "concrete";
