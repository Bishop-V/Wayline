//! A small in-memory cache with an expiry per entry and a cap on entries, for modules that
//! keep answers from an outside service for a while.

use std::{
    collections::HashMap,
    hash::Hash,
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};

pub struct Cache<K, V> {
    entries: Mutex<HashMap<K, (Instant, V)>>,
    capacity: usize,
}

impl<K, V> std::fmt::Debug for Cache<K, V> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Cache")
            .field("capacity", &self.capacity)
            .finish_non_exhaustive()
    }
}

impl<K: Eq + Hash + Clone, V: Clone> Cache<K, V> {
    /// An empty cache that holds at most `capacity` entries.
    pub fn new(capacity: usize) -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            capacity: capacity.max(1),
        }
    }

    /// The value for `key` if it hasn't expired, with how long it stays fresh.
    pub fn get(&self, key: &K) -> Option<(V, Duration)> {
        let entries = self.entries.lock().unwrap_or_else(PoisonError::into_inner);
        let (expires, value) = entries.get(key)?;
        let left = expires.checked_duration_since(Instant::now())?;
        Some((value.clone(), left))
    }

    /// Keeps `value` for `fresh_for`. When full, expired entries go first, then the entry that
    /// expires soonest.
    pub fn insert(&self, key: K, value: V, fresh_for: Duration) {
        let mut entries = self.entries.lock().unwrap_or_else(PoisonError::into_inner);
        if entries.len() >= self.capacity && !entries.contains_key(&key) {
            let now = Instant::now();
            entries.retain(|_, (expires, _)| *expires > now);
            if entries.len() >= self.capacity
                && let Some(soonest) = entries
                    .iter()
                    .min_by_key(|(_, (expires, _))| *expires)
                    .map(|(key, _)| key.clone())
            {
                entries.remove(&soonest);
            }
        }
        entries.insert(key, (Instant::now() + fresh_for, value));
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::Cache;

    #[test]
    fn keeps_values_until_they_expire_and_stays_within_its_cap() {
        let cache = Cache::new(2);
        cache.insert("a", 1, Duration::from_secs(60));
        cache.insert("b", 2, Duration::from_secs(120));
        cache.insert("c", 3, Duration::from_secs(180));
        assert!(cache.get(&"a").is_none(), "the soonest to expire made room");
        assert_eq!(cache.get(&"b").map(|(value, _)| value), Some(2));
        assert_eq!(cache.get(&"c").map(|(value, _)| value), Some(3));
        cache.insert("d", 4, Duration::ZERO);
        assert!(cache.get(&"d").is_none(), "an expired value isn't served");
    }
}
