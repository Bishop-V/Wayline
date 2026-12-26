//! What a feed's GTFS timetable says about its trips, for the live vehicles that name one:
//! the line, the kind of service, where it is headed, when it starts and the way it takes.
//!
//! The timetables are the ones the last data sync gave the transit planner,
//! `<folder>/<feed>.zip`. A table is read once and kept until that file changes.

use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    time::SystemTime,
};

use anyhow::Context as _;
use jiff::{Timestamp, civil::Date, tz::TimeZone};
use serde::{Deserialize, de::DeserializeOwned};
use wayline_model::TransitMode;
use zip::ZipArchive;

/// The most of one table that is read, unpacked.
const TABLE_BYTES: u64 = 2 << 30;
/// A vehicle farther than this from its trip's way, in metres, isn't following it.
const OFF_ROUTE: f64 = 200.0;
/// How much farther than the nearest piece of a trip's way, in metres, another piece may be and
/// still be the one the vehicle is on: the two directions of one road are this close.
const SAME_ROAD: f64 = 20.0;

/// Which file a table came from, to tell when a sync has replaced it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Stamp {
    file: PathBuf,
    changed: Option<SystemTime>,
    bytes: u64,
}

impl Stamp {
    /// The file behind `path` as it is now, or nothing when there is none.
    pub(crate) fn of(path: &Path) -> Option<Self> {
        let file = path.canonicalize().ok()?;
        let about = file.metadata().ok()?;
        Some(Self {
            file,
            changed: about.modified().ok(),
            bytes: about.len(),
        })
    }
}

/// A line.
#[derive(Debug)]
pub(crate) struct Route {
    pub(crate) id: Box<str>,
    pub(crate) short_name: Box<str>,
    pub(crate) mode: TransitMode,
}

/// One trip.
#[derive(Debug)]
pub(crate) struct Trip {
    route: u32,
    pub(crate) headsign: Option<Box<str>>,
    shape: Option<u32>,
    /// The first departure and the last arrival, in seconds from the start of the service day.
    /// Past 86400 for a trip that runs after midnight.
    times: Option<(u32, u32)>,
}

/// One feed's trips.
#[derive(Debug)]
pub(crate) struct Timetable {
    zone: Option<TimeZone>,
    routes: Vec<Route>,
    route_index: HashMap<Box<str>, u32>,
    trips: HashMap<Box<str>, Trip>,
    /// Each shape's points as `[longitude, latitude]`.
    shapes: Vec<Vec<[f32; 2]>>,
}

#[derive(Deserialize)]
struct AgencyRow {
    agency_timezone: String,
}

#[derive(Deserialize)]
struct RouteRow {
    route_id: String,
    #[serde(default)]
    route_short_name: String,
    route_type: u16,
}

#[derive(Deserialize)]
struct TripRow {
    route_id: String,
    trip_id: String,
    #[serde(default)]
    trip_headsign: String,
    #[serde(default)]
    shape_id: String,
}

#[derive(Deserialize)]
struct StopTimeRow {
    trip_id: String,
    #[serde(default)]
    arrival_time: String,
    #[serde(default)]
    departure_time: String,
}

#[derive(Deserialize)]
struct ShapeRow {
    shape_id: String,
    shape_pt_lat: f32,
    shape_pt_lon: f32,
    shape_pt_sequence: u32,
}

/// Reads every row of one table that has the expected columns. A table the zip doesn't have
/// gives no rows.
fn rows<R: DeserializeOwned>(
    archive: &mut ZipArchive<File>,
    name: &str,
    mut each: impl FnMut(R),
) -> anyhow::Result<()> {
    let Some(index) = archive.index_for_name(name) else {
        return Ok(());
    };
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(archive.by_index(index)?.take(TABLE_BYTES));
    // Some agencies start their files with a byte order mark, which would hide the first column.
    let header: csv::StringRecord = reader
        .headers()
        .with_context(|| format!("reading {name}"))?
        .iter()
        .map(|column| column.trim_start_matches('\u{feff}'))
        .collect();
    let mut record = csv::StringRecord::new();
    while reader
        .read_record(&mut record)
        .with_context(|| format!("reading {name}"))?
    {
        if let Ok(row) = record.deserialize(Some(&header)) {
            each(row);
        }
    }
    Ok(())
}

/// `H:MM:SS` in seconds. Hours go past 23 for times after midnight.
pub(crate) fn seconds(time: &str) -> Option<u32> {
    let mut parts = time.split(':');
    let mut next = || parts.next()?.parse::<u32>().ok();
    let (hours, minutes, seconds) = (next()?, next()?, next()?);
    (hours < 100 && minutes < 60 && seconds < 60).then_some(hours * 3600 + minutes * 60 + seconds)
}

/// The kind of service a GTFS route type stands for, the plain and the extended ones.
fn mode(route_type: u16) -> TransitMode {
    match route_type {
        0 | 900..=999 => TransitMode::LightRail,
        1 | 12 | 400..=405 => TransitMode::Metro,
        2 | 100..=117 => TransitMode::Rail,
        3 | 11 | 200..=209 | 700..=716 | 800 => TransitMode::Bus,
        4 | 1000 | 1200 => TransitMode::Ferry,
        5..=7 | 1300..=1400 => TransitMode::Cable,
        1100 => TransitMode::Air,
        _ => TransitMode::Other,
    }
}

impl Timetable {
    /// Reads a GTFS zip.
    pub(crate) fn read(path: &Path) -> anyhow::Result<Self> {
        let mut archive = ZipArchive::new(File::open(path)?)?;
        let mut zone = None;
        rows(&mut archive, "agency.txt", |row: AgencyRow| {
            if zone.is_none() {
                zone = TimeZone::get(row.agency_timezone.trim()).ok();
            }
        })?;
        let mut routes = Vec::new();
        let mut route_index = HashMap::new();
        rows(&mut archive, "routes.txt", |row: RouteRow| {
            let id: Box<str> = row.route_id.into();
            route_index.insert(id.clone(), routes.len() as u32);
            routes.push(Route {
                id,
                short_name: row.route_short_name.into(),
                mode: mode(row.route_type),
            });
        })?;
        let mut trips = HashMap::new();
        let mut shape_index: HashMap<String, u32> = HashMap::new();
        rows(&mut archive, "trips.txt", |row: TripRow| {
            let Some(&route) = route_index.get(row.route_id.as_str()) else {
                return;
            };
            let shape = (!row.shape_id.is_empty()).then(|| {
                let next = shape_index.len() as u32;
                *shape_index.entry(row.shape_id).or_insert(next)
            });
            trips.insert(
                row.trip_id.into_boxed_str(),
                Trip {
                    route,
                    headsign: (!row.trip_headsign.is_empty()).then(|| row.trip_headsign.into()),
                    shape,
                    times: None,
                },
            );
        })?;
        rows(&mut archive, "stop_times.txt", |row: StopTimeRow| {
            let arrival = seconds(&row.arrival_time);
            let departure = seconds(&row.departure_time);
            let (Some(first), Some(last)) = (departure.or(arrival), arrival.or(departure)) else {
                return;
            };
            if let Some(trip) = trips.get_mut(row.trip_id.as_str()) {
                let (start, end) = trip.times.unwrap_or((first, last));
                trip.times = Some((start.min(first), end.max(last)));
            }
        })?;
        let mut points: Vec<Vec<(u32, [f32; 2])>> = vec![Vec::new(); shape_index.len()];
        rows(&mut archive, "shapes.txt", |row: ShapeRow| {
            if let Some(&shape) = shape_index.get(&row.shape_id) {
                points[shape as usize]
                    .push((row.shape_pt_sequence, [row.shape_pt_lon, row.shape_pt_lat]));
            }
        })?;
        let shapes = points
            .into_iter()
            .map(|mut shape| {
                shape.sort_by_key(|&(sequence, _)| sequence);
                shape.into_iter().map(|(_, point)| point).collect()
            })
            .collect();
        Ok(Self {
            zone,
            routes,
            route_index,
            trips,
            shapes,
        })
    }

    pub(crate) fn trip(&self, id: &str) -> Option<&Trip> {
        self.trips.get(id)
    }

    pub(crate) fn route_of(&self, trip: &Trip) -> &Route {
        &self.routes[trip.route as usize]
    }

    pub(crate) fn route(&self, id: &str) -> Option<&Route> {
        self.route_index
            .get(id)
            .map(|&index| &self.routes[index as usize])
    }

    /// The first route whose ID names the same line, for feeds with versioned route IDs.
    pub(crate) fn route_of_line<'a>(
        &'a self,
        line: &str,
        line_of: impl Fn(&'a str) -> &'a str,
    ) -> Option<&'a Route> {
        self.routes.iter().find(|route| line_of(&route.id) == line)
    }

    /// The service day and start time MOTIS puts in front of a trip's ID, as `YYYYMMDD` and
    /// `HH:MM`. The feed's own are used when it sends them. Otherwise the timetable says when
    /// the trip starts, and `seen`, when the vehicle was there, says on which day.
    pub(crate) fn start_of(
        &self,
        trip: &Trip,
        start_date: Option<&str>,
        start_time: Option<&str>,
        seen: i64,
    ) -> Option<(String, String)> {
        let time = start_time
            .and_then(seconds)
            .or_else(|| trip.times.map(|(start, _)| start))?;
        let date = match start_date {
            Some(date) => Date::strptime("%Y%m%d", date).ok()?,
            None => self.service_day(trip, seen)?,
        };
        Some((
            date.strftime("%Y%m%d").to_string(),
            format!("{:02}:{:02}", time / 3600, time / 60 % 60),
        ))
    }

    /// The service day whose run of the trip is nearest to `seen`. A trip after midnight
    /// belongs to the day before.
    fn service_day(&self, trip: &Trip, seen: i64) -> Option<Date> {
        let (start, end) = trip.times?;
        let zone = self.zone.as_ref()?;
        let today = Timestamp::from_second(seen)
            .ok()?
            .to_zoned_datetime(zone.clone())
            .date();
        let yesterday = today.yesterday().ok()?;
        [
            yesterday.yesterday().ok()?,
            yesterday,
            today,
            today.tomorrow().ok()?,
        ]
        .into_iter()
        .filter_map(|day| {
            // GTFS counts from twelve hours before noon, which stays right when clocks change.
            let noon = zone
                .to_ambiguous_timestamp(day.at(12, 0, 0, 0))
                .unambiguous()
                .ok()?
                .as_second();
            let from = noon - 12 * 3600 + i64::from(start);
            let to = noon - 12 * 3600 + i64::from(end);
            Some((
                (from - seen).max(seen - to).max(0),
                (from - seen).abs(),
                day,
            ))
        })
        .min()
        .map(|(_, _, day)| day)
    }

    /// The direction of the trip's way where the vehicle is, in degrees clockwise from north.
    /// Where the way runs back along itself, `moving`, the direction the vehicle has been
    /// going, says which of the pieces about equally near is the one it is on.
    pub(crate) fn heading_at(&self, trip: &Trip, at: [f64; 2], moving: Option<f32>) -> Option<f32> {
        let shape = &self.shapes[trip.shape? as usize];
        let pieces = || {
            shape
                .windows(2)
                .filter(|pair| pair[0] != pair[1])
                .map(|pair| {
                    let from = metres(at, pair[0].map(f64::from));
                    let to = metres(at, pair[1].map(f64::from));
                    let heading = degrees(to[0] - from[0], to[1] - from[1]);
                    (distance_to_segment(from, to), heading)
                })
                .filter(|&(distance, _)| distance <= OFF_ROUTE)
        };
        let nearest = pieces().min_by(|a, b| a.0.total_cmp(&b.0))?;
        let Some(moving) = moving else {
            return Some(nearest.1);
        };
        let agrees = |heading: f32| {
            let turn = (heading - moving).rem_euclid(360.0);
            turn.min(360.0 - turn) <= 90.0
        };
        if agrees(nearest.1) {
            return Some(nearest.1);
        }
        let other = pieces()
            .filter(|&(distance, heading)| distance <= nearest.0 + SAME_ROAD && agrees(heading))
            .min_by(|a, b| a.0.total_cmp(&b.0));
        Some(other.unwrap_or(nearest).1)
    }
}

/// Where `point` is from `from`, in metres east and north. Good over the short distances here.
pub(crate) fn metres(from: [f64; 2], point: [f64; 2]) -> [f64; 2] {
    let turn = (point[0] - from[0] + 540.0).rem_euclid(360.0) - 180.0;
    [
        turn * 111_320.0 * from[1].to_radians().cos(),
        (point[1] - from[1]) * 111_320.0,
    ]
}

/// The bearing of a move of `east` and `north` metres.
pub(crate) fn degrees(east: f64, north: f64) -> f32 {
    (east.atan2(north).to_degrees().rem_euclid(360.0).round() % 360.0) as f32
}

/// How far the origin is from the segment between `from` and `to`.
fn distance_to_segment(from: [f64; 2], to: [f64; 2]) -> f64 {
    let along = [to[0] - from[0], to[1] - from[1]];
    let length = along[0] * along[0] + along[1] * along[1];
    let part = if length > 0.0 {
        (-(from[0] * along[0] + from[1] * along[1]) / length).clamp(0.0, 1.0)
    } else {
        0.0
    };
    (from[0] + part * along[0]).hypot(from[1] + part * along[1])
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "test fixture assertions")]
mod tests {
    use super::*;

    #[test]
    fn the_move_picks_the_direction_where_the_way_doubles_back() {
        // East, back west along the same road, then north.
        let table = Timetable {
            zone: None,
            routes: Vec::new(),
            route_index: HashMap::new(),
            trips: HashMap::new(),
            shapes: vec![vec![
                [-123.14, 49.25],
                [-123.12, 49.25],
                [-123.14, 49.25],
                [-123.14, 49.27],
            ]],
        };
        let trip = Trip {
            route: 0,
            headsign: None,
            shape: Some(0),
            times: None,
        };
        let heading = |at, moving| table.heading_at(&trip, at, moving);
        let on_the_road = [-123.13, 49.25];
        assert_eq!(heading(on_the_road, None), Some(90.0));
        assert_eq!(heading(on_the_road, Some(80.0)), Some(90.0));
        assert_eq!(heading(on_the_road, Some(265.0)), Some(270.0));
        // Only one piece passes here, so the way's direction stands whatever the move says.
        assert_eq!(heading([-123.14, 49.26], Some(180.0)), Some(0.0));
    }

    #[test]
    fn a_run_after_midnight_belongs_to_the_day_before() {
        let trip = Trip {
            route: 0,
            headsign: None,
            shape: None,
            times: Some((seconds("24:30:00").unwrap(), seconds("25:10:00").unwrap())),
        };
        let table = Timetable {
            zone: Some(TimeZone::get("America/Vancouver").unwrap()),
            routes: Vec::new(),
            route_index: HashMap::new(),
            trips: HashMap::new(),
            shapes: Vec::new(),
        };
        // 00:45 on 10 March 2027 in Vancouver, then 23:55 the evening before, when the
        // vehicle already waits for its run.
        for seen in ["2027-03-10T08:45:00Z", "2027-03-10T07:55:00Z"] {
            let seen = seen.parse::<Timestamp>().unwrap().as_second();
            assert_eq!(
                table.start_of(&trip, None, None, seen),
                Some(("20270309".to_owned(), "24:30".to_owned()))
            );
        }
    }
}
