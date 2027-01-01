//! Optional progress events emitted by long-running build, sync, download, and export steps.
//!
//! Callers such as the `wayline` CLI can install a [`Reporter`] on the current thread with
//! [`with_reporter`] to render live spinners, stage counters, and transfer progress bars.
//! When no reporter is installed, [`emit`] is a cheap no-op.

use std::{cell::RefCell, sync::Arc};

/// A progress event from a build, sync, download, or export operation.
#[derive(Debug, Clone, Copy)]
pub enum Event<'a> {
    /// A step started.
    StepStart {
        /// Short name of the step.
        label: &'a str,
        /// Optional context shown beside the label.
        detail: Option<&'a str>,
    },
    /// Updated detail for the currently running step.
    StepUpdate {
        /// Updated context shown beside the step's label.
        detail: &'a str,
    },
    /// A step finished successfully.
    StepDone {
        /// Short name of the step.
        label: &'a str,
        /// Optional summary shown beside the label.
        detail: Option<&'a str>,
    },
    /// A step was skipped because it was already up to date.
    StepSkip {
        /// Short name of the step.
        label: &'a str,
        /// Optional reason shown beside the label.
        detail: Option<&'a str>,
    },
    /// A non-fatal warning happened during a step.
    StepWarn {
        /// Short name of the step.
        label: &'a str,
        /// Warning message.
        detail: &'a str,
    },
    /// A step failed.
    StepFail {
        /// Short name of the step.
        label: &'a str,
        /// Failure detail.
        detail: &'a str,
    },
    /// A build stage started running.
    StageStart {
        /// 1-based stage index.
        index: usize,
        /// Total number of stages.
        total: usize,
        /// Stage name.
        name: &'a str,
    },
    /// A build stage is hashing an uncached input file.
    StageHash {
        /// Stage name.
        name: &'a str,
        /// Input file display path.
        file: &'a str,
        /// File size in bytes.
        bytes: u64,
    },
    /// A build stage finished running.
    StageDone {
        /// 1-based stage index.
        index: usize,
        /// Total number of stages.
        total: usize,
        /// Stage name.
        name: &'a str,
        /// Elapsed seconds.
        seconds: f64,
        /// Peak memory in MiB, when available.
        peak_mb: Option<u64>,
    },
    /// A build stage was skipped because its inputs and version are unchanged.
    StageSkip {
        /// 1-based stage index.
        index: usize,
        /// Total number of stages.
        total: usize,
        /// Stage name.
        name: &'a str,
    },
    /// A build stage failed.
    StageFail {
        /// 1-based stage index.
        index: usize,
        /// Total number of stages.
        total: usize,
        /// Stage name.
        name: &'a str,
        /// Elapsed seconds before failing.
        seconds: f64,
    },
    /// A file download started.
    TransferStart {
        /// Label shown for the transfer (for example a file name).
        label: &'a str,
        /// Total expected bytes, when known.
        total: Option<u64>,
        /// Optional 1-based `(current, count)` when downloading multiple files.
        index: Option<(usize, usize)>,
    },
    /// Progress update for the active file download.
    TransferProgress {
        /// Bytes downloaded so far for this file.
        downloaded: u64,
        /// Total expected bytes, when known.
        total: Option<u64>,
    },
    /// A file download finished.
    TransferDone {
        /// Label shown for the transfer.
        label: &'a str,
        /// Total bytes downloaded or present.
        bytes: u64,
        /// Elapsed seconds.
        seconds: f64,
    },
    /// A conditional download was already up to date (HTTP 304).
    TransferUnchanged {
        /// Label shown for the transfer.
        label: &'a str,
    },
}

/// Receives progress events emitted on the current thread.
pub trait Reporter: Send + Sync {
    /// Handles one progress event.
    fn report(&self, event: Event<'_>);
}

thread_local! {
    static ACTIVE: RefCell<Option<Arc<dyn Reporter>>> = RefCell::new(None);
}

struct RestoreGuard(Option<Arc<dyn Reporter>>);

impl Drop for RestoreGuard {
    fn drop(&mut self) {
        ACTIVE.with(|slot| {
            *slot.borrow_mut() = self.0.take();
        });
    }
}

/// Runs `f` with `reporter` installed for the current thread, restoring the previous reporter
/// when `f` returns or unwinds.
pub fn with_reporter<T>(reporter: Arc<dyn Reporter>, f: impl FnOnce() -> T) -> T {
    let previous = ACTIVE.with(|slot| slot.borrow_mut().replace(reporter));
    let _restore = RestoreGuard(previous);
    f()
}

/// Emits `event` to the current thread's active reporter, if one is installed.
pub fn emit(event: Event<'_>) {
    ACTIVE.with(|slot| {
        if let Some(reporter) = slot.borrow().as_ref() {
            reporter.report(event);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct Recording(Mutex<Vec<String>>);

    impl Reporter for Recording {
        fn report(&self, event: Event<'_>) {
            let label = match event {
                Event::StepStart { label, .. } => format!("start:{label}"),
                Event::StepDone { label, .. } => format!("done:{label}"),
                Event::StageStart {
                    index, total, name, ..
                } => format!("stage:{index}/{total}:{name}"),
                _ => "other".to_owned(),
            };
            if let Ok(mut list) = self.0.lock() {
                list.push(label);
            }
        }
    }

    #[test]
    fn with_reporter_captures_and_restores() {
        // No reporter installed: emit is a no-op.
        emit(Event::StepStart {
            label: "before",
            detail: None,
        });

        let outer = Arc::new(Recording(Mutex::new(Vec::new())));
        let inner = Arc::new(Recording(Mutex::new(Vec::new())));

        with_reporter(Arc::clone(&outer) as Arc<dyn Reporter>, || {
            emit(Event::StepStart {
                label: "outer-1",
                detail: None,
            });
            with_reporter(Arc::clone(&inner) as Arc<dyn Reporter>, || {
                emit(Event::StageStart {
                    index: 2,
                    total: 5,
                    name: "places",
                });
            });
            emit(Event::StepDone {
                label: "outer-1",
                detail: None,
            });
        });

        assert_eq!(
            outer.0.lock().expect("lock").as_slice(),
            &["start:outer-1", "done:outer-1"]
        );
        assert_eq!(
            inner.0.lock().expect("lock").as_slice(),
            &["stage:2/5:places"]
        );
    }
}
