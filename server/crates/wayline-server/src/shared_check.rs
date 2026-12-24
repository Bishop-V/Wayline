//! One check at a time, shared by the requests that ask for it together.

use std::{future::Future, time::Instant};

use tokio::sync::Mutex;

/// Runs a check for one request at a time. Requests that were already waiting when a check
/// started take its answer, so many at once cost no more than a few, and every answer comes
/// from a check that started after it was asked for.
#[derive(Debug)]
pub(crate) struct SharedCheck<T> {
    last: Mutex<Option<(Instant, T)>>,
}

impl<T> Default for SharedCheck<T> {
    fn default() -> Self {
        Self {
            last: Mutex::new(None),
        }
    }
}

impl<T: Clone> SharedCheck<T> {
    pub(crate) async fn get(&self, check: impl Future<Output = T>) -> T {
        let asked = Instant::now();
        let mut last = self.last.lock().await;
        if let Some((started, answer)) = &*last
            && *started >= asked
        {
            return answer.clone();
        }
        let started = Instant::now();
        let answer = check.await;
        *last = Some((started, answer.clone()));
        answer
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

    use super::SharedCheck;

    #[tokio::test]
    async fn requests_that_arrive_together_share_a_check() {
        let shared = Arc::new(SharedCheck::default());
        let runs = Arc::new(AtomicUsize::new(0));
        let ask = |shared: Arc<SharedCheck<usize>>, runs: Arc<AtomicUsize>| async move {
            shared
                .get(async {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    runs.fetch_add(1, Ordering::SeqCst)
                })
                .await
        };
        let together: Vec<_> = (0..20)
            .map(|_| tokio::spawn(ask(Arc::clone(&shared), Arc::clone(&runs))))
            .collect();
        for request in together {
            request.await.expect("joined");
        }
        assert!(runs.load(Ordering::SeqCst) <= 2);
        // A later request gets a check of its own.
        let before = runs.load(Ordering::SeqCst);
        ask(shared, Arc::clone(&runs)).await;
        assert_eq!(runs.load(Ordering::SeqCst), before + 1);
    }
}
