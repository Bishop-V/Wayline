//! Service alerts: turning a feed's text into plain lines, and finding the alerts for a board.

use wayline_model::{ActivePeriod, AlertScope, Departure, ServiceAlert};

use crate::{
    feed::{Feed, rfc3339},
    gtfs::{Alert, EntitySelector, FeedMessage, TranslatedString},
};

/// One alert, with the feed's own IDs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FeedAlert {
    title: String,
    description: Option<String>,
    /// Start and end in Unix seconds. `None` is open.
    periods: Vec<(Option<i64>, Option<i64>)>,
    scopes: Vec<Scope>,
}

/// What an alert is about, with the feed's own IDs. Every field that is set must match.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct Scope {
    stop_id: Option<String>,
    route_id: Option<String>,
    direction_id: Option<u32>,
    trip_id: Option<String>,
    route_type: Option<i32>,
}

/// The alerts of a feed that have something to say.
pub(crate) fn read(message: FeedMessage) -> Vec<FeedAlert> {
    message
        .entity
        .into_iter()
        .filter(|entity| !entity.is_deleted.unwrap_or_default())
        .filter_map(|entity| FeedAlert::of(entity.alert?))
        .collect()
}

impl FeedAlert {
    fn of(alert: Alert) -> Option<Self> {
        let mut lines = plain_lines(&text(alert.description_text.as_ref()));
        let title = plain_lines(&text(alert.header_text.as_ref())).join(" ");
        let title = if !title.is_empty() {
            title
        } else if lines.is_empty() {
            return None;
        } else {
            lines.remove(0)
        };
        let seconds = |value: Option<u64>| {
            value
                .and_then(|value| i64::try_from(value).ok())
                .filter(|&value| value > 0)
        };
        Some(Self {
            title,
            description: (!lines.is_empty()).then(|| lines.join("\n\n")),
            periods: alert
                .active_period
                .iter()
                .map(|period| (seconds(period.start), seconds(period.end)))
                .collect(),
            scopes: alert.informed_entity.into_iter().map(Scope::of).collect(),
        })
    }

    pub(crate) fn in_force(&self, now: i64) -> bool {
        self.periods.is_empty()
            || self.periods.iter().any(|&(start, end)| {
                start.is_none_or(|start| start <= now) && end.is_none_or(|end| now < end)
            })
    }

    /// Whether the alert is about one of a board's stops or departures.
    pub(crate) fn is_for(
        &self,
        feed: &Feed,
        stop_ids: &[String],
        departures: &[Departure],
    ) -> bool {
        self.scopes
            .iter()
            .any(|scope| scope.is_for(feed, stop_ids, departures))
    }

    pub(crate) fn to_model(&self, feed: &Feed) -> ServiceAlert {
        let global = |id: &Option<String>| id.as_deref().map(|id| feed.global(id));
        ServiceAlert {
            feed: feed.id.clone(),
            title: self.title.clone(),
            description: self.description.clone(),
            active_periods: self
                .periods
                .iter()
                .map(|&(start, end)| ActivePeriod {
                    start: start.and_then(rfc3339),
                    end: end.and_then(rfc3339),
                })
                .collect(),
            affects: self
                .scopes
                .iter()
                .map(|scope| AlertScope {
                    stop_id: global(&scope.stop_id),
                    route_id: global(&scope.route_id),
                    direction_id: scope.direction_id.map(|id| id.to_string()),
                    trip_id: global(&scope.trip_id),
                    route_type: scope.route_type,
                })
                .collect(),
        }
    }
}

impl Scope {
    fn of(selector: EntitySelector) -> Self {
        let given = |id: Option<String>| id.filter(|id| !id.is_empty());
        let trip = selector.trip.unwrap_or_default();
        Self {
            stop_id: given(selector.stop_id),
            route_id: given(selector.route_id).or_else(|| given(trip.route_id)),
            direction_id: selector.direction_id.or(trip.direction_id),
            trip_id: given(trip.trip_id),
            route_type: selector.route_type,
        }
    }

    fn is_for(&self, feed: &Feed, stop_ids: &[String], departures: &[Departure]) -> bool {
        // A selector with only an agency or a direction says nothing about this board.
        if self.stop_id.is_none()
            && self.route_id.is_none()
            && self.trip_id.is_none()
            && self.route_type.is_none()
        {
            return false;
        }
        let stop_id = self.stop_id.as_deref().map(|id| feed.global(id));
        let only_a_stop = self.route_id.is_none()
            && self.direction_id.is_none()
            && self.trip_id.is_none()
            && self.route_type.is_none();
        if only_a_stop && stop_id.as_ref().is_some_and(|id| stop_ids.contains(id)) {
            return true;
        }
        let prefix = format!("{}_", feed.id);
        let trip_id = self.trip_id.as_deref().map(|id| feed.global(id));
        departures
            .iter()
            // Another agency's departures can share the stop, a route number and a route type.
            .filter(|row| {
                [&row.route_id, &row.stop_id]
                    .iter()
                    .any(|id| id.as_ref().is_some_and(|id| id.starts_with(&prefix)))
            })
            .any(|row| {
                let route = row
                    .route_id
                    .as_deref()
                    .and_then(|id| id.strip_prefix(&prefix))
                    .unwrap_or(&row.route_short_name);
                stop_id
                    .as_ref()
                    .is_none_or(|id| row.stop_id.as_ref() == Some(id))
                    && self
                        .route_id
                        .as_deref()
                        .is_none_or(|id| feed.line_of(id) == feed.line_of(route))
                    && self
                        .direction_id
                        .is_none_or(|id| row.direction_id == Some(id.to_string()))
                    // MOTIS puts the day and time in front: `20261214_18:05_feed_trip`.
                    && trip_id.as_ref().is_none_or(|id| {
                        row.trip_id
                            .as_ref()
                            .is_some_and(|row| row == id || row.ends_with(&format!("_{id}")))
                    })
                    && self
                        .route_type
                        .is_none_or(|kind| row.route_type == Some(kind))
            })
    }
}

/// The English text, else one with no language, else the first.
fn text(value: Option<&TranslatedString>) -> String {
    let translations = value.map_or(&[][..], |value| &value.translation);
    let language = |code: &Option<String>| code.as_deref().unwrap_or_default().to_ascii_lowercase();
    translations
        .iter()
        .find(|entry| {
            let language = language(&entry.language);
            language == "en" || language.starts_with("en-")
        })
        .or_else(|| {
            translations
                .iter()
                .find(|entry| language(&entry.language).is_empty())
        })
        .or_else(|| translations.first())
        .map(|entry| entry.text.clone())
        .unwrap_or_default()
}

/// The lines of an alert's text with any HTML taken out. Agencies often paste a web page in.
fn plain_lines(html: &str) -> Vec<String> {
    let mut plain = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(start) = rest.find('<') {
        plain.push_str(&rest[..start]);
        rest = &rest[start..];
        // A `<` that starts no tag is text, such as "headways < 10 min".
        if !rest[1..]
            .starts_with(|next: char| next.is_ascii_alphabetic() || matches!(next, '/' | '!'))
        {
            plain.push('<');
            rest = &rest[1..];
            continue;
        }
        let Some(end) = rest.find('>') else {
            break;
        };
        let tag = &rest[1..end];
        rest = &rest[end + 1..];
        let closing = tag.starts_with('/');
        let name: String = tag
            .trim_start_matches('/')
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect::<String>()
            .to_ascii_lowercase();
        match name.as_str() {
            "br" | "p" | "div" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                plain.push('\n');
            }
            "script" | "style" if !closing => {
                // ASCII lower case keeps every byte where it was.
                let close = format!("</{name}");
                match rest.to_ascii_lowercase().find(&close) {
                    Some(at) => rest = &rest[at..],
                    None => rest = "",
                }
            }
            _ => {}
        }
    }
    plain.push_str(rest);
    entities(&plain)
        .split('\n')
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|line| !line.is_empty())
        .collect()
}

/// The text with HTML character references turned into characters.
fn entities(text: &str) -> String {
    let mut plain = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        plain.push_str(&rest[..start]);
        rest = &rest[start..];
        let found = rest.find(';').filter(|&end| end <= 10).and_then(|end| {
            let character = match &rest[1..end] {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" => ' ',
                "ndash" => '–',
                "mdash" => '—',
                "lsquo" => '‘',
                "rsquo" => '’',
                "ldquo" => '“',
                "rdquo" => '”',
                code => {
                    let number = code.strip_prefix('#')?;
                    let point = match number.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => number.parse().ok()?,
                    };
                    char::from_u32(point).filter(|&character| character != '\0')?
                }
            };
            Some((character, end))
        });
        match found {
            Some((character, end)) => {
                plain.push(character);
                rest = &rest[end + 1..];
            }
            None => {
                plain.push('&');
                rest = &rest[1..];
            }
        }
    }
    plain.push_str(rest);
    plain
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_html_out_of_alert_text() {
        assert_eq!(
            plain_lines(
                "<style>p{color:red}</style><p>Bus&nbsp;stop &#8220;Main &amp; 1st&#x201D;<br/>is   closed.</p><SCRIPT>alert('<p>')</SCRIPT><ul><li>Use Elm&rsquo;s stop</li></ul>"
            ),
            ["Bus stop “Main & 1st”", "is closed.", "Use Elm’s stop"]
        );
        assert_eq!(
            plain_lines("Gaps < 10 min &amp; more<br>&unknown;"),
            ["Gaps < 10 min & more", "&unknown;"]
        );
        assert_eq!(plain_lines("<script>never closed"), Vec::<String>::new());
        assert_eq!(
            plain_lines("é<style>ÅÄ</style>ö &#x110000; &#0;"),
            ["éö &#x110000; &#0;"]
        );
    }

    #[test]
    fn prefers_english_then_any_language() {
        let of = |entries: &[(&str, Option<&str>)]| {
            text(Some(&TranslatedString {
                translation: entries
                    .iter()
                    .map(|&(text, language)| crate::gtfs::Translation {
                        text: text.to_owned(),
                        language: language.map(str::to_owned),
                    })
                    .collect(),
            }))
        };
        assert_eq!(
            of(&[("Fermé", Some("fr")), ("Closed", Some("en-CA"))]),
            "Closed"
        );
        assert_eq!(of(&[("Fermé", Some("fr")), ("Closed", None)]), "Closed");
        assert_eq!(of(&[("Stengt", Some("nb"))]), "Stengt");
        assert_eq!(of(&[]), "");
    }
}
