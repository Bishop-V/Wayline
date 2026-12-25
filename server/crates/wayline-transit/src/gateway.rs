//! Who plans a trip, following Transitous's usage policy:
//! `local`, `hybrid` and `transitous` routing modes, caching, daily limit, per-visitor hourly
//! limit and max concurrent request limit.

use std::{net::IpAddr, time::Duration};

use chrono::Utc;
use futures_util::future::join_all;
use wayline_kit::{ApiProblem, Cache};
use wayline_model::{Problem, ProblemKind, Provider, TransitSource};

use crate::{
    budget::TransitousBudget,
    config::TransitRoutingMode,
    engine::{BoardQuery, BoardStops, MotisPlanResponse, MotisStopTimesResponse, TransitEngine},
};

const LEAVE_NOW_TTL: Duration = Duration::from_secs(60);
const SCHEDULED_TTL: Duration = Duration::from_secs(10 * 60);
/// How long Transitous's departures for a position are shown before asking again.
const BOARD_TTL: Duration = Duration::from_secs(60);
/// How long it's remembered that Transitous has no timetable at a position.
const NO_TIMETABLE_TTL: Duration = Duration::from_secs(10 * 60);

/// Who answered a departure board.
#[derive(Debug)]
pub enum Board {
    /// The local MOTIS, with an answer for each stop that gave one.
    Local(Vec<MotisStopTimesResponse>),
    /// Transitous, asked by position.
    Transitous(Box<MotisStopTimesResponse>),
    /// Nobody who may be asked has a timetable for this stop.
    NoTimetable,
}

/// The position a board is about, for asking who else knows the stop.
#[derive(Debug, Clone, Copy)]
pub struct BoardPosition {
    /// `[longitude, latitude]`.
    pub point: [f64; 2],
    /// Metres around it.
    pub radius_m: u32,
}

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

/// Why Transitous gave no plan: this server's own limits (`refused`), or a failed call.
#[derive(Debug, Clone)]
struct NoAnswer {
    problem: ApiProblem,
    refused: bool,
}

/// Coordinates local MOTIS, optional Transitous fallback, caching and budgets.
#[derive(Debug)]
pub struct TransitGateway<L, R> {
    mode: TransitRoutingMode,
    local: L,
    transitous: R,
    budget: TransitousBudget,
    cache: Cache<String, MotisPlanResponse, NoAnswer>,
    /// Transitous departures by position; `None` where it has no timetable.
    boards: Cache<String, Option<MotisStopTimesResponse>, NoAnswer>,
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
            boards: Cache::new(cache_entries),
        }
    }

    /// Which planner answers trips.
    pub fn mode(&self) -> TransitRoutingMode {
        self.mode
    }

    /// Reference to the local MOTIS engine for stop, departure and trip queries.
    pub fn local(&self) -> &L {
        &self.local
    }

    /// The Transitous engine, for crediting what it answered.
    pub fn transitous(&self) -> &R {
        &self.transitous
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

    /// Departures for some stops. The local MOTIS answers for the stops it knows. For one it
    /// doesn't know, `hybrid` and `transitous` modes ask Transitous for what leaves around
    /// `position`: stop ids belong to a feed, so they are never sent on. Without a position
    /// there's nothing to ask with, and the local answer stands, failure and all.
    pub async fn board(
        &self,
        queries: &[BoardQuery],
        position: Option<BoardPosition>,
        visitor: IpAddr,
    ) -> Result<Board, ApiProblem> {
        let answers = join_all(queries.iter().map(|query| self.local.stop_times(query))).await;
        let mut boards = Vec::with_capacity(answers.len());
        let mut failure: Option<ApiProblem> = None;
        for answer in answers {
            match answer {
                Ok(board) => boards.push(board),
                Err(problem) => failure = failure.or(Some(problem)),
            }
        }
        let Some(position) = position else {
            return match failure {
                Some(problem) if boards.is_empty() => Err(problem),
                _ => Ok(Board::Local(boards)),
            };
        };
        // An id MOTIS doesn't have is an unknown stop, not a planner that's down.
        let unknown =
            [ProblemKind::NotFound, ProblemKind::InvalidRequest].map(|kind| Problem::of(kind).kind);
        let failure = failure.filter(|problem| !unknown.contains(&problem.0.kind));
        let by_id = queries
            .iter()
            .any(|query| matches!(query.stops, BoardStops::Id(_)));
        let known = boards
            .iter()
            .any(|board| by_id || !board.stop_times.is_empty())
            || (!by_id
                && !boards.is_empty()
                && self
                    .local
                    .has_stops(position.point, position.radius_m)
                    .await
                    // When it can't say, don't claim there is no timetable.
                    .unwrap_or(true));
        if known {
            return Ok(Board::Local(boards));
        }
        let elsewhere = match (self.mode, queries.first()) {
            (TransitRoutingMode::Local, _) | (_, None) => None,
            (_, Some(query)) => {
                let query = BoardQuery {
                    stops: BoardStops::Near {
                        point: position.point,
                        radius_m: position.radius_m,
                    },
                    ..query.clone()
                };
                self.transitous_board(&query, position, visitor).await?
            }
        };
        match (elsewhere, failure) {
            (Some(board), _) => Ok(Board::Transitous(Box::new(board))),
            (None, Some(problem)) => Err(problem),
            (None, None) => Ok(Board::NoTimetable),
        }
    }

    /// Transitous's departures around a position, or `None` when it has no stop there. Cached
    /// and shared between visitors, and counted against the Transitous limits.
    async fn transitous_board(
        &self,
        query: &BoardQuery,
        position: BoardPosition,
        visitor: IpAddr,
    ) -> Result<Option<MotisStopTimesResponse>, ApiProblem> {
        let [lon, lat] = position.point;
        let key = format!(
            "{lat:.5},{lon:.5},{},{},{},{:?}",
            position.radius_m, query.count, query.window_s, query.kind
        );
        let (board, _) = self
            .boards
            .get_or_fetch(key, || async {
                let _slot = self.budget.acquire_board(visitor).map_err(|_| NoAnswer {
                    problem: ApiProblem(
                        Problem::of(ProblemKind::RateLimited)
                            .with_detail("Departures are unavailable right now. Try again later."),
                    ),
                    refused: true,
                })?;
                let failed = |problem| NoAnswer {
                    problem,
                    refused: false,
                };
                let board = self.transitous.stop_times(query).await.map_err(failed)?;
                if !board.stop_times.is_empty()
                    || self
                        .transitous
                        .has_stops(position.point, position.radius_m)
                        .await
                        .map_err(failed)?
                {
                    Ok((Some(board), BOARD_TTL))
                } else {
                    Ok((None, NO_TIMETABLE_TTL))
                }
            })
            .await
            .map_err(|no_answer: NoAnswer| no_answer.problem)?;
        Ok(board)
    }

    /// Plans a transit trip following `local`, `hybrid` or `transitous` rules.
    pub async fn plan(
        &self,
        params: &[(String, String)],
        visitor: IpAddr,
    ) -> Result<PlannedTrips, ApiProblem> {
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
            Err(NoAnswer {
                problem: remote_err,
                refused,
            }) => {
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
    ) -> Result<MotisPlanResponse, NoAnswer> {
        let has_time = params.iter().any(|(k, _)| k == "time");
        let key = Self::cache_key(params, has_time);
        // Visitors who ask for the same trip at the same moment share one plan.
        let (plan, _) = self
            .cache
            .get_or_fetch(key, || async {
                let _slot = self.budget.acquire(visitor).map_err(|refusal| NoAnswer {
                    problem: ApiProblem(
                        Problem::of(ProblemKind::RateLimited).with_detail(refusal.message()),
                    ),
                    refused: true,
                })?;
                let plan = self
                    .transitous
                    .plan(params)
                    .await
                    .map_err(|problem| NoAnswer {
                        problem,
                        refused: false,
                    })?;
                let fresh_for = if has_time {
                    SCHEDULED_TTL
                } else {
                    LEAVE_NOW_TTL
                };
                Ok((plan, fresh_for))
            })
            .await?;
        Ok(plan)
    }
}
