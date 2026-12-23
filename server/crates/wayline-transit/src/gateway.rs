//! Transitous gateway logic ported from `scripts/transit-gateway.mjs`:
//! `local`, `hybrid` and `transitous` routing modes, caching, daily limit, per-visitor hourly
//! limit and max concurrent request limit.

use std::{net::IpAddr, time::Duration};

use chrono::Utc;
use wayline_kit::{ApiProblem, Cache};
use wayline_model::{Problem, ProblemKind, Provider, TransitSource};

use crate::{
    budget::TransitousBudget,
    config::TransitRoutingMode,
    engine::{MotisPlanResponse, TransitEngine},
};

const LEAVE_NOW_TTL: Duration = Duration::from_secs(60);
const SCHEDULED_TTL: Duration = Duration::from_secs(10 * 60);

/// Result of planning a transit trip through the gateway.
#[derive(Debug)]
pub struct PlannedTrips {
    /// Whether local MOTIS or Transitous answered.
    pub answered_by: TransitSource,
    /// Credits for the engine and data sources that answered.
    pub providers: Vec<Provider>,
    /// The MOTIS plan response.
    pub plan: MotisPlanResponse,
}

/// Coordinates local MOTIS, optional Transitous fallback, caching and budgets.
#[derive(Debug)]
pub struct TransitGateway<L, R> {
    mode: TransitRoutingMode,
    local: L,
    transitous: R,
    budget: TransitousBudget,
    cache: Cache<String, MotisPlanResponse, ApiProblem>,
}

impl<L: TransitEngine, R: TransitEngine> TransitGateway<L, R> {
    /// Creates a new gateway wrapping local and Transitous engines.
    pub fn new(
        mode: TransitRoutingMode,
        local: L,
        transitous: R,
        budget: TransitousBudget,
        cache_entries: usize,
    ) -> Self {
        Self {
            mode,
            local,
            transitous,
            budget,
            cache: Cache::new(cache_entries),
        }
    }

    /// Reference to the local MOTIS engine for stop, departure, trip and alert queries.
    pub fn local(&self) -> &L {
        &self.local
    }

    /// Builds a cache key with sorted query parameters.
    /// "Leave now" requests (no `time` param) share a cache entry for one UTC minute.
    fn cache_key(params: &[(String, String)], has_time: bool) -> String {
        let mut sorted: Vec<(&str, &str)> = params
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        sorted.sort_by(|a, b| a.0.cmp(b.0).then(a.1.cmp(b.1)));
        let mut key = String::new();
        for (i, (k, v)) in sorted.iter().enumerate() {
            if i > 0 {
                key.push('&');
            }
            key.push_str(k);
            key.push('=');
            key.push_str(v);
        }
        if !has_time {
            let minute = Utc::now().timestamp() / 60;
            key.push_str("&minute=");
            key.push_str(&minute.to_string());
        }
        key
    }

    /// Plans a transit trip following `local`, `hybrid` or `transitous` rules.
    pub async fn plan(
        &self,
        params: &[(String, String)],
        visitor: IpAddr,
    ) -> Result<PlannedTrips, ApiProblem> {
        let is_transit = params
            .iter()
            .any(|(k, v)| k == "transitModes" && !v.is_empty())
            && !params
                .iter()
                .any(|(k, v)| k == "directModes" && !v.is_empty());

        // Street-only requests always stay on the local MOTIS server.
        if !is_transit {
            let plan = self.local.plan(params).await?;
            return Ok(PlannedTrips {
                answered_by: TransitSource::Local,
                providers: self.local.providers(),
                plan,
            });
        }

        let mut local_result: Option<Result<MotisPlanResponse, ApiProblem>> = None;
        if self.mode != TransitRoutingMode::Transitous {
            let result = self.local.plan(params).await;
            let has_trips = result
                .as_ref()
                .is_ok_and(|plan| !plan.itineraries.is_empty());
            if has_trips || (self.mode == TransitRoutingMode::Local) {
                return result.map(|plan| PlannedTrips {
                    answered_by: TransitSource::Local,
                    providers: self.local.providers(),
                    plan,
                });
            }
            local_result = Some(result);
        }

        let remote_result = self.call_transitous(params, visitor).await;
        match remote_result {
            Ok(plan) => Ok(PlannedTrips {
                answered_by: TransitSource::Transitous,
                providers: self.transitous.providers(),
                plan,
            }),
            Err((remote_err, refused)) => {
                // Prefer the local answer, even an empty one, when Transitous fails (not refused).
                if !refused && let Some(Ok(plan)) = local_result {
                    return Ok(PlannedTrips {
                        answered_by: TransitSource::Local,
                        providers: self.local.providers(),
                        plan,
                    });
                }
                if refused {
                    return Err(remote_err);
                }
                if let Some(Err(local_err)) = local_result {
                    return Err(local_err);
                }
                Err(remote_err)
            }
        }
    }

    async fn call_transitous(
        &self,
        params: &[(String, String)],
        visitor: IpAddr,
    ) -> Result<MotisPlanResponse, (ApiProblem, bool)> {
        let has_time = params.iter().any(|(k, _)| k == "time");
        let key = Self::cache_key(params, has_time);

        if let Some((cached, _)) = self.cache.get(&key) {
            return Ok(cached);
        }

        let _guard = self.budget.acquire(visitor).map_err(|refusal| {
            (
                ApiProblem(Problem::of(ProblemKind::RateLimited).with_detail(refusal.message())),
                true,
            )
        })?;

        match self.transitous.plan(params).await {
            Ok(plan) => {
                let ttl = if has_time {
                    SCHEDULED_TTL
                } else {
                    LEAVE_NOW_TTL
                };
                self.cache.insert(key, plan.clone(), ttl);
                Ok(plan)
            }
            Err(err) => Err((err, false)),
        }
    }
}
