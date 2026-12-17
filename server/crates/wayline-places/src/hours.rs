//! Whether a place is open, worked out from its OpenStreetMap `opening_hours` in the place's own
//! time zone, so the answer is right wherever the person asking is.

use std::str::FromStr as _;

use chrono::{DateTime, SecondsFormat, TimeDelta, Utc};
use chrono_tz::Tz;
use opening_hours::{
    Context, OpeningHours, RuleKind,
    localization::{Coordinates, TzLocation},
};
use wayline_model::{OpenState, OpenStatus};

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
    let zone = Tz::from_str(time_zone?).ok()?;
    let mut location = TzLocation::new(zone);
    if let Some(coordinates) = Coordinates::new(lat, lon) {
        // Coordinates make sunrise and sunset rules exact.
        location = location.with_coords(coordinates);
    }
    let hours = OpeningHours::from_str(hours)
        .ok()?
        .with_context(Context::default().with_locale(location));
    let now = at.with_timezone(&zone);
    let (kind, comment) = hours.state(now);
    let status = match kind {
        RuleKind::Open => OpenStatus::Open,
        RuleKind::Closed => OpenStatus::Closed,
        RuleKind::Unknown => OpenStatus::Unknown,
    };
    let changes_at = hours
        .next_change(now)
        .filter(|next| *next - now <= LOOK_AHEAD)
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
}
