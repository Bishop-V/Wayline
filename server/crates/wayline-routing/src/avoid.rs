//! What a route was asked to keep away from and couldn't. An engine only does so where it can, so
//! the routes it finds are checked against the ways they follow, and an app can say what's left.

use serde_json::{Map, Value, json};
use wayline_kit::{ApiProblem, UpstreamError};
use wayline_model::{Problem, ProblemKind, RouteAvoid, RouteRequest, StreetMode};

use crate::{
    engine::{Osrm, RoutingEngine, Way},
    polyline, request,
};

/// The field on each route, in both answers, that lists what it still has.
const FIELD: &str = "avoid_unmet";

/// How much of a route may be unpaved or busy before it counts, in metres. A gravel drive at the
/// destination or a crossing isn't what someone asked to avoid.
const SHORT_STRETCH_M: f64 = 100.0;

/// How many more times a ride is planned to get it off busy roads. Going round one often meets
/// the next.
const QUIETER_TRIES: usize = 4;
/// How much longer than the first ride a quieter one may be.
const QUIETER_DETOUR: f64 = 1.5;
/// How near a stop a busy road is left alone, in metres, as the stop may be on it.
const NEAR_STOP_M: f64 = 150.0;
/// A shorter piece of busy road is a crossing, in metres.
const CROSSING_M: f64 = 20.0;
/// The most places Valhalla leaves out of a route, unless it's set up otherwise.
const MOST_LEFT_OUT: usize = 50;
/// The most routes in an answer: the best one and two alternatives.
const MOST_ROUTES: usize = 3;

/// Asks the engine for routes, marking each with what it was to keep away from and couldn't.
pub(crate) async fn plan(
    engine: &impl RoutingEngine,
    request: &RouteRequest,
    body: Value,
) -> Result<Osrm, ApiProblem> {
    let (mut answer, unpaved_needed) = routes(engine, request, body.clone()).await?;
    let checked: Vec<RouteAvoid> = [
        RouteAvoid::Stairs,
        RouteAvoid::BusyRoads,
        RouteAvoid::Unpaved,
    ]
    .into_iter()
    .filter(|avoid| request.avoid.contains(avoid) && request::applies(*avoid, request.mode))
    .collect();
    if checked.is_empty() {
        return Ok(answer);
    }
    if checked.contains(&RouteAvoid::BusyRoads)
        && let Some(quieter) = quieter(engine, request, body, &answer).await
    {
        // It may be one of the alternatives already.
        answer
            .routes
            .retain(|route| route.get("distance") != quieter.get("distance"));
        answer.routes.insert(0, quieter);
        answer.routes.truncate(MOST_ROUTES);
    }
    mark(engine, request.mode, &checked, unpaved_needed, &mut answer).await;
    Ok(answer)
}

/// The engine's quickest order for the positions, allowing unpaved roads when nothing else leads
/// there, as routes do. With fewer than two stops between the start and the destination there is
/// only one order, so the engine isn't asked.
pub(crate) async fn order(
    engine: &impl RoutingEngine,
    request: &RouteRequest,
    mut body: Value,
) -> Result<Vec<u32>, ApiProblem> {
    let count = u32::try_from(request.stops.len()).map_err(|_| UpstreamError::Decode)?;
    if count < 4 {
        return Ok((0..count).collect());
    }
    let order = match engine.order(&body).await {
        Err(ApiProblem(problem))
            if is_no_route(&problem) && request::leaves_out_unpaved(request) =>
        {
            request::allow_unpaved(&mut body);
            engine.order(&body).await?
        }
        answer => answer?,
    };
    // Only an order of the same positions with both ends in place is passed on.
    let mut sorted = order.clone();
    sorted.sort_unstable();
    let ends = order.first() == Some(&0) && order.last() == Some(&(count - 1));
    if !ends || !sorted.into_iter().eq(0..count) {
        return Err(UpstreamError::Decode.into());
    }
    Ok(order)
}

/// Lists on each route what it still has of what was to be avoided.
async fn mark(
    engine: &impl RoutingEngine,
    mode: StreetMode,
    checked: &[RouteAvoid],
    unpaved_needed: bool,
    answer: &mut Osrm,
) {
    for route in answer.routes.iter_mut().filter_map(Value::as_object_mut) {
        let unmet = match ways(engine, route, mode).await {
            Some(ways) => checked
                .iter()
                .copied()
                .filter(|avoid| has(&ways, *avoid))
                .collect(),
            // The engine couldn't say which ways the route follows, such as on one too long to
            // trace, so only what's certain is told.
            None if unpaved_needed => vec![RouteAvoid::Unpaved],
            None => Vec::new(),
        };
        if !unmet.is_empty() {
            route.insert(FIELD.to_owned(), json!(unmet));
        }
    }
}

/// A ride that goes round the busy roads the first one takes, if there is one that isn't much
/// longer. Valhalla only weighs roads by how busy they are, and on real streets that seldom moves
/// a ride off one, so the stretches it took are left out and the ride is planned again.
async fn quieter(
    engine: &impl RoutingEngine,
    request: &RouteRequest,
    mut body: Value,
    answer: &Osrm,
) -> Option<Value> {
    let first = answer.routes.first()?.as_object()?;
    let longest = distance(first)? * QUIETER_DETOUR;
    let mut taken = ways(engine, first, request.mode).await?;
    let before = busy_m(&taken);
    let mut left_out: Vec<[f64; 2]> = Vec::new();
    let mut best: Option<(f64, Value)> = None;
    body.as_object_mut()?.remove("alternates");
    for _ in 0..QUIETER_TRIES {
        let more = to_leave_out(&taken, &request.stops);
        if more.is_empty() || left_out.len() + more.len() > MOST_LEFT_OUT {
            break;
        }
        left_out.extend(more);
        request::leave_out(&mut body, &left_out);
        let Some((route, ways)) = shorter_than(longest, engine, request, &body).await else {
            break;
        };
        let busy = busy_m(&ways);
        taken = ways;
        if best.as_ref().is_none_or(|(least, _)| busy < *least) {
            best = Some((busy, route));
        }
    }
    // A longer ride has to be worth it.
    best.filter(|(busy, _)| *busy <= SHORT_STRETCH_M || *busy < before / 2.0)
        .map(|(_, route)| route)
}

/// The engine's best route and the ways it follows, unless it is longer than wanted.
async fn shorter_than(
    longest: f64,
    engine: &impl RoutingEngine,
    request: &RouteRequest,
    body: &Value,
) -> Option<(Value, Vec<Way>)> {
    let route = engine.routes(body).await.ok()?.routes.into_iter().next()?;
    let found = route.as_object()?;
    if distance(found)? > longest {
        return None;
    }
    let ways = ways(engine, found, request.mode).await?;
    Some((route, ways))
}

/// The length of an OSRM route, in metres.
fn distance(route: &Map<String, Value>) -> Option<f64> {
    route.get("distance")?.as_f64()
}

/// A position on each busy stretch, other than crossings and those next to a stop. None when the
/// ride has too little busy road to matter.
fn to_leave_out(ways: &[Way], stops: &[[f64; 2]]) -> Vec<[f64; 2]> {
    if busy_m(ways) <= SHORT_STRETCH_M {
        return Vec::new();
    }
    ways.iter()
        .filter(|way| is_busy(way) && way.length_m > CROSSING_M)
        .filter_map(|way| way.middle)
        .filter(|middle| {
            stops
                .iter()
                .all(|stop| metres(*stop, *middle) > NEAR_STOP_M)
        })
        .collect()
}

/// The distance between two positions near each other, in metres.
fn metres([lon, lat]: [f64; 2], [lon2, lat2]: [f64; 2]) -> f64 {
    const METRES_PER_DEGREE: f64 = 111_195.0;
    let east = (lon2 - lon) * f64::midpoint(lat, lat2).to_radians().cos();
    east.hypot(lat2 - lat) * METRES_PER_DEGREE
}

/// The engine's routes, and whether they had to take unpaved roads against the request. Leaving
/// those out is absolute in Valhalla, so when nothing else leads there the routes are asked for
/// again with them allowed.
async fn routes(
    engine: &impl RoutingEngine,
    request: &RouteRequest,
    mut body: Value,
) -> Result<(Osrm, bool), ApiProblem> {
    match engine.routes(&body).await {
        Err(ApiProblem(problem))
            if is_no_route(&problem) && request::leaves_out_unpaved(request) =>
        {
            request::allow_unpaved(&mut body);
            Ok((engine.routes(&body).await?, true))
        }
        answer => Ok((answer?, false)),
    }
}

fn is_no_route(problem: &Problem) -> bool {
    problem.kind == Problem::of(ProblemKind::NoRoute).kind
}

/// The ways a route follows. Each leg is asked for on its own, as the engine can't follow a line on
/// through a stop halfway along a road.
async fn ways(
    engine: &impl RoutingEngine,
    route: &Map<String, Value>,
    mode: StreetMode,
) -> Option<Vec<Way>> {
    let mut ways = Vec::new();
    for leg in route.get("legs")?.as_array()? {
        let steps = leg.get("steps")?.as_array()?;
        let shape = polyline::join(
            steps
                .iter()
                .filter_map(|step| step.get("geometry")?.as_str()),
        );
        ways.extend(engine.ways(&shape, request::costing(mode)).await.ok()?);
    }
    Some(ways)
}

/// The length of the ways of one sort, in metres.
fn length(ways: &[Way], wanted: impl Fn(&Way) -> bool) -> f64 {
    ways.iter()
        .filter(|way| wanted(way))
        .map(|way| way.length_m)
        .sum()
}

/// A main road with no lane for bicycles.
fn is_busy(way: &Way) -> bool {
    way.main_road && !way.cycle_lane
}

fn busy_m(ways: &[Way]) -> f64 {
    length(ways, is_busy)
}

/// Whether the ways a route follows include what was to be avoided.
fn has(ways: &[Way], avoid: RouteAvoid) -> bool {
    match avoid {
        RouteAvoid::Stairs => ways.iter().any(|way| way.stairs),
        RouteAvoid::BusyRoads => busy_m(ways) > SHORT_STRETCH_M,
        RouteAvoid::Unpaved => length(ways, |way| way.unpaved) > SHORT_STRETCH_M,
        RouteAvoid::Tolls | RouteAvoid::Highways | RouteAvoid::Ferries => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaves_out_busy_stretches_but_not_crossings_or_those_at_a_stop() {
        let busy = |length_m, lon| Way {
            length_m,
            main_road: true,
            middle: Some([lon, 0.0]),
            ..Way::default()
        };
        let quiet = Way {
            main_road: false,
            ..busy(300.0, 0.02)
        };
        // A thousandth of a degree is about 111 m.
        let ways = [busy(80.0, 0.001), busy(15.0, 0.01), quiet, busy(80.0, 0.03)];
        assert_eq!(
            to_leave_out(&ways, &[[0.0, 0.0], [0.05, 0.0]]),
            [[0.03, 0.0]]
        );
    }

    #[test]
    fn short_stretches_do_not_count_but_any_stairs_do() {
        let way = Way {
            length_m: 60.0,
            ..Way::default()
        };
        let stairs = Way {
            length_m: 3.0,
            stairs: true,
            ..Way::default()
        };
        let gravel = Way {
            unpaved: true,
            ..way.clone()
        };
        let arterial = Way {
            main_road: true,
            ..way.clone()
        };
        let with_lane = Way {
            cycle_lane: true,
            ..arterial.clone()
        };
        assert!(has(&[way, stairs], RouteAvoid::Stairs));
        assert!(!has(std::slice::from_ref(&gravel), RouteAvoid::Unpaved));
        assert!(has(&[gravel.clone(), gravel], RouteAvoid::Unpaved));
        assert!(has(
            &[arterial.clone(), arterial.clone()],
            RouteAvoid::BusyRoads
        ));
        assert!(!has(
            &[arterial, with_lane.clone(), with_lane],
            RouteAvoid::BusyRoads
        ));
    }
}
