//! One agency's feeds: reading them, keeping the newest report and saying what it holds.

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex, OnceLock, PoisonError,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use axum::http::{
    HeaderMap, HeaderName, HeaderValue, StatusCode,
    header::{ETAG, IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED},
};
use prost::Message;
use tokio::sync::{Notify, watch};
use wayline_kit::{Upstream, UpstreamError};
use wayline_model::{LiveFeed, LiveVehicle, Provider, TransitMode};

use crate::{
    alerts::{self, FeedAlert},
    config::FeedConfig,
    gtfs::{FeedMessage, TripDescriptor},
    timetable::{self, Stamp, Timetable},
};

/// How long after an ordinary request a vehicle feed keeps being read.
const INTEREST: Duration = Duration::from_secs(60);
/// How long a request waits for a feed nobody was watching.
const FIRST_REPORT: Duration = Duration::from_secs(6);
/// The longest wait between looks at a vehicle feed.
const LONGEST_WAIT: Duration = Duration::from_secs(60);
/// Alerts older than this are dropped, since a withdrawn alert would otherwise stay.
const ALERTS_KEPT: Duration = Duration::from_secs(10 * 60);
/// A vehicle's time this far before its feed's own time is a mistake in the feed, not the age
/// of the position.
const IMPOSSIBLE_AGE: i64 = 365 * 24 * 60 * 60;
/// The longest route ID that is shown as a line's name.
const LONGEST_LINE_NAME: usize = 5;
/// A move shorter than this, in metres, may be the position wandering while a vehicle stands.
const REAL_MOVE: f64 = 20.0;

/// A vehicle as the feed reported it.
#[derive(Debug, Clone, PartialEq)]
struct Vehicle {
    id: String,
    location: [f64; 2],
    bearing: Option<f32>,
    observed: i64,
    route_id: Option<String>,
    line_name: Option<String>,
    trip_id: Option<String>,
    timetable_trip_id: Option<String>,
    headsign: Option<String>,
    mode: Option<TransitMode>,
    /// Where it was when it last really moved, to tell its direction from the next move.
    moved_from: [f64; 2],
}

/// The newest report of a vehicle feed.
#[derive(Debug, Clone, PartialEq)]
struct VehicleReport {
    timestamp: i64,
    vehicles: Vec<Vehicle>,
}

/// What a request sent back says about a later one, so an unchanged feed isn't sent twice.
#[derive(Debug, Default)]
struct Validators {
    etag: Option<HeaderValue>,
    modified: Option<HeaderValue>,
}

impl Validators {
    fn of(headers: &HeaderMap) -> Self {
        Self {
            etag: headers.get(ETAG).cloned(),
            modified: headers.get(LAST_MODIFIED).cloned(),
        }
    }
}

/// Why a feed couldn't be read. Holds no address, so it is safe to log.
#[derive(Debug)]
enum FeedError {
    Upstream(UpstreamError),
    Decode,
    NoTimestamp,
}

impl std::fmt::Display for FeedError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Upstream(error) => error.fmt(f),
            Self::Decode => f.write_str("the answer isn't GTFS-Realtime"),
            Self::NoTimestamp => f.write_str("the vehicle feed has no timestamp"),
        }
    }
}

/// When to look at a vehicle feed again. Agencies publish at their own steady pace, so after a
/// new report the next look comes just before the next one is due, then every `step` until it
/// arrives. A feed that stops changing is asked less and less often.
#[derive(Debug)]
pub(crate) struct Pace {
    step: Duration,
    changed_at: Option<Instant>,
    unchanged: u32,
}

impl Pace {
    pub(crate) fn new(step: Duration) -> Self {
        Self {
            step,
            changed_at: None,
            unchanged: 0,
        }
    }

    /// How long to wait after a look at `now` that found a new report or didn't.
    pub(crate) fn wait(&mut self, changed: bool, now: Instant) -> Duration {
        if changed {
            let period = self
                .changed_at
                .replace(now)
                .map(|before| now.saturating_duration_since(before))
                .unwrap_or_default();
            self.unchanged = 0;
            return period
                .min(LONGEST_WAIT)
                .saturating_sub(self.step)
                .max(self.step);
        }
        self.unchanged = self.unchanged.saturating_add(1);
        // Fifteen looks at the usual step, then each wait doubles.
        let doublings = self.unchanged.saturating_sub(15).min(6);
        (self.step * 2_u32.pow(doublings)).min(LONGEST_WAIT.max(self.step))
    }
}

/// One agency's feeds.
#[derive(Debug)]
pub(crate) struct Feed {
    pub(crate) id: String,
    config: FeedConfig,
    upstream: Upstream,
    vehicles: Mutex<Option<Arc<VehicleReport>>>,
    /// Where this feed's timetable is, set when the server builds one.
    timetable_file: OnceLock<PathBuf>,
    /// The timetable and the file it was read from, kept until that file changes.
    timetable: Mutex<Option<(Stamp, Option<Arc<Timetable>>)>>,
    alerts: Mutex<Option<(Instant, Arc<Vec<FeedAlert>>)>>,
    /// Live connections with a view that touches this feed.
    watchers: AtomicUsize,
    asked_at: Mutex<Option<Instant>>,
    wanted: Notify,
    /// When the vehicle feed was last looked at, whatever came of it.
    looked_at: watch::Sender<Option<Instant>>,
    /// Goes up with every new report of any feed, to wake the live connections.
    reports: watch::Sender<u64>,
    /// Whether the log has said that this feed's vehicle times can't be right.
    warned_times: AtomicBool,
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Keeps a vehicle feed being read for as long as it is held.
#[derive(Debug)]
pub(crate) struct Watching(Arc<Feed>);

impl Drop for Watching {
    fn drop(&mut self) {
        self.0.watchers.fetch_sub(1, Ordering::Relaxed);
    }
}

impl Feed {
    pub(crate) fn new(
        id: String,
        config: FeedConfig,
        upstream: Upstream,
        reports: watch::Sender<u64>,
    ) -> Self {
        Self {
            id,
            config,
            upstream,
            vehicles: Mutex::default(),
            timetable_file: OnceLock::new(),
            timetable: Mutex::default(),
            alerts: Mutex::default(),
            watchers: AtomicUsize::new(0),
            asked_at: Mutex::default(),
            wanted: Notify::new(),
            looked_at: watch::Sender::new(None),
            reports,
            warned_times: AtomicBool::new(false),
        }
    }

    /// Looks for this feed's timetable in `folder`.
    pub(crate) fn use_timetables(&self, folder: &std::path::Path) {
        let _ = self
            .timetable_file
            .set(folder.join(format!("{}.zip", self.id)));
    }

    /// The timetable as it is now, read again only when a sync has replaced it.
    async fn current_timetable(&self) -> Option<Arc<Timetable>> {
        let path = self.timetable_file.get()?;
        let Some(stamp) = Stamp::of(path) else {
            // A sync may be swapping releases right now, so what was read is kept.
            return lock(&self.timetable)
                .as_ref()
                .and_then(|(_, table)| table.clone());
        };
        if let Some((read, table)) = lock(&self.timetable).as_ref()
            && *read == stamp
        {
            return table.clone();
        }
        let file = path.clone();
        let table = match tokio::task::spawn_blocking(move || Timetable::read(&file)).await {
            Ok(Ok(table)) => Some(Arc::new(table)),
            _ => {
                tracing::warn!(target: "wayline::live", feed = %self.id, "a timetable couldn't be read, so its vehicles show only what the feed sends");
                None
            }
        };
        *lock(&self.timetable) = Some((stamp, table.clone()));
        table
    }

    pub(crate) fn has_vehicles(&self) -> bool {
        !self.config.vehicles.is_empty()
    }

    pub(crate) fn has_alerts(&self) -> bool {
        !self.config.alerts.is_empty()
    }

    fn name(&self) -> &str {
        if self.config.name.is_empty() {
            &self.id
        } else {
            &self.config.name
        }
    }

    pub(crate) fn provider(&self) -> Provider {
        Provider {
            name: self.name().to_owned(),
            url: self.config.website.clone(),
            licence: self.config.licence.clone(),
        }
    }

    /// Whether the feed may have vehicles in a view.
    pub(crate) fn touches(&self, view: [f64; 4]) -> bool {
        self.has_vehicles() && self.config.area.is_none_or(|area| overlap(area, view))
    }

    /// Keeps the vehicle feed being read until the answer is dropped.
    pub(crate) fn watch(self: &Arc<Self>) -> Watching {
        self.watchers.fetch_add(1, Ordering::Relaxed);
        self.wanted.notify_one();
        Watching(Arc::clone(self))
    }

    /// Keeps the vehicle feed being read for a while. When nobody was watching, waits a moment
    /// for the first look, so the answer isn't an old report.
    pub(crate) async fn ask(&self) {
        let mut looks = self.looked_at.subscribe();
        *lock(&self.asked_at) = Some(Instant::now());
        self.wanted.notify_one();
        let recent = looks
            .borrow_and_update()
            .is_some_and(|at| at.elapsed() < LONGEST_WAIT + FIRST_REPORT);
        if !recent {
            let _ = tokio::time::timeout(FIRST_REPORT, looks.changed()).await;
        }
    }

    fn is_wanted(&self) -> bool {
        self.watchers.load(Ordering::Relaxed) > 0
            || lock(&self.asked_at).is_some_and(|at| at.elapsed() < INTEREST)
    }

    /// Reads the vehicle feed for as long as the server runs, whenever someone is watching.
    pub(crate) async fn follow_vehicles(self: Arc<Self>, step: Duration) {
        let mut pace = Pace::new(step);
        let mut validators = Validators::default();
        let mut failing = false;
        loop {
            if !self.is_wanted() {
                pace = Pace::new(step);
                self.wanted.notified().await;
                continue;
            }
            let changed = match self.look_for_vehicles(&mut validators).await {
                Ok(changed) => {
                    failing = false;
                    changed
                }
                Err(error) => {
                    self.report_failure("vehicles", &error, &mut failing);
                    false
                }
            };
            self.looked_at.send_replace(Some(Instant::now()));
            if changed {
                self.reports.send_modify(|count| *count += 1);
            }
            tokio::time::sleep(pace.wait(changed, Instant::now())).await;
        }
    }

    /// Reads the alert feed for as long as the server runs. Boards must never wait for it, so
    /// it is read whether or not anyone is looking.
    pub(crate) async fn follow_alerts(self: Arc<Self>, step: Duration) {
        let mut validators = Validators::default();
        let mut failing = false;
        loop {
            match self.look_for_alerts(&mut validators).await {
                Ok(()) => failing = false,
                Err(error) => self.report_failure("alerts", &error, &mut failing),
            }
            tokio::time::sleep(step).await;
        }
    }

    fn report_failure(&self, what: &str, error: &FeedError, failing: &mut bool) {
        // Once per outage, so a feed that is down doesn't fill the log.
        if !std::mem::replace(failing, true) {
            tracing::warn!(target: "wayline::live", feed = %self.id, what, %error, "a live feed couldn't be read");
        }
    }

    /// The feed's message, or nothing when it hasn't changed.
    async fn read(
        &self,
        url: &str,
        validators: &mut Validators,
    ) -> Result<Option<FeedMessage>, FeedError> {
        let mut request = self.upstream.get(url);
        let known: [(HeaderName, &Option<HeaderValue>); 2] = [
            (IF_NONE_MATCH, &validators.etag),
            (IF_MODIFIED_SINCE, &validators.modified),
        ];
        for (name, value) in known {
            if let Some(value) = value {
                request = request.header(name, value.clone());
            }
        }
        let answer = request.send().await.map_err(FeedError::Upstream)?;
        if answer.status() == StatusCode::NOT_MODIFIED {
            return Ok(None);
        }
        let answer = answer.ok().map_err(FeedError::Upstream)?;
        let message = FeedMessage::decode(answer.body().as_ref()).map_err(|_| FeedError::Decode)?;
        *validators = Validators::of(answer.headers());
        Ok(Some(message))
    }

    async fn look_for_vehicles(&self, validators: &mut Validators) -> Result<bool, FeedError> {
        let Some(message) = self.read(&self.config.vehicles, validators).await? else {
            return Ok(false);
        };
        let table = self.current_timetable().await;
        let before = lock(&self.vehicles).clone();
        let mut report = self.vehicle_report(message, table.as_deref(), before.as_deref())?;
        let mut newest = lock(&self.vehicles);
        // A mirror behind the same address may answer with an older report now and then.
        if newest
            .as_ref()
            .is_some_and(|before| before.timestamp >= report.timestamp)
        {
            return Ok(false);
        }
        if let Some(before) = newest.as_ref() {
            keep_direction(before, &mut report);
        }
        *newest = Some(Arc::new(report));
        Ok(true)
    }

    async fn look_for_alerts(&self, validators: &mut Validators) -> Result<(), FeedError> {
        let message = self.read(&self.config.alerts, validators).await?;
        let mut newest = lock(&self.alerts);
        let list = match (message, newest.take()) {
            (Some(message), _) => Arc::new(alerts::read(message)),
            (None, Some((_, list))) => list,
            (None, None) => return Ok(()),
        };
        *newest = Some((Instant::now(), list));
        Ok(())
    }

    /// A line's name, when it is short enough to show on the map.
    fn shown(name: &str) -> Option<String> {
        (!name.is_empty() && name.chars().count() <= LONGEST_LINE_NAME).then(|| name.to_owned())
    }

    /// Fills in what the timetable knows about a vehicle's trip.
    fn describe(
        &self,
        vehicle: &mut Vehicle,
        trip: &TripDescriptor,
        route_id: Option<&str>,
        table: &Timetable,
        last: Option<&Vehicle>,
    ) {
        let known = trip.trip_id.as_deref().and_then(|id| table.trip(id));
        let route = route_id
            .and_then(|id| {
                table.route(id).or_else(|| {
                    self.config
                        .versioned_route_ids
                        .then(|| table.route_of_line(self.line_of(id), |id| self.line_of(id)))
                        .flatten()
                })
            })
            .or_else(|| known.map(|trip| table.route_of(trip)));
        if let Some(route) = route {
            vehicle.mode = Some(route.mode);
            if vehicle.route_id.is_none() {
                vehicle.route_id = Some(self.global(&route.id));
            }
            vehicle.line_name = Self::shown(&route.short_name)
                .or_else(|| vehicle.line_name.take())
                .or_else(|| Self::shown(self.line_of(&route.id)));
        }
        let (Some(known), Some(id)) = (known, trip.trip_id.as_deref()) else {
            return;
        };
        vehicle.headsign = known.headsign.as_deref().map(str::to_owned);
        vehicle.timetable_trip_id = table
            .start_of(
                known,
                trip.start_date.as_deref().filter(|date| !date.is_empty()),
                trip.start_time.as_deref().filter(|time| !time.is_empty()),
                vehicle.observed,
            )
            .map(|(date, time)| format!("{date}_{time}_{}", self.global(id)));
        // Which way it has been going: its last real move, or what was settled on before it
        // stopped.
        let moving = last.and_then(|last| move_since(last, vehicle.location).or(last.bearing));
        vehicle.bearing = vehicle
            .bearing
            .or_else(|| table.heading_at(known, vehicle.location, moving));
    }

    fn vehicle_report(
        &self,
        message: FeedMessage,
        table: Option<&Timetable>,
        before: Option<&VehicleReport>,
    ) -> Result<VehicleReport, FeedError> {
        let before = before.map(by_id).unwrap_or_default();
        let seconds = |value: Option<u64>| value.and_then(|value| i64::try_from(value).ok());
        let stated = seconds(message.header.and_then(|header| header.timestamp))
            .filter(|&timestamp| timestamp > 0);
        let timestamp = stated
            .or_else(|| {
                message
                    .entity
                    .iter()
                    .filter_map(|entity| seconds(entity.vehicle.as_ref()?.timestamp))
                    .max()
            })
            .ok_or(FeedError::NoTimestamp)?;
        // Without a time of its own, a feed is as new as its newest vehicle, so nothing else can
        // stand in for that vehicle's time. Then only the clock can tell that it is wrong.
        let reference = stated.unwrap_or_else(|| chrono::Utc::now().timestamp());
        let impossible = |observed: i64| reference.saturating_sub(observed) > IMPOSSIBLE_AGE;
        let mut wrong_times = stated.is_none() && impossible(timestamp);
        let vehicles = message
            .entity
            .into_iter()
            .filter(|entity| !entity.is_deleted.unwrap_or_default())
            .filter_map(|entity| {
                let vehicle = entity.vehicle?;
                let position = vehicle.position?;
                // Five decimals, about a metre, is all a 32-bit float holds.
                let degrees = |value: f32| (f64::from(value) * 1e5).round() / 1e5;
                let location = [degrees(position.longitude), degrees(position.latitude)];
                if !crate::config::valid_box([location[0], location[1], location[0], location[1]])
                    || location == [0.0, 0.0]
                {
                    return None;
                }
                let trip = vehicle.trip.unwrap_or_default();
                let route = trip.route_id.clone().filter(|id| !id.is_empty());
                let mut found = Vehicle {
                    id: self.global(&entity.id),
                    location,
                    bearing: position.bearing.filter(|bearing| bearing.is_finite()),
                    observed: seconds(vehicle.timestamp)
                        .filter(|&observed| observed > 0)
                        .filter(|&observed| {
                            let wrong = stated.is_some() && impossible(observed);
                            wrong_times |= wrong;
                            !wrong
                        })
                        .unwrap_or(timestamp),
                    line_name: route
                        .as_deref()
                        .and_then(|id| Self::shown(self.line_of(id))),
                    route_id: route.as_deref().map(|id| self.global(id)),
                    trip_id: trip
                        .trip_id
                        .as_deref()
                        .filter(|id| !id.is_empty())
                        .map(|id| self.global(id)),
                    timetable_trip_id: None,
                    headsign: None,
                    mode: None,
                    moved_from: location,
                };
                if let Some(table) = table {
                    let last = before.get(found.id.as_str()).copied();
                    self.describe(&mut found, &trip, route.as_deref(), table, last);
                }
                Some(found)
            })
            .collect();
        if wrong_times && !self.warned_times.swap(true, Ordering::Relaxed) {
            let effect = if stated.is_some() {
                "the feed's time is used for them"
            } else {
                "the feed has no time of its own, so its vehicles are left out"
            };
            tracing::warn!(target: "wayline::live", feed = %self.id, effect, "a live feed's vehicle times can't be right");
        }
        Ok(VehicleReport {
            timestamp,
            vehicles,
        })
    }

    /// An ID from the feed as MOTIS writes it: with the feed's name in front.
    pub(crate) fn global(&self, id: &str) -> String {
        format!("{}_{id}", self.id)
    }

    /// The part of a route ID that names the line.
    pub(crate) fn line_of<'a>(&self, route_id: &'a str) -> &'a str {
        if self.config.versioned_route_ids {
            route_id.split('-').next().unwrap_or(route_id)
        } else {
            route_id
        }
    }

    /// How fresh the vehicles are, and those in a view with a recent position.
    pub(crate) fn vehicles_in(
        &self,
        view: [f64; 4],
        now: i64,
        stale_after: i64,
    ) -> (LiveFeed, Vec<LiveVehicle>) {
        let report = lock(&self.vehicles).clone();
        let stale = report
            .as_ref()
            .is_none_or(|report| now - report.timestamp >= stale_after);
        let feed = LiveFeed {
            id: self.id.clone(),
            name: self.name().to_owned(),
            website: Some(&self.config.website)
                .filter(|website| !website.is_empty())
                .cloned(),
            updated_at: report.as_ref().and_then(|report| rfc3339(report.timestamp)),
            stale,
        };
        let vehicles = report
            .iter()
            .filter(|_| !stale)
            .flat_map(|report| &report.vehicles)
            .filter(|vehicle| now - vehicle.observed < stale_after && holds(view, vehicle.location))
            .filter_map(|vehicle| {
                Some(LiveVehicle {
                    id: vehicle.id.clone(),
                    feed: self.id.clone(),
                    location: vehicle.location,
                    bearing: vehicle.bearing,
                    observed_at: rfc3339(vehicle.observed)?,
                    route_id: vehicle.route_id.clone(),
                    line_name: vehicle.line_name.clone(),
                    trip_id: vehicle.trip_id.clone(),
                    timetable_trip_id: vehicle.timetable_trip_id.clone(),
                    headsign: vehicle.headsign.clone(),
                    mode: vehicle.mode,
                })
            })
            .collect();
        (feed, vehicles)
    }

    /// The alerts in force at `now`, or none when the feed hasn't answered for a while.
    pub(crate) fn alerts_at(&self, now: i64) -> Vec<FeedAlert> {
        let newest = lock(&self.alerts).clone();
        newest
            .filter(|(read_at, _)| read_at.elapsed() < ALERTS_KEPT)
            .map(|(_, list)| {
                list.iter()
                    .filter(|alert| alert.in_force(now))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }
}

fn by_id(report: &VehicleReport) -> HashMap<&str, &Vehicle> {
    report
        .vehicles
        .iter()
        .map(|vehicle| (vehicle.id.as_str(), vehicle))
        .collect()
}

/// The direction of a vehicle's move to `location`, when it has really moved.
fn move_since(last: &Vehicle, location: [f64; 2]) -> Option<f32> {
    let [east, north] = timetable::metres(last.moved_from, location);
    (east.hypot(north) >= REAL_MOVE).then(|| timetable::degrees(east, north))
}

/// Gives a vehicle that still has no direction the one of its last real move.
fn keep_direction(before: &VehicleReport, report: &mut VehicleReport) {
    let before = by_id(before);
    for vehicle in &mut report.vehicles {
        let Some(last) = before.get(vehicle.id.as_str()) else {
            continue;
        };
        if let Some(moved) = move_since(last, vehicle.location) {
            vehicle.bearing = vehicle.bearing.or(Some(moved));
        } else {
            vehicle.moved_from = last.moved_from;
            vehicle.bearing = vehicle.bearing.or(last.bearing);
        }
    }
}

pub(crate) fn rfc3339(seconds: i64) -> Option<String> {
    chrono::DateTime::from_timestamp(seconds, 0)
        .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

/// The longitudes of a box as one or two ranges, split at the 180th meridian.
fn spans([west, _, east, _]: [f64; 4]) -> [(f64, f64); 2] {
    if west <= east {
        [(west, east), (west, east)]
    } else {
        [(west, 180.0), (-180.0, east)]
    }
}

fn holds(view: [f64; 4], [lon, lat]: [f64; 2]) -> bool {
    (view[1]..=view[3]).contains(&lat)
        && spans(view)
            .iter()
            .any(|&(west, east)| (west..=east).contains(&lon))
}

fn overlap(a: [f64; 4], b: [f64; 4]) -> bool {
    a[1] <= b[3]
        && b[1] <= a[3]
        && spans(a)
            .iter()
            .any(|a| spans(b).iter().any(|b| a.0 <= b.1 && b.0 <= a.1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn looks_again_just_before_the_next_report_is_due() {
        let step = Duration::from_secs(4);
        let mut pace = Pace::new(step);
        let start = Instant::now();
        assert_eq!(pace.wait(true, start), step);
        // The next report came 30 seconds later, so the one after is due 30 seconds on.
        let second = start + Duration::from_secs(30);
        assert_eq!(pace.wait(true, second), Duration::from_secs(26));
        assert_eq!(pace.wait(false, second + Duration::from_secs(26)), step);
        // A feed that is new on every look is asked every step, never faster.
        let mut always = Pace::new(step);
        always.wait(true, start);
        assert_eq!(always.wait(true, start + step), step);
    }

    #[test]
    fn asks_a_stopped_feed_less_often() {
        let step = Duration::from_secs(4);
        let mut pace = Pace::new(step);
        let now = Instant::now();
        pace.wait(true, now);
        let waits: Vec<_> = (0..25).map(|_| pace.wait(false, now)).collect();
        assert_eq!(waits[14], step);
        assert_eq!(waits[15], step * 2);
        assert_eq!(waits[24], LONGEST_WAIT);
        assert_eq!(
            pace.wait(true, now + Duration::from_secs(900)),
            LONGEST_WAIT - step
        );
    }

    #[test]
    fn boxes_may_cross_the_180th_meridian() {
        let fiji = [176.0, -20.0, -178.0, -12.0];
        assert!(holds(fiji, [178.4, -18.1]));
        assert!(holds(fiji, [-179.0, -16.0]));
        assert!(!holds(fiji, [0.0, -16.0]));
        assert!(overlap(fiji, [-180.0, -17.0, -179.5, -16.0]));
        assert!(overlap([-1.0, 50.0, 1.0, 52.0], [0.5, 51.0, 3.0, 53.0]));
        assert!(!overlap([-1.0, 50.0, 1.0, 52.0], fiji));
    }
}
