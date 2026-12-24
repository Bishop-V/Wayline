//! Transitous usage limits: UTC daily cap, per-visitor hourly cap (privacy-preserving keyed
//! hash rotated daily), and a maximum number of concurrent requests.

use std::{
    collections::HashMap,
    hash::{BuildHasher, RandomState},
    net::{IpAddr, Ipv6Addr},
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use chrono::Utc;

const HOUR: Duration = Duration::from_secs(60 * 60);
const DAY: Duration = Duration::from_secs(24 * 60 * 60);
/// Visitors whose hour is over are forgotten once more than this many are counted.
const PRUNE_ABOVE: usize = 4_096;

/// Why a Transitous request was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BudgetRefusal {
    /// Server-wide daily Transitous plan cap reached.
    DailyLimit,
    /// Per-visitor hourly Transitous plan cap reached.
    ClientLimit,
    /// Too many Transitous requests are already in flight.
    Busy,
}

impl BudgetRefusal {
    /// The reason in words for the person who asked.
    pub const fn message(self) -> &'static str {
        match self {
            Self::DailyLimit => {
                "Transitous trip planning has reached its daily limit on this server."
            }
            Self::ClientLimit => "Too many transit trip requests. Try again later.",
            Self::Busy => "Transit trip planning is busy. Try again in a moment.",
        }
    }
}

fn visitor_key(address: IpAddr) -> IpAddr {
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

#[derive(Debug)]
struct State {
    day: String,
    used: u32,
    /// How many of `used` were departure boards.
    boards: u32,
    in_flight: usize,
    hasher: RandomState,
    rotated: Instant,
    clients: HashMap<u64, (Instant, u32)>,
}

/// Enforces Transitous daily, per-visitor hourly, and concurrency limits.
#[derive(Debug, Clone)]
pub struct TransitousBudget {
    daily_limit: u32,
    client_limit: u32,
    max_concurrent: usize,
    state: Arc<Mutex<State>>,
}

impl TransitousBudget {
    /// Creates a new budget tracker with the given limits.
    pub fn new(daily_limit: u32, client_limit: u32, max_concurrent: usize) -> Self {
        Self {
            daily_limit,
            client_limit,
            max_concurrent,
            state: Arc::new(Mutex::new(State {
                day: String::new(),
                used: 0,
                boards: 0,
                in_flight: 0,
                hasher: RandomState::new(),
                rotated: Instant::now(),
                clients: HashMap::new(),
            })),
        }
    }

    /// Reserves one Transitous slot for `visitor`, returning an RAII guard that releases the
    /// concurrency slot when dropped.
    pub fn acquire(&self, visitor: IpAddr) -> Result<InFlightGuard, BudgetRefusal> {
        let today = Utc::now().format("%Y-%m-%d").to_string();
        self.acquire_at(visitor, &today, Instant::now(), false)
    }

    /// Like [`Self::acquire`], for a departure board. Boards count towards the same daily limit
    /// but may use only half of it, and each visitor's boards are counted apart from their trips,
    /// so looking at stops never uses up anyone's trip planning.
    pub fn acquire_board(&self, visitor: IpAddr) -> Result<InFlightGuard, BudgetRefusal> {
        let today = Utc::now().format("%Y-%m-%d").to_string();
        self.acquire_at(visitor, &today, Instant::now(), true)
    }

    fn acquire_at(
        &self,
        visitor: IpAddr,
        today: &str,
        now: Instant,
        board: bool,
    ) -> Result<InFlightGuard, BudgetRefusal> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.day != today {
            state.day = today.to_owned();
            state.used = 0;
            state.boards = 0;
        }
        if now.duration_since(state.rotated) >= DAY {
            state.hasher = RandomState::new();
            state.rotated = now;
            state.clients.clear();
        }
        if state.used >= self.daily_limit || (board && state.boards >= self.daily_limit / 2) {
            return Err(BudgetRefusal::DailyLimit);
        }

        if state.in_flight >= self.max_concurrent {
            return Err(BudgetRefusal::Busy);
        }

        if state.clients.len() >= PRUNE_ABOVE {
            state
                .clients
                .retain(|_, (since, _)| now.duration_since(*since) < HOUR);
        }
        let key = state.hasher.hash_one((visitor_key(visitor), board));
        let entry = state.clients.entry(key).or_insert((now, 0));
        if now.duration_since(entry.0) >= HOUR {
            *entry = (now, 0);
        } else if entry.1 >= self.client_limit {
            return Err(BudgetRefusal::ClientLimit);
        }
        entry.1 += 1;
        state.used += 1;
        state.boards += u32::from(board);
        state.in_flight += 1;

        Ok(InFlightGuard {
            state: Arc::clone(&self.state),
        })
    }
}

/// Releases a reserved Transitous concurrency slot on drop.
#[derive(Debug)]
pub struct InFlightGuard {
    state: Arc<Mutex<State>>,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.in_flight = state.in_flight.saturating_sub(1);
    }
}

#[cfg(test)]
mod tests {
    use std::net::{IpAddr, Ipv4Addr};
    use std::time::{Duration, Instant};

    use super::{BudgetRefusal, TransitousBudget};

    const A: IpAddr = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 1));
    const B: IpAddr = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 2));

    #[test]
    fn enforces_daily_limit_and_resets_next_day() {
        let budget = TransitousBudget::new(2, 10, 4);
        let now = Instant::now();
        drop(budget.acquire_at(A, "2026-12-10", now, false).expect("1"));
        drop(budget.acquire_at(B, "2026-12-10", now, false).expect("2"));
        assert_eq!(
            budget
                .acquire_at(B, "2026-12-10", now, false)
                .expect_err("expected refusal"),
            BudgetRefusal::DailyLimit
        );
        assert!(budget.acquire_at(B, "2026-12-11", now, false).is_ok());
    }

    #[test]
    fn enforces_per_client_hourly_limit() {
        let budget = TransitousBudget::new(100, 1, 4);
        let now = Instant::now();
        drop(budget.acquire_at(A, "2026-12-10", now, false).expect("A1"));
        assert_eq!(
            budget
                .acquire_at(A, "2026-12-10", now, false)
                .expect_err("expected refusal"),
            BudgetRefusal::ClientLimit
        );
        drop(budget.acquire_at(B, "2026-12-10", now, false).expect("B1"));
        let later = now + Duration::from_secs(3601);
        assert!(budget.acquire_at(A, "2026-12-10", later, false).is_ok());
    }

    #[test]
    fn enforces_max_concurrent_requests() {
        let budget = TransitousBudget::new(100, 100, 2);
        let now = Instant::now();
        let g1 = budget.acquire_at(A, "2026-12-10", now, false).expect("1");
        let g2 = budget.acquire_at(B, "2026-12-10", now, false).expect("2");
        assert_eq!(
            budget
                .acquire_at(A, "2026-12-10", now, false)
                .expect_err("expected refusal"),
            BudgetRefusal::Busy
        );
        drop(g1);
        assert!(budget.acquire_at(A, "2026-12-10", now, false).is_ok());
        drop(g2);
    }

    #[test]
    fn boards_take_at_most_half_the_day_and_none_of_a_visitors_trips() {
        let budget = TransitousBudget::new(4, 1, 4);
        let now = Instant::now();
        let day = "2026-12-10";
        drop(budget.acquire_at(A, day, now, true).expect("A's board"));
        drop(budget.acquire_at(A, day, now, false).expect("A's trip"));
        drop(budget.acquire_at(B, day, now, true).expect("B's board"));
        assert_eq!(
            budget.acquire_at(B, day, now, true).expect_err("refusal"),
            BudgetRefusal::DailyLimit
        );
        drop(budget.acquire_at(B, day, now, false).expect("trips go on"));
    }
}
