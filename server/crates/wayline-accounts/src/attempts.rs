use std::{
    collections::HashMap,
    hash::{BuildHasher, Hash, RandomState},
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
        if now.duration_since(state.rotated) >= ROTATE {
            state.hasher = RandomState::new();
            state.rotated = now;
            state.seen.clear();
        }
        work(&mut state)
    }

    /// Whether `key` has used up its attempts for now.
    pub(crate) fn blocked(&self, key: &(impl Hash + ?Sized)) -> bool {
        self.blocked_at(key, Instant::now())
    }

    fn blocked_at(&self, key: &(impl Hash + ?Sized), now: Instant) -> bool {
        self.with(now, |state| {
            let hashed = state.hasher.hash_one(key);
            state.seen.get(&hashed).is_some_and(|entry| {
                now.duration_since(entry.start) <= self.window && entry.count >= self.limit
            })
        })
    }

    /// Counts one attempt for `key`.
    pub(crate) fn count(&self, key: &(impl Hash + ?Sized)) {
        self.count_at(key, Instant::now());
    }

    fn count_at(&self, key: &(impl Hash + ?Sized), now: Instant) {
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
                        .min_by_key(|(_, entry)| entry.start)
                        .map(|(key, _)| *key)
                {
                    state.seen.remove(&oldest);
                }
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

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::Attempts;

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
