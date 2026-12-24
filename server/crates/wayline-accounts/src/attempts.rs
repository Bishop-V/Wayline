use std::{
    collections::HashMap,
    hash::{BuildHasher, Hash, RandomState},
    net::{IpAddr, Ipv6Addr},
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};

/// The secret behind the keys is replaced this often, so a key can't follow a visitor or a
/// username from one day to the next.
const ROTATE: Duration = Duration::from_secs(24 * 60 * 60);
/// At most this many keys are kept, so a flood of new keys can't use up memory.
const MOST_KEYS: usize = 10_000;

/// Counts attempts per key over a window that starts at the first attempt, so guessing
/// passwords stays slow.
///
/// Keys are visitor addresses or usernames. Only a keyed hash of each is kept, in memory, with
/// the key replaced daily.
#[derive(Debug)]
pub(crate) struct Attempts {
    limit: u32,
    window: Duration,
    state: Mutex<State>,
}

#[derive(Debug)]
struct State {
    hasher: RandomState,
    rotated: Instant,
    seen: HashMap<u64, Entry>,
}

#[derive(Debug, Clone, Copy)]
struct Entry {
    start: Instant,
    count: u32,
}

impl Attempts {
    /// Allows `limit` attempts per key in each `window`.
    pub(crate) fn new(limit: u32, window: Duration) -> Self {
        Self {
            limit,
            window,
            state: Mutex::new(State {
                hasher: RandomState::new(),
                rotated: Instant::now(),
                seen: HashMap::new(),
            }),
        }
    }

    fn with<T>(&self, now: Instant, work: impl FnOnce(&mut State) -> T) -> T {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        // A new secret makes every old key unreadable, so all counts start again at once. A
        // visitor who knows when that happens gets a fresh allowance then, at most once a day,
        // which is the price of keeping nothing that could follow them between days.
        if now.duration_since(state.rotated) >= ROTATE {
            state.hasher = RandomState::new();
            state.rotated = now;
            state.seen.clear();
        }
        work(&mut state)
    }

    /// Whether `key` has used up its attempts for now.
    #[cfg(test)]
    fn blocked_at(&self, key: &(impl Hash + ?Sized), now: Instant) -> bool {
        self.with(now, |state| {
            let hashed = state.hasher.hash_one(key);
            state.seen.get(&hashed).is_some_and(|entry| {
                now.duration_since(entry.start) <= self.window && entry.count >= self.limit
            })
        })
    }

    /// Counts one attempt for `key`, whether or not it has any left.
    #[cfg(test)]
    fn count_at(&self, key: &(impl Hash + ?Sized), now: Instant) {
        self.add_at(key, now, None);
    }

    /// Counts one attempt for `key` if it has any left, checking and counting in one step, so
    /// requests that arrive together can't all pass the check before any of them is counted.
    /// Gives `false`, and counts nothing, when `key` has used up its attempts.
    pub(crate) fn reserve(&self, key: &(impl Hash + ?Sized)) -> bool {
        self.reserve_at(key, Instant::now())
    }

    fn reserve_at(&self, key: &(impl Hash + ?Sized), now: Instant) -> bool {
        self.add_at(key, now, Some(self.limit))
    }

    /// Adds one attempt, unless `limit` is given and already reached. Gives whether it added.
    fn add_at(&self, key: &(impl Hash + ?Sized), now: Instant, limit: Option<u32>) -> bool {
        self.with(now, |state| {
            let hashed = state.hasher.hash_one(key);
            let window = self.window;
            let entry = state.seen.entry(hashed).or_insert(Entry {
                start: now,
                count: 0,
            });
            if now.duration_since(entry.start) > window {
                *entry = Entry {
                    start: now,
                    count: 0,
                };
            }
            if limit.is_some_and(|limit| entry.count >= limit) {
                return false;
            }
            entry.count = entry.count.saturating_add(1);
            if state.seen.len() > MOST_KEYS {
                state
                    .seen
                    .retain(|_, entry| now.duration_since(entry.start) <= window);
                if state.seen.len() > MOST_KEYS
                    && let Some(oldest) = state
                        .seen
                        .iter()
                        .filter(|(key, _)| **key != hashed)
                        // The fewest attempts go first, so many new keys don't push out
                        // the count of a key that has been tried again and again.
                        .min_by_key(|(_, entry)| (entry.count, entry.start))
                        .map(|(key, _)| *key)
                {
                    state.seen.remove(&oldest);
                }
            }
            true
        })
    }

    /// Gives back one attempt that [`Attempts::reserve`] took, when it turned out not to count,
    /// such as a sign-in that succeeded.
    pub(crate) fn release(&self, key: &(impl Hash + ?Sized)) {
        self.with(Instant::now(), |state| {
            let hashed = state.hasher.hash_one(key);
            if let Some(entry) = state.seen.get_mut(&hashed) {
                entry.count = entry.count.saturating_sub(1);
            }
        });
    }

    /// Forgets `key`'s attempts, after a successful sign-in.
    pub(crate) fn clear(&self, key: &(impl Hash + ?Sized)) {
        self.with(Instant::now(), |state| {
            let hashed = state.hasher.hash_one(key);
            state.seen.remove(&hashed);
        });
    }
}

/// The address that limits are counted by. One home or phone usually has a whole IPv6 /64
/// network, so an IPv6 address counts by its first 64 bits; an IPv4 address written as IPv6
/// counts as the IPv4 address.
pub(crate) fn visitor_key(address: IpAddr) -> IpAddr {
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

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::Attempts;

    #[test]
    fn reserving_counts_only_while_attempts_are_left() {
        let attempts = Attempts::new(2, Duration::from_secs(60));
        let start = Instant::now();
        assert!(attempts.reserve_at("carmen", start));
        assert!(attempts.reserve_at("carmen", start));
        assert!(!attempts.reserve_at("carmen", start));
        assert!(attempts.blocked_at("carmen", start));
        attempts.release("carmen");
        assert!(!attempts.blocked_at("carmen", start));
        assert!(attempts.reserve_at("carmen", start));
        assert!(attempts.reserve_at("carmen", start + Duration::from_secs(61)));
    }

    #[test]
    fn many_new_keys_do_not_push_out_a_count() {
        let attempts = Attempts::new(3, Duration::from_secs(600));
        let start = Instant::now();
        for _ in 0..3 {
            attempts.count_at("carmen", start);
        }
        for other in 0..super::MOST_KEYS + 10 {
            attempts.count_at(&other, start + Duration::from_secs(1));
        }
        assert!(attempts.blocked_at("carmen", start + Duration::from_secs(2)));
    }

    #[test]
    fn ipv6_visitors_are_counted_by_their_network() {
        use std::net::IpAddr;
        let key = |text: &str| super::visitor_key(text.parse::<IpAddr>().expect("an address"));
        assert_eq!(key("2001:db8:1:2:aaaa::1"), key("2001:db8:1:2:bbbb::9"));
        assert_ne!(key("2001:db8:1:2::1"), key("2001:db8:1:3::1"));
        assert_eq!(key("::ffff:192.0.2.7"), key("192.0.2.7"));
        assert_ne!(key("192.0.2.7"), key("192.0.2.8"));
    }

    #[test]
    fn blocks_after_the_limit_until_the_window_ends() {
        let attempts = Attempts::new(2, Duration::from_secs(60));
        let start = Instant::now();
        assert!(!attempts.blocked_at("carmen", start));
        attempts.count_at("carmen", start);
        attempts.count_at("carmen", start);
        assert!(attempts.blocked_at("carmen", start));
        assert!(!attempts.blocked_at("dana", start));
        let later = start + Duration::from_secs(61);
        assert!(!attempts.blocked_at("carmen", later));
        attempts.count_at("carmen", later);
        assert!(!attempts.blocked_at("carmen", later));
        attempts.clear("carmen");
        attempts.count_at("carmen", later);
        assert!(!attempts.blocked_at("carmen", later));
    }
}
