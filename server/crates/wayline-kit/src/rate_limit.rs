use std::{
    collections::HashMap,
    hash::{BuildHasher, RandomState},
    net::{IpAddr, Ipv6Addr},
    sync::Mutex,
    time::{Duration, Instant},
};

const WINDOW: Duration = Duration::from_secs(60);
/// The secret behind the visitor keys is replaced this often, so a key can't follow a visitor
/// from one day to the next.
const ROTATE: Duration = Duration::from_secs(24 * 60 * 60);
/// When clearing a map larger than this after a window reset, release the excess allocation.
const SHRINK_THRESHOLD: usize = 4_096;
/// The most visitors counted in one window, so a flood from many addresses can't grow the
/// table without end.
const MAX_VISITORS: usize = 100_000;
/// The counters that further new visitors share once the table is full.
const SHARED_COUNTERS: usize = 4_096;

fn visitor_key(address: IpAddr) -> IpAddr {
    match address {
        IpAddr::V4(_) => address,
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => {
                let network = u128::from(v6) & !((1_u128 << 64) - 1);
                IpAddr::V6(Ipv6Addr::from(network))
            }
        },
    }
}

/// A per-visitor request limit over one-minute windows.
///
/// Visitors are counted by a keyed hash of their address or IPv6 /64 network, never the address
/// itself. The key lives only in memory and is replaced daily, and counts are dropped as each
/// window ends. Once 100,000 visitors have been counted in a window, further new ones share
/// 4,096 counters until the next, so they are still limited, though some share a limit.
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
    /// Empty until the table first fills.
    shared: Vec<u32>,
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

fn clear_and_shrink(counts: &mut HashMap<u64, u32>) {
    counts.clear();
    if counts.capacity() > SHRINK_THRESHOLD {
        counts.shrink_to(1_024);
    }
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
                shared: Vec::new(),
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
            clear_and_shrink(&mut state.counts);
            state.shared.fill(0);
        }
        if now.duration_since(state.window_start) >= WINDOW {
            state.window_start = now;
            clear_and_shrink(&mut state.counts);
            state.shared.fill(0);
        }
        let reset_secs = WINDOW
            .saturating_sub(now.duration_since(state.window_start))
            .as_secs()
            .max(1);
        let key = state.hasher.hash_one(visitor_key(visitor));
        let state = &mut *state;
        let count = if state.counts.len() >= MAX_VISITORS && !state.counts.contains_key(&key) {
            state.shared.resize(SHARED_COUNTERS, 0);
            let slot = usize::try_from(key % SHARED_COUNTERS as u64).unwrap_or_default();
            &mut state.shared[slot]
        } else {
            state.counts.entry(key).or_insert(0)
        };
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
        net::{IpAddr, Ipv4Addr, Ipv6Addr},
        time::{Duration, Instant},
    };

    use super::{Decision, RateLimiter};

    const ONE: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 0, 2, 1));
    const TWO: IpAddr = IpAddr::V4(Ipv4Addr::new(192, 0, 2, 2));
    const IPV6_ONE: IpAddr = IpAddr::V6(Ipv6Addr::new(0x2001, 0xdb8, 1, 2, 0xaaaa, 0, 0, 1));
    const IPV6_SAME_NETWORK: IpAddr =
        IpAddr::V6(Ipv6Addr::new(0x2001, 0xdb8, 1, 2, 0xbbbb, 0, 0, 9));
    const IPV6_OTHER_NETWORK: IpAddr = IpAddr::V6(Ipv6Addr::new(0x2001, 0xdb8, 1, 3, 0, 0, 0, 1));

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

    #[test]
    fn limits_ipv6_visitors_by_their_network() {
        let limiter = RateLimiter::new(1);
        let start = Instant::now();

        assert!(matches!(
            limiter.check_at(IPV6_ONE, start),
            Decision::Allowed { .. }
        ));
        assert!(matches!(
            limiter.check_at(IPV6_SAME_NETWORK, start),
            Decision::Limited { .. }
        ));
        assert!(matches!(
            limiter.check_at(IPV6_OTHER_NETWORK, start),
            Decision::Allowed { .. }
        ));
    }

    #[test]
    fn counts_ipv4_mapped_ipv6_as_ipv4() {
        let limiter = RateLimiter::new(1);
        let start = Instant::now();
        let mapped = "::ffff:192.0.2.1"
            .parse()
            .expect("an IPv4-mapped IPv6 address");

        assert!(matches!(
            limiter.check_at(mapped, start),
            Decision::Allowed { .. }
        ));
        assert!(matches!(
            limiter.check_at(ONE, start),
            Decision::Limited { .. }
        ));
    }

    #[test]
    fn still_limits_new_visitors_when_the_table_is_full() {
        use std::sync::PoisonError;

        let limiter = RateLimiter::new(1);
        let start = Instant::now();
        assert!(matches!(
            limiter.check_at(ONE, start),
            Decision::Allowed { .. }
        ));
        {
            let mut state = limiter.state.lock().unwrap_or_else(PoisonError::into_inner);
            let mut filler = 0_u64;
            while state.counts.len() < super::MAX_VISITORS {
                state.counts.insert(filler, 1);
                filler += 1;
            }
        }
        // A new visitor is counted in a shared counter, and limited like anyone else.
        assert!(matches!(
            limiter.check_at(TWO, start),
            Decision::Allowed { .. }
        ));
        assert!(matches!(
            limiter.check_at(TWO, start),
            Decision::Limited { .. }
        ));
        assert!(matches!(
            limiter.check_at(ONE, start),
            Decision::Limited { .. }
        ));
        {
            let state = limiter.state.lock().unwrap_or_else(PoisonError::into_inner);
            assert_eq!(state.counts.len(), super::MAX_VISITORS);
            assert_eq!(state.shared.len(), super::SHARED_COUNTERS);
        }
        let later = start + Duration::from_secs(61);
        assert!(matches!(
            limiter.check_at(TWO, later),
            Decision::Allowed { .. }
        ));
    }

    #[test]
    fn shrinks_after_window_reset() {
        use std::sync::PoisonError;

        let limiter = RateLimiter::new(5);
        let start = Instant::now();
        assert!(matches!(
            limiter.check_at(ONE, start),
            Decision::Allowed { .. }
        ));
        {
            let mut state = limiter.state.lock().unwrap_or_else(PoisonError::into_inner);
            for i in 0..50_000_u64 {
                state.counts.insert(i, 1);
            }
        }
        let later = start + Duration::from_secs(61);
        assert!(matches!(
            limiter.check_at(ONE, later),
            Decision::Allowed { .. }
        ));
        let state = limiter.state.lock().unwrap_or_else(PoisonError::into_inner);
        assert!(state.counts.capacity() <= super::SHRINK_THRESHOLD);
    }
}
