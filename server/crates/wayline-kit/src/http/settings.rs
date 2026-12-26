//! Limits for one upstream service.

use serde::Deserialize;

use crate::Validate;

/// Limits for one upstream service, for a module to embed in its own settings, usually as
/// `#[serde(default)] pub http: UpstreamSettings` (the `[modules.<name>.http]` table).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct UpstreamSettings {
    /// How long one call may take, waiting for a free slot included, in milliseconds. A call
    /// that runs out of time while still waiting for a slot doesn't count towards the breaker.
    pub timeout_ms: u64,
    /// Calls to this service that may be open at once. Further calls wait for a slot.
    pub max_concurrent: u32,
    /// Failures in a row (timeouts, connection errors, 5xx and 429 answers) that open the
    /// breaker. While it is open, calls fail at once without reaching the service.
    pub breaker_failures: u32,
    /// How long the breaker stays open before one trial call is let through, in seconds.
    pub breaker_cooldown_secs: u64,
    /// The largest answer body accepted, in bytes. Larger answers are refused.
    pub max_body_bytes: u64,
}

impl Default for UpstreamSettings {
    fn default() -> Self {
        Self {
            timeout_ms: 5_000,
            max_concurrent: 8,
            breaker_failures: 5,
            breaker_cooldown_secs: 30,
            max_body_bytes: 4 * 1024 * 1024,
        }
    }
}

impl Validate for UpstreamSettings {
    fn validate(&self) -> Result<(), String> {
        if !(100..=120_000).contains(&self.timeout_ms) {
            return Err("`http.timeout_ms` must be between 100 and 120000".to_owned());
        }
        if !(1..=1024).contains(&self.max_concurrent) {
            return Err("`http.max_concurrent` must be between 1 and 1024".to_owned());
        }
        if !(1..=1000).contains(&self.breaker_failures) {
            return Err("`http.breaker_failures` must be between 1 and 1000".to_owned());
        }
        if !(1..=3600).contains(&self.breaker_cooldown_secs) {
            return Err("`http.breaker_cooldown_secs` must be between 1 and 3600".to_owned());
        }
        if !(1..=64 * 1024 * 1024).contains(&self.max_body_bytes) {
            return Err("`http.max_body_bytes` must be between 1 and 67108864".to_owned());
        }
        Ok(())
    }
}
