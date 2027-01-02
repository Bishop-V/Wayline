//! Checking route and travel time requests, and turning them into Valhalla's request bodies.

use serde_json::{Map, Value, json};
use wayline_kit::{ApiProblem, covers};
use wayline_model::{
    DistanceUnits, IsochroneRequest, Problem, ProblemKind, RouteAvoid, RoutePreference,
    RouteRequest, StreetMode,
};

/// The most positions in one route: the start, up to 18 stops, and the destination.
pub const MAX_STOPS: usize = 20;
/// The most travel times in one isochrone request.
pub const MAX_CONTOURS: usize = 4;
/// The longest travel time for an area, in minutes.
pub const MAX_MINUTES: u32 = 120;

pub(crate) fn invalid(detail: impl Into<String>) -> ApiProblem {
    ApiProblem(Problem::of(ProblemKind::InvalidRequest).with_detail(detail))
}

/// Reads a JSON body, naming what is wrong with it without repeating the body.
pub(crate) fn parse<T: serde::de::DeserializeOwned>(
    body: &[u8],
    what: &str,
) -> Result<T, ApiProblem> {
    serde_json::from_slice(body).map_err(|error| {
        let message = error.to_string();
        let message = message.split(" at line ").next().unwrap_or_default();
        invalid(format!("The body isn't a valid {what}: {message}."))
    })
}

fn check_position(name: &str, [lon, lat]: [f64; 2]) -> Result<(), ApiProblem> {
    let valid = lon.is_finite()
        && lat.is_finite()
        && (-180.0..=180.0).contains(&lon)
        && (-90.0..=90.0).contains(&lat);
    if valid {
        Ok(())
    } else {
        Err(invalid(format!(
            "{name} must be [longitude, latitude], with longitude from -180 to 180 and latitude from -90 to 90."
        )))
    }
}

fn stop_name(index: usize, count: usize) -> String {
    match index {
        0 => "The start".to_owned(),
        _ if index + 1 == count => "The destination".to_owned(),
        _ => format!("Stop {index}"),
    }
}

fn outside(name: &str) -> ApiProblem {
    ApiProblem(
        Problem::of(ProblemKind::OutsideCoverage)
            .with_detail(format!("{name} is outside the area this server routes in.")),
    )
}

/// A BCP 47 language tag, loosely: letters, digits and hyphens, starting with a language.
pub(crate) fn valid_language(tag: &str) -> bool {
    let mut parts = tag.split('-');
    let first = parts.next().unwrap_or_default();
    tag.len() <= 35
        && (2..=3).contains(&first.len())
        && first.bytes().all(|byte| byte.is_ascii_alphabetic())
        && parts.all(|part| {
            (1..=8).contains(&part.len()) && part.bytes().all(|byte| byte.is_ascii_alphanumeric())
        })
}

pub(crate) fn costing(mode: StreetMode) -> &'static str {
    match mode {
        StreetMode::Drive => "auto",
        StreetMode::Bike => "bicycle",
        StreetMode::Walk => "pedestrian",
    }
}

/// Checks a route request against the limits and the module's area, and builds Valhalla's
/// `/route` body for it, in the OSRM shape with banner and voice instructions.
pub(crate) fn route_body(
    request: &RouteRequest,
    coverage: &[Vec<[f64; 2]>],
    default_language: &str,
) -> Result<Value, ApiProblem> {
    let count = request.stops.len();
    if !(2..=MAX_STOPS).contains(&count) {
        return Err(invalid(format!(
            "`stops` must hold from 2 to {MAX_STOPS} positions: the start, any stops, and the destination."
        )));
    }
    for (index, stop) in request.stops.iter().enumerate() {
        check_position(&stop_name(index, count), *stop)?;
    }
    if request.stops.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(invalid("Two stops in a row are the same place."));
    }
    for (index, stop) in request.stops.iter().enumerate() {
        if !covers(coverage, *stop) {
            return Err(outside(&stop_name(index, count)));
        }
    }
    if let Some(heading) = request.heading
        && !(heading.is_finite() && (0.0..=360.0).contains(&heading))
    {
        return Err(invalid("`heading` must be from 0 to 360 degrees."));
    }
    let language = match &request.language {
        Some(tag) if valid_language(tag) => tag.as_str(),
        Some(_) => return Err(invalid("`language` must be a BCP 47 tag such as `en-US`.")),
        None => default_language,
    };
    let options = costing_options(request)?;

    let locations: Vec<Value> = request
        .stops
        .iter()
        .enumerate()
        .map(|(index, [lon, lat])| {
            let mut location = json!({ "lat": lat, "lon": lon, "type": "break" });
            if index == 0
                && let Some(heading) = request.heading
            {
                let rounded = (heading.round() as u32) % 360;
                location["heading"] = json!(rounded);
                location["heading_tolerance"] = json!(45);
            }
            location
        })
        .collect();
    let key = costing(request.mode);
    let mut body = json!({
        "locations": locations,
        "costing": key,
        "costing_options": { key: options },
        "format": "osrm",
        "shape_format": "polyline6",
        "banner_instructions": true,
        "voice_instructions": true,
        "units": match request.units {
            DistanceUnits::Metric => "kilometers",
            DistanceUnits::Imperial => "miles",
        },
        "language": language,
    });
    // Valhalla offers alternatives only between two positions.
    if request.alternatives && count == 2 {
        body["alternates"] = json!(2);
    }
    Ok(body)
}

/// Checks a route request as [`route_body`] does, and builds Valhalla's `/optimized_route` body
/// for it: the same positions and costing, with no line, instructions or alternatives.
pub(crate) fn order_body(
    request: &RouteRequest,
    coverage: &[Vec<[f64; 2]>],
    default_language: &str,
) -> Result<Value, ApiProblem> {
    let mut body = route_body(request, coverage, default_language)?;
    if let Some(body) = body.as_object_mut() {
        for key in [
            "format",
            "shape_format",
            "banner_instructions",
            "voice_instructions",
            "alternates",
        ] {
            body.remove(key);
        }
        body.insert("directions_type".to_owned(), json!("none"));
    }
    Ok(body)
}

/// Asks for the speed limit along a driving route too, which guidance shows. Lanes come with the
/// banner instructions.
pub(crate) fn add_speed_limits(request: &RouteRequest, body: &mut Value) {
    if matches!(request.mode, StreetMode::Drive) {
        body["filters"] =
            json!({ "action": "include", "attributes": ["shape_attributes.speed_limit"] });
    }
}

/// Whether something to avoid is for this way of travelling.
pub(crate) fn applies(avoid: RouteAvoid, mode: StreetMode) -> bool {
    match avoid {
        RouteAvoid::Tolls | RouteAvoid::Highways | RouteAvoid::Ferries | RouteAvoid::Unpaved => {
            matches!(mode, StreetMode::Drive)
        }
        RouteAvoid::BusyRoads => matches!(mode, StreetMode::Bike),
        RouteAvoid::Stairs => matches!(mode, StreetMode::Walk),
    }
}

/// Whether the engine is told to leave unpaved roads out altogether.
pub(crate) fn leaves_out_unpaved(request: &RouteRequest) -> bool {
    request.avoid.contains(&RouteAvoid::Unpaved) && applies(RouteAvoid::Unpaved, request.mode)
}

/// Lets a driving request built by [`route_body`] use unpaved roads after all.
pub(crate) fn allow_unpaved(body: &mut Value) {
    if let Some(options) = body["costing_options"]["auto"].as_object_mut() {
        options.remove("exclude_unpaved");
    }
}

/// Leaves the roads at these positions out of a route altogether.
pub(crate) fn leave_out(body: &mut Value, positions: &[[f64; 2]]) {
    body["exclude_locations"] = positions
        .iter()
        .map(|[lon, lat]| json!({ "lat": lat, "lon": lon }))
        .collect();
}

/// How many seconds of extra walking a flight of stairs is worth avoiding: an hour, so stairs are
/// left only where the way round is no use to anyone.
const STAIRS_PENALTY_S: u32 = 3600;

/// Valhalla's setting for keeping away from something.
fn avoid_option(avoid: RouteAvoid) -> (String, Value) {
    let (key, value) = match avoid {
        RouteAvoid::Tolls => ("use_tolls", json!(0)),
        RouteAvoid::Highways => ("use_highways", json!(0)),
        RouteAvoid::Ferries => ("use_ferry", json!(0)),
        RouteAvoid::Unpaved => ("exclude_unpaved", json!(true)),
        RouteAvoid::BusyRoads => ("use_roads", json!(0)),
        RouteAvoid::Stairs => ("step_penalty", json!(STAIRS_PENALTY_S)),
    };
    (key.to_owned(), value)
}

fn costing_options(request: &RouteRequest) -> Result<Value, ApiProblem> {
    let mut options = Map::new();
    let preference = request.preference.unwrap_or(RoutePreference::Fastest);
    let wrong = |preference: &str, mode: &str| {
        Err(invalid(format!(
            "`{preference}` is a preference for {mode} only."
        )))
    };
    match (request.mode, preference) {
        (_, RoutePreference::Fastest) => {}
        (StreetMode::Drive, RoutePreference::Shortest) => {
            options.insert("shortest".to_owned(), json!(true));
        }
        (StreetMode::Bike, RoutePreference::FewerHills) => {}
        (StreetMode::Walk, RoutePreference::Accessible) => {
            options.insert("type".to_owned(), json!("wheelchair"));
        }
        (_, RoutePreference::Shortest) => return wrong("shortest", "driving"),
        (_, RoutePreference::FewerHills) => return wrong("fewer-hills", "cycling"),
        (_, RoutePreference::Accessible) => return wrong("accessible", "walking"),
    }
    let avoided = request
        .avoid
        .iter()
        .filter(|avoid| applies(**avoid, request.mode));
    options.extend(avoided.map(|avoid| avoid_option(*avoid)));
    match request.mode {
        StreetMode::Bike => {
            options.insert("bicycle_type".to_owned(), json!("hybrid"));
            let hills = if preference == RoutePreference::FewerHills {
                0.1
            } else {
                0.25
            };
            options.insert("use_hills".to_owned(), json!(hills));
        }
        StreetMode::Drive | StreetMode::Walk => {}
    }
    Ok(Value::Object(options))
}

/// Checks a travel time request and builds Valhalla's `/isochrone` body for it.
pub(crate) fn isochrone_body(
    request: &IsochroneRequest,
    coverage: &[Vec<[f64; 2]>],
) -> Result<Value, ApiProblem> {
    check_position("`center`", request.center)?;
    if request.minutes.is_empty() || request.minutes.len() > MAX_CONTOURS {
        return Err(invalid(format!(
            "`minutes` must hold from 1 to {MAX_CONTOURS} travel times."
        )));
    }
    if request
        .minutes
        .iter()
        .any(|minutes| !(1..=MAX_MINUTES).contains(minutes))
    {
        return Err(invalid(format!(
            "Each travel time in `minutes` must be from 1 to {MAX_MINUTES}."
        )));
    }
    if !covers(coverage, request.center) {
        return Err(outside("The starting place"));
    }
    let mut minutes = request.minutes.clone();
    minutes.sort_unstable();
    minutes.dedup();
    let [lon, lat] = request.center;
    Ok(json!({
        "locations": [{ "lat": lat, "lon": lon }],
        "costing": costing(request.mode),
        "contours": minutes.iter().map(|time| json!({ "time": time })).collect::<Vec<_>>(),
        "polygons": true,
        "denoise": 0.6,
        // Driving areas are large, so their outlines can be simplified further.
        "generalize": if request.mode == StreetMode::Drive { 120 } else { 30 },
    }))
}

#[cfg(test)]
mod tests {
    use super::{route_body, valid_language};
    use wayline_model::{DistanceUnits, RouteAvoid, RoutePreference, RouteRequest, StreetMode};

    fn request(mode: StreetMode) -> RouteRequest {
        RouteRequest {
            mode,
            stops: vec![[-9.1427, 38.7369], [-9.1393, 38.7223]],
            heading: None,
            preference: None,
            avoid: Vec::new(),
            alternatives: false,
            units: DistanceUnits::Metric,
            language: None,
        }
    }

    #[test]
    fn languages() {
        for good in ["en", "en-US", "pt-PT", "zh-Hant-TW", "sr-Latn"] {
            assert!(valid_language(good), "{good}");
        }
        for bad in [
            "",
            "e",
            "english-language-tag-far-too-long-really",
            "en_US",
            "en--US",
            "1a",
        ] {
            assert!(!valid_language(bad), "{bad}");
        }
    }

    #[test]
    fn driving_options() {
        let mut drive = request(StreetMode::Drive);
        drive.preference = Some(RoutePreference::Shortest);
        drive.avoid = vec![RouteAvoid::Tolls, RouteAvoid::Ferries];
        drive.units = DistanceUnits::Imperial;
        drive.heading = Some(87.6);
        drive.alternatives = true;
        let body = route_body(&drive, &[], "en-US").expect("valid");
        assert_eq!(body["costing"], "auto");
        assert_eq!(body["costing_options"]["auto"]["shortest"], true);
        assert_eq!(body["costing_options"]["auto"]["use_tolls"], 0);
        assert_eq!(body["costing_options"]["auto"]["use_ferry"], 0);
        assert!(
            body["costing_options"]["auto"]
                .get("use_highways")
                .is_none()
        );
        assert_eq!(body["units"], "miles");
        assert_eq!(body["alternates"], 2);
        assert_eq!(body["locations"][0]["heading"], 88);
        assert!(body["locations"][1].get("heading").is_none());
        assert_eq!(body["format"], "osrm");
        assert_eq!(body["shape_format"], "polyline6");
    }

    #[test]
    fn heading_360_normalizes_to_zero() {
        for (input, expected) in [(360.0, 0), (359.8, 0), (90.4, 90)] {
            let mut req = request(StreetMode::Drive);
            req.heading = Some(input);
            let body = route_body(&req, &[], "en-US").expect("valid");
            assert_eq!(body["locations"][0]["heading"], expected, "input {input}");
        }
    }

    #[test]
    fn cycling_and_walking_options() {
        let mut bike = request(StreetMode::Bike);
        bike.preference = Some(RoutePreference::FewerHills);
        bike.avoid = vec![RouteAvoid::Highways];
        let body = route_body(&bike, &[], "en-US").expect("valid");
        assert_eq!(body["costing_options"]["bicycle"]["use_hills"], 0.1);
        assert!(
            body["costing_options"]["bicycle"]
                .get("use_highways")
                .is_none()
        );

        let mut walk = request(StreetMode::Walk);
        walk.preference = Some(RoutePreference::Accessible);
        let body = route_body(&walk, &[], "pt-PT").expect("valid");
        assert_eq!(body["costing_options"]["pedestrian"]["type"], "wheelchair");
        assert_eq!(body["language"], "pt-PT");

        walk.preference = Some(RoutePreference::Shortest);
        assert!(route_body(&walk, &[], "en-US").is_err());
    }

    #[test]
    fn alternatives_only_between_two_positions() {
        let mut three = request(StreetMode::Walk);
        three.stops.push([-9.15, 38.71]);
        three.alternatives = true;
        let body = route_body(&three, &[], "en-US").expect("valid");
        assert!(body.get("alternates").is_none());
    }
}
