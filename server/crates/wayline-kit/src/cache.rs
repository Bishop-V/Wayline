//! A small in-memory cache with an expiry per entry and a cap on entries, for modules that
//! keep answers from an outside service for a while.
//!
//! [`Cache::get_or_fetch`] also joins callers that miss at the same moment: one asks the outside
//! service and the others wait for its answer, so ten visitors opening one place make one call.

use std::{
    collections::{BTreeMap, HashMap},
    convert::Infallible,
    future::Future,
    hash::Hash,
    sync::{Arc, Mutex, PoisonError, RwLock},
    time::{Duration, Instant},
};

use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard};

/// How long modules remember that an outside service failed for a key: long enough that a
/// crowd arriving at once asks once, short enough that a passing failure soon clears.
pub const FAILURE_MEMORY: Duration = Duration::from_secs(5);

struct Inner<K, V> {
    entries: HashMap<K, (Instant, u64, V)>,
    order: BTreeMap<(Instant, u64), K>,
    next_id: u64,
}

/// Answers kept by key until they expire. `E` is the error a fetch can end in, remembered for a
/// few seconds when [`Cache::remember_failures`] says so.
pub struct Cache<K, V, E = Infallible> {
    inner: RwLock<Inner<K, V>>,
    failures: Mutex<HashMap<K, (Instant, E)>>,
    capacity: usize,
    failure_memory: Duration,
    flights: Flights<K>,
}

impl<K, V, E> std::fmt::Debug for Cache<K, V, E> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Cache")
            .field("capacity", &self.capacity)
            .finish_non_exhaustive()
    }
}

impl<K: Eq + Hash + Clone, V: Clone, E: Clone> Cache<K, V, E> {
    /// An empty cache that holds at most `capacity` entries.
    pub fn new(capacity: usize) -> Self {
        Self {
            inner: RwLock::new(Inner {
                entries: HashMap::new(),
                order: BTreeMap::new(),
                next_id: 0,
            }),
            failures: Mutex::new(HashMap::new()),
            capacity: capacity.max(1),
            failure_memory: Duration::ZERO,
            flights: Flights::default(),
        }
    }

    /// Remembers a failed fetch for `for_how_long`, so callers in that time get the same error
    /// without asking the outside service again.
    #[must_use]
    pub fn remember_failures(mut self, for_how_long: Duration) -> Self {
        self.failure_memory = for_how_long;
        self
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

    /// The value for `key`, from the cache or from `fetch`, which returns the value and how long
    /// it stays fresh. Callers that miss at the same time share one fetch: the first runs it and
    /// the rest wait, then read its answer. If the first caller goes away before its fetch ends,
    /// the next one fetches instead, so nobody waits forever.
    pub async fn get_or_fetch<F, Fut>(&self, key: K, fetch: F) -> Result<(V, Duration), E>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<(V, Duration), E>>,
    {
        if let Some(hit) = self.get(&key) {
            return Ok(hit);
        }
        let _flight = self.flights.hold(key.clone()).await;
        // Whoever held the flight before may have fetched it, or failed to.
        if let Some(hit) = self.get(&key) {
            return Ok(hit);
        }
        if let Some(error) = self.recent_failure(&key) {
            return Err(error);
        }
        match fetch().await {
            Ok((value, fresh_for)) => {
                self.insert(key, value.clone(), fresh_for);
                Ok((value, fresh_for))
            }
            Err(error) => {
                if !self.failure_memory.is_zero() {
                    let mut failures = self.failures.lock().unwrap_or_else(PoisonError::into_inner);
                    make_room(&mut failures, &key, self.capacity);
                    failures.insert(key, (Instant::now() + self.failure_memory, error.clone()));
                }
                Err(error)
            }
        }
    }

    fn recent_failure(&self, key: &K) -> Option<E> {
        let failures = self.failures.lock().unwrap_or_else(PoisonError::into_inner);
        let (until, error) = failures.get(key)?;
        (*until > Instant::now()).then(|| error.clone())
    }
}

/// Drops expired failures, then the one that expires soonest, when a new key wouldn't fit.
fn make_room<K: Eq + Hash + Clone, T>(
    entries: &mut HashMap<K, (Instant, T)>,
    key: &K,
    capacity: usize,
) {
    if entries.len() >= capacity && !entries.contains_key(key) {
        let now = Instant::now();
        entries.retain(|_, (expires, _)| *expires > now);
        if entries.len() >= capacity
            && let Some(soonest) = entries
                .iter()
                .min_by_key(|(_, (expires, _))| *expires)
                .map(|(key, _)| key.clone())
        {
            entries.remove(&soonest);
        }
    }
}

/// Lets one task at a time work on a key, for modules that fetch something the cache can't key
/// by one value, such as several grid cells in one call.
pub struct Flights<K> {
    locks: Mutex<HashMap<K, Arc<AsyncMutex<()>>>>,
}

impl<K> Default for Flights<K> {
    fn default() -> Self {
        Self {
            locks: Mutex::new(HashMap::new()),
        }
    }
}

impl<K> std::fmt::Debug for Flights<K> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Flights").finish_non_exhaustive()
    }
}

impl<K: Eq + Hash + Clone> Flights<K> {
    /// Waits until no other task holds `key`, then holds it until the returned value is
    /// dropped, also when the task is cancelled.
    pub async fn hold(&self, key: K) -> Flight<'_, K> {
        let lock = Arc::clone(
            self.locks
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .entry(key.clone())
                .or_default(),
        );
        let guard = Arc::clone(&lock).lock_owned().await;
        Flight {
            flights: self,
            key,
            lock,
            guard: Some(guard),
        }
    }

    /// How many keys are held or waited on.
    pub fn len(&self) -> usize {
        self.locks
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }

    /// Whether no key is held or waited on.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// A key held by one task; see [`Flights::hold`].
pub struct Flight<'a, K: Eq + Hash + Clone> {
    flights: &'a Flights<K>,
    key: K,
    lock: Arc<AsyncMutex<()>>,
    guard: Option<OwnedMutexGuard<()>>,
}

impl<K: Eq + Hash + Clone> std::fmt::Debug for Flight<'_, K> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Flight").finish_non_exhaustive()
    }
}

impl<K: Eq + Hash + Clone> Drop for Flight<'_, K> {
    fn drop(&mut self) {
        drop(self.guard.take());
        let mut locks = self
            .flights
            .locks
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        // The map's copy and this one: nobody else holds or waits for the key.
        if Arc::strong_count(&self.lock) == 2 {
            locks.remove(&self.key);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
        time::Duration,
    };

    use super::Cache;

    #[test]
    fn keeps_values_until_they_expire_and_stays_within_its_cap() {
        let cache: Cache<_, _> = Cache::new(2);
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
        let cache: Cache<_, _> = Cache::new(2);
        cache.insert("a", 1, Duration::from_secs(10));
        cache.insert("b", 2, Duration::from_secs(60));
        cache.insert("a", 10, Duration::from_secs(120));
        cache.insert("c", 3, Duration::from_secs(180));
        assert!(cache.get(&"b").is_none(), "b now expires soonest");
        assert_eq!(cache.get(&"a").map(|(value, _)| value), Some(10));
        assert_eq!(cache.get(&"c").map(|(value, _)| value), Some(3));
    }

    #[tokio::test]
    async fn callers_that_miss_together_share_one_fetch() {
        let cache: Arc<Cache<&str, u32, &str>> = Arc::new(Cache::new(8));
        let calls = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();
        for _ in 0..50 {
            let cache = Arc::clone(&cache);
            let calls = Arc::clone(&calls);
            tasks.push(tokio::spawn(async move {
                cache
                    .get_or_fetch("place", || async {
                        calls.fetch_add(1, Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        Ok((7, Duration::from_secs(60)))
                    })
                    .await
            }));
        }
        for task in tasks {
            let (value, _) = task.await.expect("the task ends").expect("a value");
            assert_eq!(value, 7);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(cache.flights.is_empty(), "nothing is left held");
    }

    #[tokio::test]
    async fn a_failure_is_shared_and_remembered_for_a_moment() {
        let cache: Arc<Cache<&str, u32, &str>> =
            Arc::new(Cache::new(8).remember_failures(Duration::from_millis(200)));
        let calls = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();
        for _ in 0..20 {
            let cache = Arc::clone(&cache);
            let calls = Arc::clone(&calls);
            tasks.push(tokio::spawn(async move {
                cache
                    .get_or_fetch("place", || async {
                        calls.fetch_add(1, Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(20)).await;
                        Err("down")
                    })
                    .await
            }));
        }
        for task in tasks {
            assert_eq!(task.await.expect("the task ends"), Err("down"));
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        tokio::time::sleep(Duration::from_millis(250)).await;
        let again = cache
            .get_or_fetch("place", || async { Ok((1, Duration::from_secs(1))) })
            .await;
        assert_eq!(again, Ok((1, Duration::from_secs(1))));
    }

    #[tokio::test]
    async fn the_next_caller_fetches_when_the_first_goes_away() {
        let cache: Arc<Cache<&str, u32, &str>> = Arc::new(Cache::new(8));
        let first = {
            let cache = Arc::clone(&cache);
            tokio::spawn(async move {
                cache
                    .get_or_fetch("place", || async {
                        tokio::time::sleep(Duration::from_secs(60)).await;
                        Ok((1, Duration::from_secs(60)))
                    })
                    .await
            })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        let second = {
            let cache = Arc::clone(&cache);
            tokio::spawn(async move {
                cache
                    .get_or_fetch("place", || async { Ok((2, Duration::from_secs(60))) })
                    .await
            })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        first.abort();
        let answer = tokio::time::timeout(Duration::from_secs(5), second)
            .await
            .expect("the second caller doesn't wait for the first forever")
            .expect("the task ends");
        assert_eq!(answer, Ok((2, Duration::from_secs(60))));
        assert!(cache.flights.is_empty());
    }
}
