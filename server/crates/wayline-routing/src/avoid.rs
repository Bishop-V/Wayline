//! What a route was asked to keep away from and couldn't. An engine only does so where it can, so
//! the routes it finds are checked against the ways they follow, and an app can say what's left.

use serde_json::{Map, Value, json};
use wayline_kit::ApiProblem;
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

/// Asks the engine for routes, marking each with what it was to keep away from and couldn't.
pub(crate) async fn plan(
    engine: &impl RoutingEngine,
    request: &RouteRequest,
    body: Value,
) -> Result<Osrm, ApiProblem> {
    let (mut answer, unpaved_needed) = routes(engine, request, body).await?;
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
    for route in answer.routes.iter_mut().filter_map(Value::as_object_mut) {
        let unmet = match ways(engine, route, request.mode).await {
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
    Ok(answer)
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

/// Whether the ways a route follows include what was to be avoided.
fn has(ways: &[Way], avoid: RouteAvoid) -> bool {
    let length = |wanted: fn(&Way) -> bool| -> f64 {
        ways.iter()
            .filter(|way| wanted(way))
            .map(|way| way.length_m)
            .sum()
    };
    match avoid {
        RouteAvoid::Stairs => ways.iter().any(|way| way.stairs),
        RouteAvoid::BusyRoads => length(|way| way.main_road && !way.cycle_lane) > SHORT_STRETCH_M,
        RouteAvoid::Unpaved => length(|way| way.unpaved) > SHORT_STRETCH_M,
        RouteAvoid::Tolls | RouteAvoid::Highways | RouteAvoid::Ferries => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
