//! Whether a place is open, worked out from its OpenStreetMap `opening_hours` in the place's own
//! time zone, so the answer is right wherever the person asking is.

use std::str::FromStr as _;

use chrono::{DateTime, SecondsFormat, TimeDelta, Utc};
use opening_hours::{
    Context, OpeningHours, RuleKind,
    localization::{Coordinates, TzLocation},
};
use wayline_model::{OpenState, OpenStatus};

use crate::zone::Zone;

/// How far ahead to look for the next change. Hours that change less often than this read as
/// open or closed with no time given.
const LOOK_AHEAD: TimeDelta = TimeDelta::days(8);

/// The state of `hours` at `at`, for a place at `lat` and `lon` in `time_zone`. `None` when the
/// hours can't be read or the time zone isn't known, so a client shows the hours as written.
pub(crate) fn open_state(
    hours: &str,
    time_zone: Option<&str>,
    lat: f64,
    lon: f64,
    at: DateTime<Utc>,
) -> Option<OpenState> {
    let zone = Zone::named(time_zone?)?;
    let mut location = TzLocation::new(zone.clone());
    if let Some(coordinates) = Coordinates::new(lat, lon) {
        // Coordinates make sunrise and sunset rules exact.
        location = location.with_coords(coordinates);
    }
    let hours = OpeningHours::from_str(hours)
        .ok()?
        .with_context(Context::default().with_locale(location));
    let now = at.with_timezone(&zone);
    let (kind, comment) = hours.state(now.clone());
    let status = match kind {
        RuleKind::Open => OpenStatus::Open,
        RuleKind::Closed => OpenStatus::Closed,
        RuleKind::Unknown => OpenStatus::Unknown,
    };
    // `next_change` walks on for years when the hours never change, so only look this far.
    // A second over, so a change exactly at the limit can be told from the end of the search.
    let until = now.clone() + LOOK_AHEAD + TimeDelta::seconds(1);
    let changes_at = hours
        .iter_range(now, until.clone())
        .next()
        .map(|interval| interval.range.end)
        .filter(|next| *next < until)
        .map(|next| next.to_rfc3339_opts(SecondsFormat::Secs, false));
    let comment = comment.trim();
    Some(OpenState {
        status,
        changes_at,
        comment: (!comment.is_empty()).then(|| comment.to_owned()),
    })
}

#[cfg(test)]
mod tests {
    use chrono::{DateTime, Utc};
    use wayline_model::OpenStatus;

    use super::open_state;

    fn at(text: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(text)
            .map(|time| time.with_timezone(&Utc))
            .unwrap_or_default()
    }

    #[test]
    fn winter_hours_follow_the_clocks_a_place_keeps_now() {
        // Alberta and British Columbia stopped turning their clocks back in 2026; Ontario didn't.
        for (zone, lat, lon, half_past_nine) in [
            ("America/Edmonton", 53.5, -113.5, "2026-12-15T15:30:00Z"),
            ("America/Vancouver", 49.3, -123.1, "2026-12-15T16:30:00Z"),
            ("America/Toronto", 43.7, -79.4, "2026-12-15T14:30:00Z"),
        ] {
            let open = |time| {
                open_state("Mo-Su 09:00-17:00", Some(zone), lat, lon, at(time)).expect("a state")
            };
            assert_eq!(open(half_past_nine).status, OpenStatus::Open, "{zone}");
            // An hour earlier it isn't open yet, and opens in half an hour.
            let early = at(half_past_nine) - chrono::TimeDelta::hours(1);
            let state =
                open_state("Mo-Su 09:00-17:00", Some(zone), lat, lon, early).expect("a state");
            assert_eq!(state.status, OpenStatus::Closed, "{zone}");
        }
    }

    #[test]
    fn hours_across_a_clock_change_keep_their_wall_clock_times() {
        // London puts its clocks forward on 28 March 2027, so Monday opens an hour earlier in UTC.
        let state = open_state(
            "Mo 09:00-17:00; Sa 09:00-17:00",
            Some("Europe/London"),
            51.5,
            -0.1,
            at("2027-03-27T18:00:00Z"),
        )
        .expect("a state");
        assert_eq!(state.status, OpenStatus::Closed);
        assert_eq!(
            state.changes_at.as_deref(),
            Some("2027-03-29T09:00:00+01:00")
        );
    }

    #[test]
    fn hours_are_read_in_the_place_s_own_time_zone() {
        // 16:30 UTC is 17:30 in Lisbon in winter, and 09:30 in Calgary.
        let lisbon = open_state(
            "Mo-Fr 09:00-17:00",
            Some("Europe/Lisbon"),
            38.7,
            -9.1,
            at("2026-12-16T17:30:00Z"),
        )
        .expect("a state");
        assert_eq!(lisbon.status, OpenStatus::Closed);
        assert_eq!(
            lisbon.changes_at.as_deref(),
            Some("2026-12-17T09:00:00+00:00")
        );

        let tokyo = open_state(
            "Mo-Fr 09:00-17:00",
            Some("Asia/Tokyo"),
            35.7,
            139.7,
            at("2026-12-16T01:00:00Z"),
        )
        .expect("a state");
        assert_eq!(tokyo.status, OpenStatus::Open);
        assert_eq!(
            tokyo.changes_at.as_deref(),
            Some("2026-12-16T17:00:00+09:00")
        );
    }

    #[test]
    fn always_open_has_no_next_change_and_comments_are_kept() {
        let always = open_state(
            "24/7",
            Some("Africa/Nairobi"),
            -1.3,
            36.8,
            at("2026-12-16T12:00:00Z"),
        )
        .expect("a state");
        assert_eq!(always.status, OpenStatus::Open);
        assert_eq!(always.changes_at, None);

        let call = open_state(
            r#"Mo-Su 10:00-18:00 unknown "call ahead""#,
            Some("America/Sao_Paulo"),
            -23.5,
            -46.6,
            at("2026-12-16T15:00:00Z"),
        )
        .expect("a state");
        assert_eq!(call.status, OpenStatus::Unknown);
        assert_eq!(call.comment.as_deref(), Some("call ahead"));
    }

    #[test]
    fn unreadable_hours_or_an_unknown_zone_give_nothing() {
        let now = at("2026-12-16T12:00:00Z");
        assert!(
            open_state(
                "whenever we feel like it",
                Some("Europe/Lisbon"),
                0.0,
                0.0,
                now
            )
            .is_none()
        );
        assert!(open_state("Mo-Fr 09:00-17:00", None, 0.0, 0.0, now).is_none());
        assert!(open_state("Mo-Fr 09:00-17:00", Some("Mars/Olympus"), 0.0, 0.0, now).is_none());
    }

    #[test]
    fn hours_that_never_change_are_quick_to_read() {
        let started = std::time::Instant::now();
        for _ in 0..10 {
            let state = open_state(
                "Mo-Su 00:00-24:00",
                Some("America/Toronto"),
                43.7,
                -79.4,
                at("2026-12-15T14:30:00Z"),
            )
            .expect("a state");
            assert_eq!(state.status, OpenStatus::Open);
            assert_eq!(state.changes_at, None);
        }
        // Looking for years ahead took about a second each time.
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
    }
}
