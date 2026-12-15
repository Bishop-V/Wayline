use std::{
    collections::HashMap,
    hash::{BuildHasher, RandomState},
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

const WINDOW: Duration = Duration::from_secs(60);
/// The secret behind the visitor keys is replaced this often, so a key can't follow a visitor
/// from one day to the next.
const ROTATE: Duration = Duration::from_secs(24 * 60 * 60);

/// A per-visitor request limit over one-minute windows.
///
/// Visitors are counted by a keyed hash of their address, never the address itself. The key
/// lives only in memory and is replaced daily, and counts are dropped as each window ends.
#[derive(Debug)]
pub struct RateLimiter {
    per_minute: u32,
    state: Mutex<State>,
}

#[derive(Debug)]
struct State {
    hasher: RandomState,
    rotated: Instant,
    window_start: Instant,
    counts: HashMap<u64, u32>,
}

/// What the limiter decided about one request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    /// Go ahead.
    Allowed {
        /// The limit per window.
        limit: u32,
        /// Requests left in this window.
        remaining: u32,
        /// Seconds until the window resets.
        reset_secs: u64,
    },
    /// Over the limit.
    Limited {
        /// The limit per window.
        limit: u32,
        /// Seconds until the visitor may try again.
        retry_after_secs: u64,
    },
}

impl RateLimiter {
    /// A limiter allowing `per_minute` requests per visitor per minute.
    pub fn new(per_minute: u32) -> Self {
        let now = Instant::now();
        Self {
            per_minute,
            state: Mutex::new(State {
                hasher: RandomState::new(),
                rotated: now,
                window_start: now,
                counts: HashMap::new(),
            }),
        }
    }

    /// Counts one request from `visitor` and decides whether it may go ahead.
    pub fn check(&self, visitor: IpAddr) -> Decision {
        self.check_at(visitor, Instant::now())
    }

    fn check_at(&self, visitor: IpAddr, now: Instant) -> Decision {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if now.duration_since(state.rotated) >= ROTATE {
            state.hasher = RandomState::new();
            state.rotated = now;
            state.counts.clear();
        }
        if now.duration_since(state.window_start) >= WINDOW {
            state.window_start = now;
            state.counts.clear();
        }
        let reset_secs = WINDOW
            .saturating_sub(now.duration_since(state.window_start))
            .as_secs()
            .max(1);
        let key = state.hasher.hash_one(visitor);
        let count = state.counts.entry(key).or_insert(0);
        if *count >= self.per_minute {
            return Decision::Limited {
                limit: self.per_minute,
                retry_after_secs: reset_secs,
            };
        }
        *count += 1;
        Decision::Allowed {
            limit: self.per_minute,
            remaining: self.per_minute - *count,
            reset_secs,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        net::{IpAddr, Ipv4Addr},
        time::{Duration, Instant},
    };

    use super::{Decision, RateLimiter};

    const ONE: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 0, 2, 1));
    const TWO: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 0, 2, 2));

    #[test]
    fn limits_each_visitor_separately_and_resets() {
        let limiter = RateLimiter::new(2);
        let start = Instant::now();
        assert!(matches!(
            limiter.check_at(ONE, start),
            Decision::Allowed { remaining: 1, .. }
        ));
        assert!(matches!(
            limiter.check_at(ONE, start),
            Decision::Allowed { remaining: 0, .. }
        ));
        assert!(matches!(
            limiter.check_at(ONE, start),
            Decision::Limited { .. }
        ));
        assert!(matches!(
            limiter.check_at(TWO, start),
            Decision::Allowed { .. }
        ));
        let later = start + Duration::from_secs(61);
        assert!(matches!(
            limiter.check_at(ONE, later),
            Decision::Allowed { remaining: 1, .. }
        ));
    }
}
