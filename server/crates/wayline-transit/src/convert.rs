//! Conversions from MOTIS response models to Wayline API models.

use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use wayline_model::{
    AlertEntity, AlertPeriod, Departure, TransitAlert, TransitAlertsResponse, TransitMode, Trip,
    TripLeg, TripPreference, TripStop,
};

use crate::{
    engine::{MotisAlertsResponse, MotisItinerary, MotisLeg, MotisPlace, MotisStopTime},
    lines::{departure_platform, is_transit_mode, line_colors, line_name, service_kind},
    polyline,
};

/// Validates an IANA time zone name against `chrono-tz`.
fn valid_time_zone(tz: Option<&str>) -> Option<String> {
    let raw = tz?.trim();
    if raw.is_empty() {
        return None;
    }
    raw.parse::<Tz>()
        .ok()
        .map(|parsed| parsed.name().to_owned())
}

/// Converts a MOTIS place/stop into a [`TripStop`], preserving RFC 3339 offset and IANA time zone.
pub fn convert_place(place: &MotisPlace) -> TripStop {
    let time_zone = valid_time_zone(place.time_zone.as_deref());
    TripStop {
        id: place.stop_id.clone().filter(|s| !s.is_empty()),
        name: place.name.clone(),
        location: [place.lon, place.lat],
        stop_code: place.stop_code.clone().filter(|s| !s.is_empty()),
        track: place.track.clone().filter(|s| !s.is_empty()),
        scheduled_track: place.scheduled_track.clone().filter(|s| !s.is_empty()),
        arrival: place.arrival.clone().filter(|s| !s.is_empty()),
        scheduled_arrival: place.scheduled_arrival.clone().filter(|s| !s.is_empty()),
        departure: place.departure.clone().filter(|s| !s.is_empty()),
        scheduled_departure: place.scheduled_departure.clone().filter(|s| !s.is_empty()),
        time_zone,
        cancelled: place.cancelled,
    }
}

/// Converts a MOTIS leg into a [`TripLeg`], converting its polyline to precision 6.
pub fn convert_leg(leg: &MotisLeg) -> TripLeg {
    let kind = is_transit_mode(&leg.mode).then(|| service_kind(&leg.mode, leg.route_type));
    let colors = line_colors(leg.route_color.as_deref(), leg.route_text_color.as_deref());
    let intermediate_stops = leg
        .intermediate_stops
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(convert_place)
        .collect();
    let shape = polyline::to_precision_6(&leg.leg_geometry.points, leg.leg_geometry.precision);

    TripLeg {
        mode: leg.mode.clone(),
        kind,
        duration_s: leg.duration,
        distance_m: leg.distance,
        start_time: leg.start_time.clone(),
        end_time: leg.end_time.clone(),
        from: convert_place(&leg.from),
        to: convert_place(&leg.to),
        route_id: leg.route_id.clone().filter(|s| !s.is_empty()),
        route_short_name: leg.route_short_name.clone().filter(|s| !s.is_empty()),
        route_long_name: leg.route_long_name.clone().filter(|s| !s.is_empty()),
        colors,
        headsign: leg.headsign.clone().filter(|s| !s.is_empty()),
        agency_name: leg.agency_name.clone().filter(|s| !s.is_empty()),
        agency_url: leg.agency_url.clone().filter(|s| !s.is_empty()),
        agency_fare_url: leg.agency_fare_url.clone().filter(|s| !s.is_empty()),
        trip_id: leg.trip_id.clone().filter(|s| !s.is_empty()),
        real_time: leg.real_time,
        cancelled: leg.cancelled,
        intermediate_stops,
        shape,
    }
}

/// Converts a MOTIS itinerary into a Wayline [`Trip`], carrying both start and end time zones
/// so trips crossing zones display both.
pub fn convert_itinerary(itinerary: &MotisItinerary) -> Trip {
    let legs: Vec<TripLeg> = itinerary.legs.iter().map(convert_leg).collect();
    let start_time_zone = legs.first().and_then(|l| l.from.time_zone.clone());
    let end_time_zone = legs.last().and_then(|l| l.to.time_zone.clone());
    Trip {
        duration_s: itinerary.duration,
        start_time: itinerary.start_time.clone(),
        end_time: itinerary.end_time.clone(),
        start_time_zone,
        end_time_zone,
        transfers: itinerary.transfers,
        legs,
    }
}

/// Sorts and caps converted trips according to the request's preference and timing.
pub fn sort_and_limit_trips(
    mut trips: Vec<Trip>,
    preference: TripPreference,
    arrive_by: bool,
    limit: usize,
) -> Vec<Trip> {
    match preference {
        TripPreference::Transfers => trips.sort_by_key(|t| t.transfers),
        TripPreference::Walking => trips.sort_by(|a, b| {
            walking_duration_s(a)
                .partial_cmp(&walking_duration_s(b))
                .unwrap_or(std::cmp::Ordering::Equal)
        }),
        TripPreference::Recommended | TripPreference::Accessible => {
            if arrive_by {
                trips.sort_by(|a, b| {
                    parse_timestamp(&b.start_time).cmp(&parse_timestamp(&a.start_time))
                });
            }
        }
    }
    trips.truncate(limit);
    trips
}

fn walking_duration_s(trip: &Trip) -> f64 {
    trip.legs
        .iter()
        .filter(|l| l.mode.eq_ignore_ascii_case("WALK"))
        .map(|l| l.duration_s)
        .sum()
}

fn parse_timestamp(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|dt| dt.to_utc())
}

/// Converts MOTIS stop times into deduplicated, time-sorted Wayline departures.
pub fn convert_departures(stop_times: &[MotisStopTime]) -> Vec<Departure> {
    let mut unique: BTreeMap<String, Departure> = BTreeMap::new();
    for st in stop_times {
        let Some(departure_time) = st.place.departure.as_deref().filter(|s| !s.is_empty()) else {
            continue;
        };
        if parse_timestamp(departure_time).is_none() {
            continue;
        }
        let kind: TransitMode = service_kind(&st.mode, st.route_type);
        let resolved_line = line_name(
            &st.route_short_name,
            st.display_name.as_deref(),
            st.route_long_name.as_deref(),
        );
        let colors = line_colors(st.route_color.as_deref(), st.route_text_color.as_deref());
        let platform = departure_platform(
            st.place.track.as_deref(),
            st.place.scheduled_track.as_deref(),
        );
        let time_zone = valid_time_zone(st.place.time_zone.as_deref());
        let key = format!(
            "{}|{}|{}",
            st.trip_id.as_deref().unwrap_or(&st.route_short_name),
            st.headsign,
            departure_time
        );
        unique.insert(
            key,
            Departure {
                kind,
                mode: st.mode.clone(),
                route_id: st.route_id.clone().filter(|s| !s.is_empty()),
                route_type: st.route_type,
                direction_id: st.direction_id.clone().filter(|s| !s.is_empty()),
                route_short_name: st.route_short_name.clone(),
                route_long_name: st.route_long_name.clone().filter(|s| !s.is_empty()),
                display_name: st.display_name.clone().filter(|s| !s.is_empty()),
                line_name: resolved_line,
                colors,
                agency_name: st.agency_name.clone().filter(|s| !s.is_empty()),
                headsign: st.headsign.clone(),
                real_time: st.real_time,
                cancelled: st.cancelled,
                trip_cancelled: st.trip_cancelled,
                trip_id: st.trip_id.clone().filter(|s| !s.is_empty()),
                stop_id: st.place.stop_id.clone().filter(|s| !s.is_empty()),
                stop_name: st.place.name.clone(),
                stop_code: st.place.stop_code.clone().filter(|s| !s.is_empty()),
                departure: departure_time.to_owned(),
                scheduled_departure: st
                    .place
                    .scheduled_departure
                    .clone()
                    .filter(|s| !s.is_empty()),
                time_zone,
                platform,
            },
        );
    }
    let mut deps: Vec<Departure> = unique.into_values().collect();
    deps.sort_by_key(|a| parse_timestamp(&a.departure));
    deps
}

/// Filters and converts MOTIS alerts for optional stop, route or trip filters.
pub fn convert_alerts(
    raw: &MotisAlertsResponse,
    now_s: i64,
    stop_id: Option<&str>,
    route_id: Option<&str>,
    trip_id: Option<&str>,
    source: wayline_model::Source,
    providers: Vec<wayline_model::Provider>,
) -> TransitAlertsResponse {
    let fetched_at = raw
        .fetched_at
        .and_then(DateTime::from_timestamp_millis)
        .map(|dt| dt.to_rfc3339());

    let alerts =
        raw.alerts
            .iter()
            .filter(|alert| {
                if !alert.periods.is_empty()
                    && !alert.periods.iter().any(|p| {
                        p.start.is_none_or(|s| s <= now_s) && p.end.is_none_or(|e| now_s < e)
                    })
                {
                    return false;
                }
                if stop_id.is_none() && route_id.is_none() && trip_id.is_none() {
                    return true;
                }
                alert.entities.iter().any(|entity| {
                    let stop_ok = stop_id.is_none_or(|want| {
                        entity
                            .stop_id
                            .as_deref()
                            .is_some_and(|got| ids_match(got, want))
                    });
                    let route_ok = route_id.is_none_or(|want| {
                        entity
                            .route_id
                            .as_deref()
                            .is_some_and(|got| ids_match(got, want))
                    });
                    let trip_ok = trip_id.is_none_or(|want| {
                        entity
                            .trip_id
                            .as_deref()
                            .is_some_and(|got| ids_match(got, want))
                    });
                    stop_ok && route_ok && trip_ok
                })
            })
            .map(|alert| TransitAlert {
                title: alert.title.clone(),
                description: alert.description.clone().filter(|s| !s.is_empty()),
                periods: alert
                    .periods
                    .iter()
                    .map(|p| AlertPeriod {
                        start: p.start,
                        end: p.end,
                    })
                    .collect(),
                entities: alert
                    .entities
                    .iter()
                    .map(|e| AlertEntity {
                        stop_id: e.stop_id.clone(),
                        route_id: e.route_id.clone(),
                        direction_id: e.direction_id,
                        trip_id: e.trip_id.clone(),
                        route_type: e.route_type,
                    })
                    .collect(),
            })
            .collect();

    TransitAlertsResponse {
        source,
        providers,
        fetched_at,
        alerts,
    }
}

/// Matches either exact IDs or feed-prefixed IDs (`feed_123` vs `123`).
fn ids_match(got: &str, want: &str) -> bool {
    got == want || got.ends_with(&format!("_{want}")) || got.ends_with(&format!(":{want}"))
}
