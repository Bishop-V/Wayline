//! Railway tracks and what they stand on, for drawing them close in.

/// The usual distance between the rails, in millimetres.
const STANDARD_GAUGE: u32 = 1435;

/// A stretch of one track.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Track {
    /// `ground`, `embankment`, `cutting`, `bridge` or `tunnel`.
    pub stands: &'static str,
    /// A yard, siding, spur or crossover.
    pub service: bool,
    /// Between the rails, in millimetres.
    pub gauge: u32,
}

/// The track a way is, where it is one with a bed of its own. Trams and other tracks set into a
/// street have none.
pub fn track<'a>(tag: impl Fn(&str) -> Option<&'a str>) -> Option<Track> {
    let kind = tag("railway")?;
    if !matches!(kind, "rail" | "light_rail" | "subway" | "narrow_gauge")
        || tag("embedded") == Some("yes")
    {
        return None;
    }
    let is = |key: &str| tag(key).is_some_and(|value| value != "no");
    let stands = if is("tunnel") || is("covered") {
        "tunnel"
    } else if is("bridge") {
        "bridge"
    } else if is("embankment") {
        "embankment"
    } else if is("cutting") {
        "cutting"
    } else {
        "ground"
    };
    // Several gauges are listed with semicolons; the widest has the outer rail.
    let gauge = tag("gauge")
        .into_iter()
        .flat_map(|value| value.split(';'))
        .filter_map(|value| value.trim().parse().ok())
        .filter(|gauge| (300..=3000).contains(gauge))
        .max();
    Some(Track {
        stands,
        service: is("service"),
        gauge: gauge.unwrap_or(STANDARD_GAUGE),
    })
}
