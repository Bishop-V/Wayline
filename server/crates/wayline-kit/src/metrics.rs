use std::{collections::BTreeMap, fmt::Write as _, sync::Mutex, time::Duration};

use crate::UpstreamOutcome;

/// Request counts and durations by route template and status class, and outbound calls by
/// upstream and outcome.
///
/// Labels are only the route template (`/api/wayline/v1/places/{id}`), the method, the status
/// class and the upstream's fixed name, never the path a visitor asked for or a URL called, so
/// no query text, coordinates or ids end up in metrics.
#[derive(Debug, Default)]
pub struct Metrics {
    requests: Mutex<BTreeMap<String, BTreeMap<String, [Totals; 4]>>>,
    upstream_calls: Mutex<BTreeMap<(&'static str, UpstreamOutcome), u64>>,
    breaker_opened: Mutex<BTreeMap<&'static str, u64>>,
}

#[derive(Debug, Default, Clone, Copy)]
struct Totals {
    count: u64,
    seconds: f64,
}

/// The first digit of an HTTP status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum StatusClass {
    /// 1xx and 2xx.
    Success,
    /// 3xx.
    Redirect,
    /// 4xx.
    ClientError,
    /// 5xx.
    ServerError,
}

impl StatusClass {
    const ALL: [Self; 4] = [
        Self::Success,
        Self::Redirect,
        Self::ClientError,
        Self::ServerError,
    ];

    /// The class of a status code.
    pub fn of(status: u16) -> Self {
        match status {
            300..=399 => Self::Redirect,
            400..=499 => Self::ClientError,
            500.. => Self::ServerError,
            _ => Self::Success,
        }
    }

    fn index(self) -> usize {
        match self {
            Self::Success => 0,
            Self::Redirect => 1,
            Self::ClientError => 2,
            Self::ServerError => 3,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Success => "2xx",
            Self::Redirect => "3xx",
            Self::ClientError => "4xx",
            Self::ServerError => "5xx",
        }
    }
}

impl Metrics {
    /// Records one finished request. `route` must be a route template or a fixed word such as
    /// `unmatched`, never the requested path.
    pub fn record(&self, method: &str, route: &str, status: StatusClass, took: Duration) {
        let mut requests = self
            .requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let slot = status.index();
        let secs = took.as_secs_f64();
        if let Some(by_method) = requests.get_mut(route) {
            if let Some(slots) = by_method.get_mut(method) {
                slots[slot].count += 1;
                slots[slot].seconds += secs;
                return;
            }
            let mut slots = [Totals::default(); 4];
            slots[slot] = Totals {
                count: 1,
                seconds: secs,
            };
            by_method.insert(method.to_owned(), slots);
            return;
        }
        let mut slots = [Totals::default(); 4];
        slots[slot] = Totals {
            count: 1,
            seconds: secs,
        };
        let mut by_method = BTreeMap::new();
        by_method.insert(method.to_owned(), slots);
        requests.insert(route.to_owned(), by_method);
    }

    /// Records one outbound call to the upstream with this fixed name.
    pub fn record_upstream(&self, upstream: &'static str, outcome: UpstreamOutcome) {
        *self
            .upstream_calls
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .entry((upstream, outcome))
            .or_default() += 1;
    }

    /// Records that an upstream's circuit breaker opened.
    pub fn record_breaker_open(&self, upstream: &'static str) {
        *self
            .breaker_opened
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .entry(upstream)
            .or_default() += 1;
    }

    /// The metrics in Prometheus text format.
    pub fn render(&self) -> String {
        let requests = self
            .requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut out = String::new();
        out.push_str("# HELP wayline_http_requests_total Requests answered.\n");
        out.push_str("# TYPE wayline_http_requests_total counter\n");
        for (route, by_method) in requests.iter() {
            for (method, slots) in by_method {
                for status in StatusClass::ALL {
                    let totals = slots[status.index()];
                    if totals.count == 0 {
                        continue;
                    }
                    let _ = writeln!(
                        out,
                        "wayline_http_requests_total{{route=\"{route}\",method=\"{method}\",status=\"{}\"}} {}",
                        status.label(),
                        totals.count
                    );
                }
            }
        }
        out.push_str("# HELP wayline_http_request_seconds_total Time spent answering requests.\n");
        out.push_str("# TYPE wayline_http_request_seconds_total counter\n");
        for (route, by_method) in requests.iter() {
            for (method, slots) in by_method {
                for status in StatusClass::ALL {
                    let totals = slots[status.index()];
                    if totals.count == 0 {
                        continue;
                    }
                    let _ = writeln!(
                        out,
                        "wayline_http_request_seconds_total{{route=\"{route}\",method=\"{method}\",status=\"{}\"}} {}",
                        status.label(),
                        totals.seconds
                    );
                }
            }
        }
        drop(requests);
        let calls = self
            .upstream_calls
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !calls.is_empty() {
            out.push_str("# HELP wayline_upstream_requests_total Calls to outside services.\n");
            out.push_str("# TYPE wayline_upstream_requests_total counter\n");
            for ((upstream, outcome), count) in calls.iter() {
                let _ = writeln!(
                    out,
                    "wayline_upstream_requests_total{{upstream=\"{upstream}\",outcome=\"{}\"}} {count}",
                    outcome.label()
                );
            }
        }
        drop(calls);
        let opened = self
            .breaker_opened
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !opened.is_empty() {
            out.push_str(
                "# HELP wayline_upstream_breaker_opened_total Times a service was paused after failures.\n",
            );
            out.push_str("# TYPE wayline_upstream_breaker_opened_total counter\n");
            for (upstream, count) in opened.iter() {
                let _ = writeln!(
                    out,
                    "wayline_upstream_breaker_opened_total{{upstream=\"{upstream}\"}} {count}"
                );
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::{Metrics, StatusClass};

    #[test]
    fn renders_counts_by_template() {
        let metrics = Metrics::default();
        metrics.record(
            "GET",
            "/healthz",
            StatusClass::of(200),
            Duration::from_millis(5),
        );
        metrics.record(
            "GET",
            "/healthz",
            StatusClass::of(204),
            Duration::from_millis(5),
        );
        metrics.record("GET", "unmatched", StatusClass::of(404), Duration::ZERO);
        let text = metrics.render();
        assert!(text.contains(
            "wayline_http_requests_total{route=\"/healthz\",method=\"GET\",status=\"2xx\"} 2"
        ));
        assert!(text.contains("status=\"4xx\"} 1"));
    }
}
