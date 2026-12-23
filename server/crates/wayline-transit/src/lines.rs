//! Kinds of transit service, contrast-checked line colours, platform labels and station line
//! grouping, ported from `src/transit-lines.ts`.

use std::cmp::Ordering;
use std::collections::BTreeMap;

use wayline_model::{
    Departure, DeparturePlatform, TransitLine, TransitLineColors, TransitLineGroup, TransitMode,
};

/// Kinds in the order a station page lists them: larger, less frequent services first.
pub const SERVICE_KIND_ORDER: [TransitMode; 8] = [
    TransitMode::Rail,
    TransitMode::Metro,
    TransitMode::LightRail,
    TransitMode::Bus,
    TransitMode::Ferry,
    TransitMode::Cable,
    TransitMode::Air,
    TransitMode::Other,
];

/// Returns the heading label, tab label and Lucide icon name for a kind of service.
pub const fn service_kind_labels(kind: TransitMode) -> (&'static str, &'static str, &'static str) {
    match kind {
        TransitMode::Rail => ("Trains", "Train", "train-front"),
        TransitMode::Metro => ("Metro and subway", "Metro", "train-front-tunnel"),
        TransitMode::LightRail => ("Light rail and trams", "Light rail", "tram-front"),
        TransitMode::Bus => ("Buses", "Bus", "bus-front"),
        TransitMode::Ferry => ("Ferries", "Ferry", "ship"),
        TransitMode::Cable => ("Cable cars and funiculars", "Cable car", "cable-car"),
        TransitMode::Air => ("Flights", "Flight", "plane"),
        TransitMode::Other => ("Other services", "Other", "route"),
    }
}

/// Maps a MOTIS mode string (and optional GTFS `route_type`) to a Wayline [`TransitMode`].
pub fn service_kind(mode: &str, route_type: Option<i32>) -> TransitMode {
    match mode.to_ascii_uppercase().as_str() {
        "RAIL" | "HIGHSPEED_RAIL" | "LONG_DISTANCE" | "NIGHT_RAIL" | "REGIONAL_FAST_RAIL"
        | "REGIONAL_RAIL" | "SUBURBAN" => TransitMode::Rail,
        "SUBWAY" | "METRO" => TransitMode::Metro,
        "TRAM" => TransitMode::LightRail,
        "BUS" | "COACH" => TransitMode::Bus,
        "FERRY" => TransitMode::Ferry,
        "FUNICULAR" | "AERIAL_LIFT" | "AREAL_LIFT" | "CABLE_CAR" => TransitMode::Cable,
        "AIRPLANE" => TransitMode::Air,
        _ => route_type
            .and_then(route_type_kind)
            .unwrap_or(TransitMode::Other),
    }
}

/// The MOTIS modes that make up a kind of service, for asking about that kind alone.
pub const fn motis_modes(kind: TransitMode) -> &'static str {
    match kind {
        TransitMode::Rail => {
            "HIGHSPEED_RAIL,LONG_DISTANCE,NIGHT_RAIL,REGIONAL_RAIL,REGIONAL_FAST_RAIL,SUBURBAN"
        }
        TransitMode::Metro => "SUBWAY",
        TransitMode::LightRail => "TRAM",
        TransitMode::Bus => "BUS,COACH",
        TransitMode::Ferry => "FERRY",
        TransitMode::Cable => "FUNICULAR,AERIAL_LIFT",
        TransitMode::Air => "AIRPLANE",
        TransitMode::Other => "OTHER",
    }
}

/// Whether a trip request may name this MOTIS mode: transit only, so a plan never turns into a
/// street route.
pub fn is_requestable_mode(mode: &str) -> bool {
    matches!(
        mode,
        "TRANSIT"
            | "TRAM"
            | "SUBWAY"
            | "FERRY"
            | "AIRPLANE"
            | "BUS"
            | "COACH"
            | "RAIL"
            | "HIGHSPEED_RAIL"
            | "LONG_DISTANCE"
            | "NIGHT_RAIL"
            | "REGIONAL_FAST_RAIL"
            | "REGIONAL_RAIL"
            | "SUBURBAN"
            | "FUNICULAR"
            | "AERIAL_LIFT"
            | "OTHER"
    )
}

/// Maps a basic or extended GTFS `route_type` to a [`TransitMode`].
fn route_type_kind(route_type: i32) -> Option<TransitMode> {
    match route_type {
        0 => Some(TransitMode::LightRail),
        1 | 12 => Some(TransitMode::Metro),
        2 => Some(TransitMode::Rail),
        3 | 11 => Some(TransitMode::Bus),
        4 => Some(TransitMode::Ferry),
        5..=7 => Some(TransitMode::Cable),
        100..=199 => Some(TransitMode::Rail),
        200..=299 | 700..=899 => Some(TransitMode::Bus),
        400..=499 => Some(TransitMode::Metro),
        900..=999 => Some(TransitMode::LightRail),
        1000 | 1200 => Some(TransitMode::Ferry),
        1100 => Some(TransitMode::Air),
        1300..=1499 => Some(TransitMode::Cable),
        _ => None,
    }
}

/// Whether a MOTIS leg mode represents a transit service (as opposed to walking/cycling/driving).
pub fn is_transit_mode(mode: &str) -> bool {
    !matches!(
        mode.to_ascii_uppercase().as_str(),
        "WALK"
            | "BIKE"
            | "BIKE_RENTAL"
            | "CAR"
            | "CAR_DROPOFF"
            | "CAR_PARKING"
            | "FLEX"
            | "HGV"
            | "ODM"
            | "RENTAL"
            | "RIDE_SHARING"
    )
}

/// Normalises `RRGGBB` or `#RRGGBB` to `#rrggbb`.
pub fn hex_color(value: Option<&str>) -> Option<String> {
    let trimmed = value?.trim();
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(format!("#{}", hex.to_ascii_lowercase()))
    } else {
        None
    }
}

fn channel_luminance(byte: u8) -> f64 {
    let v = f64::from(byte) / 255.0;
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

fn relative_luminance(hex: &str) -> f64 {
    let r = u8::from_str_radix(&hex[1..3], 16).unwrap_or(0);
    let g = u8::from_str_radix(&hex[3..5], 16).unwrap_or(0);
    let b = u8::from_str_radix(&hex[5..7], 16).unwrap_or(0);
    0.2126 * channel_luminance(r) + 0.7152 * channel_luminance(g) + 0.0722 * channel_luminance(b)
}

/// WCAG contrast ratio between two `#rrggbb` colours.
pub fn contrast_ratio(a: &str, b: &str) -> f64 {
    let (la, lb) = (relative_luminance(a), relative_luminance(b));
    let (light, dark) = if la >= lb { (la, lb) } else { (lb, la) };
    (light + 0.05) / (dark + 0.05)
}

/// Returns contrast-checked badge colours from feed `route_color` and `route_text_color`.
pub fn line_colors(
    route_color: Option<&str>,
    route_text_color: Option<&str>,
) -> Option<TransitLineColors> {
    let background = hex_color(route_color)?;
    if let Some(given) = hex_color(route_text_color)
        && given != background
        && contrast_ratio(&background, &given) >= 4.5
    {
        return Some(TransitLineColors {
            background,
            text: given,
        });
    }
    let white = contrast_ratio(&background, "#ffffff");
    let black = contrast_ratio(&background, "#000000");
    let text = if white >= black { "#ffffff" } else { "#000000" }.to_owned();
    Some(TransitLineColors { background, text })
}

/// Formats a bare track as `"Platform 3"`, keeping names that already describe the kind
/// (`"Bay A"`, `"Track 2"`).
pub fn platform_label(track: Option<&str>) -> Option<String> {
    let value = track?.trim();
    if value.is_empty() {
        return None;
    }
    let mut chars = value.chars();
    let starts_with_word = matches!(
        (chars.next(), chars.next()),
        (Some(a), Some(b)) if a.is_alphabetic() && b.is_alphabetic()
    ) && value.contains(char::is_whitespace);
    if starts_with_word {
        Some(value.to_owned())
    } else {
        Some(format!("Platform {value}"))
    }
}

/// Builds a [`DeparturePlatform`] with `changed_from` when live data moved the platform.
pub fn departure_platform(
    track: Option<&str>,
    scheduled_track: Option<&str>,
) -> Option<DeparturePlatform> {
    let label = platform_label(track.or(scheduled_track))?;
    let changed_from = match (
        scheduled_track.map(str::trim).filter(|s| !s.is_empty()),
        track.map(str::trim).filter(|s| !s.is_empty()),
    ) {
        (Some(sched), Some(live)) if sched != live => platform_label(Some(sched)),
        _ => None,
    };
    Some(DeparturePlatform {
        label,
        changed_from,
    })
}

/// Resolves the best rider-facing line name.
pub fn line_name(
    route_short_name: &str,
    display_name: Option<&str>,
    route_long_name: Option<&str>,
) -> String {
    if !route_short_name.is_empty() {
        return route_short_name.to_owned();
    }
    if let Some(display) = display_name.filter(|s| !s.is_empty()) {
        return display.to_owned();
    }
    if let Some(long) = route_long_name.filter(|s| !s.is_empty()) {
        return long.to_owned();
    }
    String::new()
}

/// Groups upcoming departures by kind of service, deduplicating lines and sorting naturally.
pub fn group_station_lines(departures: &[Departure]) -> Vec<TransitLineGroup> {
    let mut groups: BTreeMap<TransitMode, BTreeMap<String, TransitLine>> = BTreeMap::new();
    for dep in departures {
        if dep.line_name.is_empty() {
            continue;
        }
        let agency = dep.agency_name.as_deref().unwrap_or("");
        let route_key = dep
            .route_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&dep.line_name);
        let key = format!("{agency}|{route_key}");
        groups
            .entry(dep.kind)
            .or_default()
            .entry(key.clone())
            .or_insert_with(|| TransitLine {
                key,
                name: dep.line_name.clone(),
                long_name: dep.route_long_name.clone().filter(|s| !s.is_empty()),
                agency_name: dep.agency_name.clone(),
                route_id: dep.route_id.clone(),
                colors: dep.colors.clone(),
            });
    }

    SERVICE_KIND_ORDER
        .iter()
        .copied()
        .filter_map(|kind| {
            let mut lines: Vec<TransitLine> = groups.remove(&kind)?.into_values().collect();
            lines.sort_by(|a, b| cmp_natural(&a.name, &b.name));
            let (label, tab_label, icon) = service_kind_labels(kind);
            Some(TransitLineGroup {
                kind,
                label: label.to_owned(),
                tab_label: tab_label.to_owned(),
                icon: icon.to_owned(),
                lines,
            })
        })
        .collect()
}

/// Case-insensitive natural sort so line `"2"` comes before `"10"`.
fn cmp_natural(a: &str, b: &str) -> Ordering {
    let (mut ai, mut bi) = (a.chars().peekable(), b.chars().peekable());
    while let (Some(&ac), Some(&bc)) = (ai.peek(), bi.peek()) {
        if ac.is_ascii_digit() && bc.is_ascii_digit() {
            let mut an = String::new();
            while let Some(&c) = ai.peek() {
                if c.is_ascii_digit() {
                    an.push(c);
                    ai.next();
                } else {
                    break;
                }
            }
            let mut bn = String::new();
            while let Some(&c) = bi.peek() {
                if c.is_ascii_digit() {
                    bn.push(c);
                    bi.next();
                } else {
                    break;
                }
            }
            let ord = an
                .parse::<u64>()
                .unwrap_or(0)
                .cmp(&bn.parse::<u64>().unwrap_or(0));
            if ord != Ordering::Equal {
                return ord;
            }
        } else {
            let ord = ac
                .to_lowercase()
                .to_string()
                .cmp(&bc.to_lowercase().to_string());
            if ord != Ordering::Equal {
                return ord;
            }
            ai.next();
            bi.next();
        }
    }
    a.len().cmp(&b.len())
}

#[cfg(test)]
mod tests {
    use wayline_model::{Departure, TransitMode};

    use super::{
        contrast_ratio, departure_platform, group_station_lines, line_colors, platform_label,
        service_kind,
    };

    #[test]
    fn maps_modes_and_extended_route_types() {
        assert_eq!(service_kind("REGIONAL_RAIL", None), TransitMode::Rail);
        assert_eq!(service_kind("SUBWAY", None), TransitMode::Metro);
        assert_eq!(service_kind("TRAM", None), TransitMode::LightRail);
        assert_eq!(service_kind("BUS", None), TransitMode::Bus);
        assert_eq!(service_kind("FERRY", None), TransitMode::Ferry);
        assert_eq!(service_kind("FUNICULAR", None), TransitMode::Cable);
        assert_eq!(service_kind("AIRPLANE", None), TransitMode::Air);
        assert_eq!(service_kind("UNKNOWN", Some(900)), TransitMode::LightRail);
        assert_eq!(service_kind("UNKNOWN", Some(700)), TransitMode::Bus);
        assert_eq!(service_kind("TRANSIT", Some(1)), TransitMode::Metro);
        assert_eq!(service_kind("TRANSIT", Some(1200)), TransitMode::Ferry);
        assert_eq!(service_kind("TRANSIT", Some(109)), TransitMode::Rail);
        assert_eq!(service_kind("UNKNOWN", None), TransitMode::Other);
    }

    #[test]
    fn enforces_wcag_contrast_on_line_colors() {
        let colors = line_colors(Some("0055aa"), Some("004488")).expect("valid bg");
        assert_eq!(colors.background, "#0055aa");
        assert_eq!(colors.text, "#ffffff");

        let keep = line_colors(Some("#0055aa"), Some("#ffffff")).expect("valid pair");
        assert_eq!(keep.text, "#ffffff");

        // Yellow with white text is unreadable, so the text turns black.
        let yellow = line_colors(Some("#FFD700"), Some("FFFFFF")).expect("valid bg");
        assert_eq!(yellow.text, "#000000");
        assert_eq!(line_colors(Some(""), None), None);
        assert_eq!(line_colors(Some("red"), None), None);
        for color in ["FF0000", "00FF00", "808080", "B52343", "00A0E0"] {
            let colors = line_colors(Some(color), Some(color)).expect("valid bg");
            assert!(
                contrast_ratio(&colors.background, &colors.text) >= 4.5,
                "{color}"
            );
        }
    }

    #[test]
    fn formats_platforms_and_changes() {
        assert_eq!(platform_label(Some("3")), Some("Platform 3".to_owned()));
        assert_eq!(platform_label(Some("Bay A")), Some("Bay A".to_owned()));
        assert_eq!(platform_label(Some(" 2A ")), Some("Platform 2A".to_owned()));
        assert_eq!(platform_label(Some("Voie 4")), Some("Voie 4".to_owned()));
        assert_eq!(platform_label(Some("")), None);
        let changed = departure_platform(Some("5"), Some("2")).expect("platform");
        assert_eq!(changed.label, "Platform 5");
        assert_eq!(changed.changed_from.as_deref(), Some("Platform 2"));
    }

    #[test]
    fn groups_and_sorts_lines_naturally() {
        let make = |kind, name: &str| Departure {
            kind,
            mode: "BUS".to_owned(),
            route_id: Some(name.to_owned()),
            route_type: None,
            direction_id: None,
            route_short_name: name.to_owned(),
            route_long_name: None,
            display_name: None,
            line_name: name.to_owned(),
            colors: None,
            agency_name: Some("Metro".to_owned()),
            headsign: "Centre".to_owned(),
            real_time: false,
            cancelled: false,
            trip_cancelled: false,
            trip_id: None,
            stop_id: None,
            stop_name: "Central".to_owned(),
            stop_code: None,
            departure: "2026-12-10T10:00:00Z".to_owned(),
            scheduled_departure: None,
            time_zone: None,
            platform: None,
        };
        let deps = vec![
            make(TransitMode::Bus, "10"),
            make(TransitMode::Bus, "2"),
            make(TransitMode::Rail, "RE1"),
            make(TransitMode::Bus, "2"),
        ];
        let groups = group_station_lines(&deps);
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].kind, TransitMode::Rail);
        assert_eq!(groups[1].kind, TransitMode::Bus);
        assert_eq!(
            groups[1]
                .lines
                .iter()
                .map(|l| l.name.as_str())
                .collect::<Vec<_>>(),
            vec!["2", "10"]
        );
    }
}
