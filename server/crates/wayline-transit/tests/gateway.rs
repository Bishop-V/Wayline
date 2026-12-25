//! The rules for when Transitous is asked, and how often.

use std::{
    net::{IpAddr, Ipv4Addr},
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};

use tokio::sync::Notify;
use wayline_kit::{ApiProblem, Readiness};
use wayline_model::{Problem, ProblemKind, Provider, TransitSource};
use wayline_transit::{
    Board, BoardPosition, Config, TransitEngine, TransitGateway, TransitRoutingMode,
    TransitousBudget,
    engine::{
        BoardQuery, BoardStops, MotisItinerary, MotisPlanResponse, MotisStopTime,
        MotisStopTimesResponse,
    },
};

const VISITOR_A: IpAddr = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 1));
const VISITOR_B: IpAddr = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 2));

fn transit_params(extra: &[(&str, &str)]) -> Vec<(String, String)> {
    let mut params = vec![
        ("fromPlace".to_owned(), "51.5,-0.1".to_owned()),
        ("toPlace".to_owned(), "48.8,2.3".to_owned()),
        ("transitModes".to_owned(), "TRANSIT".to_owned()),
        ("directModes".to_owned(), String::new()),
    ];
    for &(k, v) in extra {
        params.push((k.to_owned(), v.to_owned()));
    }
    params
}

fn sample_trip() -> MotisPlanResponse {
    MotisPlanResponse {
        itineraries: vec![MotisItinerary {
            duration: 600.0,
            start_time: "2026-12-10T20:00:00Z".to_owned(),
            end_time: "2026-12-10T20:10:00Z".to_owned(),
            transfers: 0,
            legs: Vec::new(),
        }],
        direct: Vec::new(),
    }
}

#[derive(Clone)]
struct FakeEngine {
    name: &'static str,
    calls: Arc<AtomicUsize>,
    response: Result<MotisPlanResponse, ProblemKind>,
    gate: Option<(Arc<Notify>, Arc<Notify>)>,
}

impl FakeEngine {
    fn ok(name: &'static str, plan: MotisPlanResponse) -> Self {
        Self {
            name,
            calls: Arc::new(AtomicUsize::new(0)),
            response: Ok(plan),
            gate: None,
        }
    }

    fn empty(name: &'static str) -> Self {
        Self::ok(name, MotisPlanResponse::default())
    }

    fn fail(name: &'static str, kind: ProblemKind) -> Self {
        Self {
            name,
            calls: Arc::new(AtomicUsize::new(0)),
            response: Err(kind),
            gate: None,
        }
    }
}

impl TransitEngine for FakeEngine {
    async fn plan(&self, _params: &[(String, String)]) -> Result<MotisPlanResponse, ApiProblem> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        if let Some((entered, release)) = &self.gate {
            entered.notify_one();
            release.notified().await;
        }
        self.response
            .clone()
            .map_err(|k| ApiProblem(Problem::of(k)))
    }

    async fn stop_times(&self, _query: &BoardQuery) -> Result<MotisStopTimesResponse, ApiProblem> {
        Ok(MotisStopTimesResponse::default())
    }

    async fn has_stops(&self, _point: [f64; 2], _radius_m: u32) -> Result<bool, ApiProblem> {
        Ok(false)
    }

    async fn trip(&self, _trip_id: &str) -> Result<MotisItinerary, ApiProblem> {
        Err(ApiProblem(Problem::of(ProblemKind::NotFound)))
    }

    async fn ready(&self) -> Readiness {
        Readiness::Ready
    }

    fn providers(&self) -> Vec<Provider> {
        vec![Provider {
            name: self.name.to_owned(),
            url: "https://example.org".to_owned(),
            licence: "MIT".to_owned(),
        }]
    }
}

#[tokio::test]
async fn hybrid_keeps_trips_the_local_server_can_plan() {
    let local = FakeEngine::ok("local", sample_trip());
    let remote = FakeEngine::ok("transitous", sample_trip());
    let remote_calls = Arc::clone(&remote.calls);
    let gw = TransitGateway::new(
        TransitRoutingMode::Hybrid,
        local,
        remote,
        TransitousBudget::new(700, 30, 4),
        500,
    );

    let res = gw.plan(&transit_params(&[]), VISITOR_A).await.expect("ok");
    assert_eq!(res.answered_by, TransitSource::Local);
    assert_eq!(remote_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn hybrid_asks_transitous_when_local_finds_nothing_and_caches_it() {
    let local = FakeEngine::empty("local");
    let remote = FakeEngine::ok("transitous", sample_trip());
    let remote_calls = Arc::clone(&remote.calls);
    let gw = TransitGateway::new(
        TransitRoutingMode::Hybrid,
        local,
        remote,
        TransitousBudget::new(700, 30, 4),
        500,
    );

    let params = transit_params(&[("time", "2026-12-10T20:00:00Z")]);
    let first = gw.plan(&params, VISITOR_A).await.expect("first");
    let second = gw.plan(&params, VISITOR_B).await.expect("second");
    assert_eq!(first.answered_by, TransitSource::Transitous);
    assert_eq!(second.answered_by, TransitSource::Transitous);
    assert_eq!(remote_calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn visitors_asking_for_one_trip_at_once_share_a_plan() {
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let remote = FakeEngine {
        name: "transitous",
        calls: Arc::new(AtomicUsize::new(0)),
        response: Ok(sample_trip()),
        gate: Some((Arc::clone(&entered), Arc::clone(&release))),
    };
    let calls = Arc::clone(&remote.calls);
    let gw = Arc::new(TransitGateway::new(
        TransitRoutingMode::Transitous,
        FakeEngine::empty("local"),
        remote,
        TransitousBudget::new(700, 30, 4),
        500,
    ));
    let ask = |visitor| {
        let gw = Arc::clone(&gw);
        let params = transit_params(&[("time", "2026-12-10T20:00:00Z")]);
        tokio::spawn(async move { gw.plan(&params, visitor).await })
    };
    let first = ask(VISITOR_A);
    entered.notified().await;
    let second = ask(VISITOR_B);
    tokio::task::yield_now().await;
    release.notify_one();
    assert!(first.await.expect("join").is_ok());
    assert!(second.await.expect("join").is_ok());
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn local_mode_never_contacts_transitous() {
    let local = FakeEngine::empty("local");
    let remote = FakeEngine::ok("transitous", sample_trip());
    let remote_calls = Arc::clone(&remote.calls);
    let gw = TransitGateway::new(
        TransitRoutingMode::Local,
        local,
        remote,
        TransitousBudget::new(700, 30, 4),
        500,
    );

    let res = gw.plan(&transit_params(&[]), VISITOR_A).await.expect("ok");
    assert_eq!(res.answered_by, TransitSource::Local);
    assert_eq!(remote_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn daily_limit_refuses_further_transitous_requests() {
    let local = FakeEngine::fail("local", ProblemKind::UpstreamUnavailable);
    let remote = FakeEngine::ok("transitous", sample_trip());
    let remote_calls = Arc::clone(&remote.calls);
    let gw = TransitGateway::new(
        TransitRoutingMode::Hybrid,
        local,
        remote,
        TransitousBudget::new(2, 30, 4),
        500,
    );

    assert!(
        gw.plan(
            &transit_params(&[("time", "2026-12-10T20:00:00Z")]),
            VISITOR_A
        )
        .await
        .is_ok()
    );
    assert!(
        gw.plan(
            &transit_params(&[("time", "2026-12-10T21:00:00Z")]),
            VISITOR_A
        )
        .await
        .is_ok()
    );
    let err = gw
        .plan(
            &transit_params(&[("time", "2026-12-10T22:00:00Z")]),
            VISITOR_A,
        )
        .await
        .expect_err("expected refusal");
    assert_eq!(err.0.status, 429);
    assert!(err.0.detail.unwrap_or_default().contains("daily limit"));
    assert_eq!(remote_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn each_client_has_its_own_hourly_limit() {
    let local = FakeEngine::empty("local");
    let remote = FakeEngine::ok("transitous", sample_trip());
    let gw = TransitGateway::new(
        TransitRoutingMode::Hybrid,
        local,
        remote,
        TransitousBudget::new(700, 1, 4),
        500,
    );

    assert_eq!(
        gw.plan(
            &transit_params(&[("time", "2026-12-10T20:00:00Z")]),
            VISITOR_A
        )
        .await
        .expect("first")
        .answered_by,
        TransitSource::Transitous
    );
    let err = gw
        .plan(
            &transit_params(&[("time", "2026-12-10T21:00:00Z")]),
            VISITOR_A,
        )
        .await
        .expect_err("expected refusal");
    assert_eq!(err.0.status, 429);
    assert!(err.0.detail.unwrap_or_default().contains("Too many"));
    assert_eq!(
        gw.plan(
            &transit_params(&[("time", "2026-12-10T21:00:00Z")]),
            VISITOR_B
        )
        .await
        .expect("second visitor")
        .answered_by,
        TransitSource::Transitous
    );
}

#[tokio::test]
async fn transitous_failure_falls_back_to_local_answer() {
    let local = FakeEngine::empty("local");
    let remote = FakeEngine::fail("transitous", ProblemKind::UpstreamUnavailable);
    let gw = TransitGateway::new(
        TransitRoutingMode::Hybrid,
        local,
        remote,
        TransitousBudget::new(700, 30, 4),
        500,
    );

    let res = gw.plan(&transit_params(&[]), VISITOR_A).await.expect("ok");
    assert_eq!(res.answered_by, TransitSource::Local);
}

#[tokio::test]
async fn max_four_concurrent_transitous_requests() {
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let remote = FakeEngine {
        name: "transitous",
        calls: Arc::new(AtomicUsize::new(0)),
        response: Ok(sample_trip()),
        gate: Some((Arc::clone(&entered), Arc::clone(&release))),
    };
    let gw = Arc::new(TransitGateway::new(
        TransitRoutingMode::Transitous,
        FakeEngine::empty("local"),
        remote,
        TransitousBudget::new(700, 30, 4),
        500,
    ));

    let mut handles = Vec::new();
    for i in 0..4 {
        let gw = Arc::clone(&gw);
        let params = transit_params(&[("time", &format!("2026-12-10T2{i}:00:00Z"))]);
        handles.push(tokio::spawn(
            async move { gw.plan(&params, VISITOR_A).await },
        ));
        entered.notified().await;
    }

    let busy = gw
        .plan(
            &transit_params(&[("time", "2026-12-11T00:00:00Z")]),
            VISITOR_B,
        )
        .await
        .expect_err("expected refusal");
    assert_eq!(busy.0.status, 429);
    assert!(busy.0.detail.unwrap_or_default().contains("busy"));

    release.notify_waiters();
    for h in handles {
        assert!(h.await.expect("join").is_ok());
    }
}

#[test]
fn defaults_to_local_and_formats_contact_user_agent() {
    let cfg = Config::default();
    assert_eq!(cfg.mode, TransitRoutingMode::Local);
    assert_eq!(cfg.transitous_daily_limit, 700);
    assert_eq!(cfg.transitous_max_concurrent, 4);
    assert!(cfg.transitous_user_agent().starts_with("Wayline/"));
    assert!(
        cfg.transitous_user_agent()
            .contains("(+https://github.com/Bishop-V/Wayline)")
    );
}

/// An engine for departure boards: what it answers for stop times, and whether it has stops
/// around a position.
#[derive(Clone)]
struct BoardEngine {
    times: Result<usize, ProblemKind>,
    stops: bool,
    asked: Arc<std::sync::Mutex<Vec<BoardStops>>>,
}

impl BoardEngine {
    fn new(times: Result<usize, ProblemKind>, stops: bool) -> Self {
        Self {
            times,
            stops,
            asked: Arc::default(),
        }
    }
}

impl TransitEngine for BoardEngine {
    async fn plan(&self, _params: &[(String, String)]) -> Result<MotisPlanResponse, ApiProblem> {
        Ok(MotisPlanResponse::default())
    }

    async fn stop_times(&self, query: &BoardQuery) -> Result<MotisStopTimesResponse, ApiProblem> {
        self.asked.lock().expect("lock").push(query.stops.clone());
        match self.times {
            Ok(count) => Ok(MotisStopTimesResponse {
                place: None,
                stop_times: vec![MotisStopTime::default(); count],
            }),
            Err(kind) => Err(ApiProblem(Problem::of(kind))),
        }
    }

    async fn has_stops(&self, _point: [f64; 2], _radius_m: u32) -> Result<bool, ApiProblem> {
        Ok(self.stops)
    }

    async fn trip(&self, _trip_id: &str) -> Result<MotisItinerary, ApiProblem> {
        Err(ApiProblem(Problem::of(ProblemKind::NotFound)))
    }

    async fn ready(&self) -> Readiness {
        Readiness::Ready
    }

    fn providers(&self) -> Vec<Provider> {
        Vec::new()
    }
}

async fn board_of(
    mode: TransitRoutingMode,
    local: BoardEngine,
    transitous: BoardEngine,
    by_id: bool,
) -> (Result<Board, ApiProblem>, Vec<BoardStops>) {
    let asked = Arc::clone(&transitous.asked);
    let gateway = TransitGateway::new(
        mode,
        local,
        transitous,
        TransitousBudget::new(700, 30, 4),
        500,
    );
    // A position in Nairobi.
    let position = BoardPosition {
        point: [36.8219, -1.2921],
        radius_m: 100,
    };
    let stops = if by_id {
        BoardStops::Id("local_1".to_owned())
    } else {
        BoardStops::Near {
            point: position.point,
            radius_m: position.radius_m,
        }
    };
    let query = BoardQuery {
        stops,
        count: 24,
        window_s: 7200,
        kind: None,
    };
    let first = gateway
        .board(std::slice::from_ref(&query), Some(position), VISITOR_A)
        .await;
    // A second look is answered from the cache.
    let _ = gateway.board(&[query], Some(position), VISITOR_B).await;
    let asked = asked.lock().expect("lock").clone();
    (first, asked)
}

#[tokio::test]
async fn a_stop_the_local_timetables_know_never_reaches_transitous() {
    let quiet = BoardEngine::new(Ok(0), true);
    for (local, by_id) in [
        (BoardEngine::new(Ok(3), true), false),
        (quiet.clone(), false),
        (quiet, true),
    ] {
        let remote = BoardEngine::new(Ok(3), true);
        let (board, asked) = board_of(TransitRoutingMode::Hybrid, local, remote, by_id).await;
        assert!(matches!(board, Ok(Board::Local(_))));
        assert!(asked.is_empty());
    }
}

#[tokio::test]
async fn an_unknown_stop_is_asked_of_transitous_by_position_alone_and_once() {
    let unknown = [
        (BoardEngine::new(Ok(0), false), false),
        (BoardEngine::new(Err(ProblemKind::NotFound), false), true),
    ];
    for mode in [TransitRoutingMode::Hybrid, TransitRoutingMode::Transitous] {
        for (local, by_id) in unknown.clone() {
            let remote = BoardEngine::new(Ok(2), true);
            let (board, asked) = board_of(mode, local, remote, by_id).await;
            assert!(matches!(board, Ok(Board::Transitous(_))));
            assert_eq!(asked.len(), 1, "cached for the next visitor");
            assert!(matches!(asked[0], BoardStops::Near { .. }), "no local id");
        }
    }
}

#[tokio::test]
async fn a_server_in_local_mode_never_asks_transitous() {
    let local = BoardEngine::new(Ok(0), false);
    let remote = BoardEngine::new(Ok(2), true);
    let (board, asked) = board_of(TransitRoutingMode::Local, local, remote, false).await;
    assert!(matches!(board, Ok(Board::NoTimetable)));
    assert!(asked.is_empty());
}

#[tokio::test]
async fn no_timetable_and_unavailable_are_told_apart() {
    let unknown = BoardEngine::new(Ok(0), false);
    let nowhere = BoardEngine::new(Ok(0), false);
    let (board, _) = board_of(TransitRoutingMode::Hybrid, unknown.clone(), nowhere, false).await;
    assert!(matches!(board, Ok(Board::NoTimetable)));

    // Transitous has the stop, with nothing coming.
    let quiet = BoardEngine::new(Ok(0), true);
    let (board, _) = board_of(TransitRoutingMode::Hybrid, unknown.clone(), quiet, false).await;
    assert!(matches!(board, Ok(Board::Transitous(_))));

    let down = BoardEngine::new(Err(ProblemKind::UpstreamUnavailable), false);
    let (board, _) = board_of(TransitRoutingMode::Hybrid, unknown, down, false).await;
    assert!(board.is_err());
}
