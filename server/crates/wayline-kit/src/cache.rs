//! A small in-memory cache with an expiry per entry and a cap on entries, for modules that
//! keep answers from an outside service for a while.

use std::{
    collections::{BTreeMap, HashMap},
    hash::Hash,
    sync::{PoisonError, RwLock},
    time::{Duration, Instant},
};

struct Inner<K, V> {
    entries: HashMap<K, (Instant, u64, V)>,
    order: BTreeMap<(Instant, u64), K>,
    next_id: u64,
}

pub struct Cache<K, V> {
    inner: RwLock<Inner<K, V>>,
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
            inner: RwLock::new(Inner {
                entries: HashMap::new(),
                order: BTreeMap::new(),
                next_id: 0,
            }),
            capacity: capacity.max(1),
        }
    }

    /// The value for `key` if it hasn't expired, with how long it stays fresh.
    pub fn get(&self, key: &K) -> Option<(V, Duration)> {
        let inner = self.inner.read().unwrap_or_else(PoisonError::into_inner);
        let (expires, _, value) = inner.entries.get(key)?;
        let left = expires.checked_duration_since(Instant::now())?;
        Some((value.clone(), left))
    }

    /// Keeps `value` for `fresh_for`. When full, expired entries go first, then the entry that
    /// expires soonest.
    pub fn insert(&self, key: K, value: V, fresh_for: Duration) {
        let mut inner = self.inner.write().unwrap_or_else(PoisonError::into_inner);
        let now = Instant::now();
        if let Some((old_exp, old_id, _)) = inner.entries.remove(&key) {
            inner.order.remove(&(old_exp, old_id));
        }
        while inner.entries.len() >= self.capacity {
            let Some((_, evicted)) = inner.order.pop_first() else {
                break;
            };
            inner.entries.remove(&evicted);
        }
        let id = inner.next_id;
        inner.next_id = inner.next_id.wrapping_add(1);
        let expires = now + fresh_for;
        inner.order.insert((expires, id), key.clone());
        inner.entries.insert(key, (expires, id, value));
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

    #[test]
    fn updating_a_key_replaces_its_old_expiry_entry() {
        let cache = Cache::new(2);
        cache.insert("a", 1, Duration::from_secs(10));
        cache.insert("b", 2, Duration::from_secs(60));
        cache.insert("a", 10, Duration::from_secs(120));
        cache.insert("c", 3, Duration::from_secs(180));
        assert!(cache.get(&"b").is_none(), "b now expires soonest");
        assert_eq!(cache.get(&"a").map(|(value, _)| value), Some(10));
        assert_eq!(cache.get(&"c").map(|(value, _)| value), Some(3));
    }
}
