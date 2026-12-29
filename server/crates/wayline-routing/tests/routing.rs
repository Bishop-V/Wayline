//! The routing module's endpoints against a fake Valhalla on this machine that answers with
//! Valhalla answers written from its documented formats in `fixtures/`, so no test needs a
//! routing engine or the network.

use std::{
    net::SocketAddr,
    sync::{Arc, Mutex, PoisonError},
};

use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::State,
    http::{HeaderMap, Request, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use tower::ServiceExt;
use wayline_kit::{Module, Readiness, Shared, USER_AGENT};
use wayline_model::Source;
use wayline_routing::{Config, Routing};

const ROUTE: &str = include_str!("fixtures/route-lisbon.json");
const ISOCHRONE: &str = include_str!("fixtures/isochrone-nairobi.json");
const NO_PATH: &str = include_str!("fixtures/error-no-path.json");
const UNREACHABLE: &str = include_str!("fixtures/error-unreachable.json");
const NO_EDGES: &str = include_str!("fixtures/error-no-edges.json");

/// What the fake Valhalla saw, and what it answers.
#[derive(Default)]
struct Fake {
    paths: Vec<String>,
    bodies: Vec<Value>,
    headers: Vec<HeaderMap>,
    /// An error answer for `/route`, in place of the route.
    error: Option<&'static str>,
    /// Whether `/route` finds nothing until unpaved roads are allowed.
    only_unpaved: bool,
    /// The answer for `/trace_attributes`, or nothing for one that fails.
    ways: Option<Value>,
    /// The same once a route has been asked to leave places out.
    ways_around: Option<Value>,
    /// The order `/optimized_route` puts the positions in.
    order: Vec<u32>,
}

type Shared_ = Arc<Mutex<Fake>>;

fn record(fake: &Shared_, path: &str, headers: HeaderMap, body: Value) -> Option<&'static str> {
    let mut fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
    fake.paths.push(path.to_owned());
    fake.bodies.push(body);
    fake.headers.push(headers);
    fake.error
}

async fn route(
    State(fake): State<Shared_>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let paved_only = body["costing_options"]["auto"]["exclude_unpaved"] == true;
    let error = record(&fake, "/route", headers, body);
    let only_unpaved = fake
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .only_unpaved;
    match error.or((only_unpaved && paved_only).then_some(NO_PATH)) {
        Some(error) => (
            StatusCode::BAD_REQUEST,
            [(header::CONTENT_TYPE, "application/json")],
            error,
        )
            .into_response(),
        None => ([(header::CONTENT_TYPE, "application/json")], ROUTE).into_response(),
    }
}

/// Answers Valhalla's native format, with the locations in the order to visit them.
async fn optimized(
    State(fake): State<Shared_>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let paved_only = body["costing_options"]["auto"]["exclude_unpaved"] == true;
    let error = record(&fake, "/optimized_route", headers, body);
    let (order, only_unpaved) = {
        let fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
        (fake.order.clone(), fake.only_unpaved)
    };
    // Valhalla 3.9.3 answers 442 for most places it can't get to, and 441 when its matrix finds
    // one with no way to it at all.
    if let Some(error) = error.or((only_unpaved && paved_only).then_some(UNREACHABLE)) {
        let json = [(header::CONTENT_TYPE, "application/json")];
        return (StatusCode::BAD_REQUEST, json, error).into_response();
    }
    let locations: Vec<Value> = order
        .iter()
        .map(|index| json!({ "original_index": index }))
        .collect();
    Json(json!({ "trip": { "locations": locations } })).into_response()
}

async fn isochrone(
    State(fake): State<Shared_>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    record(&fake, "/isochrone", headers, body);
    ([(header::CONTENT_TYPE, "application/json")], ISOCHRONE).into_response()
}

async fn trace(
    State(fake): State<Shared_>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let line = body["encoded_polyline"].clone();
    record(&fake, "/trace_attributes", headers, body);
    let ways = {
        let fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
        let around = fake
            .bodies
            .iter()
            .rev()
            .find(|body| body.get("locations").is_some())
            .is_some_and(|body| body.get("exclude_locations").is_some());
        let around = fake.ways_around.clone().filter(|_| around);
        around.or_else(|| fake.ways.clone())
    };
    match ways {
        Some(edges) => Json(json!({ "edges": edges, "shape": line })).into_response(),
        None => (StatusCode::BAD_REQUEST, r#"{"error_code":443}"#).into_response(),
    }
}

async fn fake_valhalla() -> (SocketAddr, Shared_) {
    let fake = Shared_::default();
    let app = Router::new()
        .route("/route", post(route))
        .route("/optimized_route", post(optimized))
        .route("/isochrone", post(isochrone))
        .route("/trace_attributes", post(trace))
        .route("/status", get(|| async { r#"{"version":"3.5.1"}"# }))
        .with_state(Arc::clone(&fake));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move { axum::serve(listener, app).await.expect("serve") });
    (address, fake)
}

/// Greater Lisbon, roughly: the area the test server routes in.
fn lisbon() -> Vec<Vec<[f64; 2]>> {
    vec![vec![
        [-9.5, 38.6],
        [-8.9, 38.6],
        [-8.9, 38.9],
        [-9.5, 38.9],
        [-9.5, 38.6],
    ]]
}

async fn module(url: String, coverage: Vec<Vec<[f64; 2]>>) -> (Router, Arc<Routing>) {
    let config = Config {
        valhalla_url: url,
        ..Config::default()
    };
    let shared = Shared::new()
        .with_source(Source {
            server: "maps.example.org".to_owned(),
            name: "Example Maps".to_owned(),
        })
        .with_coverage(coverage);
    let routing = Arc::new(Routing::build(config, &shared).await.expect("module"));
    (routing.routes(), routing)
}

async fn post_json(app: &Router, path: &str, body: &Value) -> (StatusCode, HeaderMap, Value) {
    let response = app
        .clone()
        .oneshot(
            Request::post(path)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::COOKIE, "visitor=secret")
                .header("x-forwarded-for", "203.0.113.9")
                .body(Body::from(body.to_string()))
                .expect("request"),
        )
        .await
        .expect("response");
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = to_bytes(response.into_body(), 1 << 20).await.expect("body");
    let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, headers, value)
}

fn calls(fake: &Shared_) -> usize {
    fake.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .paths
        .len()
}

fn lisbon_trip() -> Value {
    json!({
        "mode": "drive",
        "stops": [[-9.149994, 38.725419], [-9.1399, 38.7137]],
        "alternatives": true,
        "avoid": ["tolls"],
    })
}

#[tokio::test]
async fn routes_come_back_as_wayline_routes() {
    let (address, fake) = fake_valhalla().await;
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let (status, headers, body) = post_json(&app, "/routes", &lisbon_trip()).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");

    assert_eq!(body["source"]["server"], "maps.example.org");
    assert_eq!(body["providers"][0]["name"], "Valhalla");
    assert_eq!(body["providers"][1]["licence"], "ODbL-1.0");
    let routes = body["routes"].as_array().expect("routes");
    assert_eq!(routes.len(), 2, "the best route and one alternative");
    let best = &routes[0];
    assert_eq!(best["distance_m"], 1590.3);
    assert_eq!(best["duration_s"], 165.8);
    assert_eq!(best["shape"], "uqrzhAranmP|wIceGniJ_rG~Ww|A");
    let leg = &best["legs"][0];
    assert_eq!(leg["summary"], "Avenida da Liberdade, Rua do Ouro");
    // The leg's line joins its steps' lines without repeating their shared points.
    assert_eq!(leg["shape"], best["shape"]);
    let steps = leg["steps"].as_array().expect("steps");
    assert_eq!(steps.len(), 3);
    assert_eq!(steps[0]["maneuver"], "depart");
    assert_eq!(steps[0]["street"], "Avenida da Liberdade");
    assert_eq!(steps[0]["location"], json!([-9.149994, 38.725419]));
    assert_eq!(steps[1]["maneuver"], "turn");
    assert_eq!(steps[1]["modifier"], "left");
    assert_eq!(steps[1]["instruction"], "Turn left onto Rua do Ouro.");
    assert!(
        steps[2].get("street").is_none(),
        "an empty name is left out"
    );
    // A street with no name goes by its number.
    assert_eq!(routes[1]["legs"][0]["steps"][0]["street"], "N6");

    let fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
    let sent = &fake.bodies[0];
    assert_eq!(sent["costing"], "auto");
    assert_eq!(sent["format"], "osrm");
    assert_eq!(sent["alternates"], 2);
    assert_eq!(sent["language"], "en-US");
    assert_eq!(sent["costing_options"]["auto"]["use_tolls"], 0);
    let headers = &fake.headers[0];
    assert_eq!(headers[header::USER_AGENT], USER_AGENT);
    assert!(headers.get(header::COOKIE).is_none());
    assert!(headers.get("x-forwarded-for").is_none());
}

#[tokio::test]
async fn navigation_routes_keep_the_osrm_shape_for_guidance() {
    let (address, fake) = fake_valhalla().await;
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let mut trip = lisbon_trip();
    trip["units"] = json!("imperial");
    trip["language"] = json!("pt-PT");
    let (status, headers, body) = post_json(&app, "/routes/navigation", &trip).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(body["code"], "Ok");
    assert_eq!(body["source"]["name"], "Example Maps");
    let step = &body["routes"][0]["legs"][0]["steps"][0];
    assert_eq!(
        step["voiceInstructions"][0]["announcement"],
        "Drive southeast on Avenida da Liberdade."
    );
    assert_eq!(
        step["bannerInstructions"][0]["primary"]["text"],
        "Avenida da Liberdade"
    );
    assert_eq!(body["waypoints"].as_array().map(Vec::len), Some(2));
    assert!(
        body.get("id").is_none(),
        "only the OSRM fields pass through"
    );
    let fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
    assert_eq!(
        fake.bodies[0]["filters"]["attributes"],
        json!(["shape_attributes.speed_limit"]),
        "guidance shows the speed limit"
    );
}

#[tokio::test]
async fn a_walk_that_still_has_stairs_says_so() {
    let (address, fake) = fake_valhalla().await;
    fake.lock().unwrap_or_else(PoisonError::into_inner).ways = Some(json!([
        { "length": 0.4, "use": "footway", "road_class": "service_other", "unpaved": false },
        { "length": 0.01, "use": "steps", "road_class": "service_other", "unpaved": false },
    ]));
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let mut walk = lisbon_trip();
    walk["mode"] = json!("walk");
    walk["avoid"] = json!(["stairs", "unpaved", "busy-roads", "tolls"]);
    for path in ["/routes", "/routes/navigation"] {
        let (status, _, body) = post_json(&app, path, &walk).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(
            body["routes"][0]["avoid_unmet"],
            json!(["stairs"]),
            "{path}"
        );
    }
    let fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
    assert_eq!(
        fake.bodies[0]["costing_options"]["pedestrian"],
        json!({ "step_penalty": 3600 }),
        "what is for driving or cycling is ignored on foot"
    );
    assert_eq!(fake.paths[1], "/trace_attributes");
    assert_eq!(fake.bodies[1]["costing"], "pedestrian");
}

#[tokio::test]
async fn a_drive_takes_an_unpaved_road_when_nothing_else_leads_there_and_says_so() {
    let (address, fake) = fake_valhalla().await;
    fake.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .only_unpaved = true;
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let mut drive = lisbon_trip();
    drive["avoid"] = json!(["unpaved", "tolls"]);
    // Also when the engine can't say which roads the route follows.
    for ways in [
        Some(
            json!([{ "length": 2.0, "use": "road", "road_class": "unclassified", "unpaved": true }]),
        ),
        None,
    ] {
        fake.lock().unwrap_or_else(PoisonError::into_inner).ways = ways;
        let (status, _, body) = post_json(&app, "/routes", &drive).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["routes"][0]["avoid_unmet"], json!(["unpaved"]));
    }
    let fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
    assert_eq!(
        fake.bodies[0]["costing_options"]["auto"],
        json!({ "exclude_unpaved": true, "use_tolls": 0 })
    );
    assert_eq!(
        fake.bodies[1]["costing_options"]["auto"],
        json!({ "use_tolls": 0 })
    );
}

#[tokio::test]
async fn a_ride_goes_round_the_busy_road_the_first_one_takes() {
    let (address, fake) = fake_valhalla().await;
    let ways = |class: &str| {
        Some(json!([
            { "length": 0.2, "road_class": "residential", "begin_shape_index": 0, "end_shape_index": 1 },
            { "length": 0.9, "road_class": class, "begin_shape_index": 1, "end_shape_index": 2 },
        ]))
    };
    {
        let mut fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
        fake.ways = ways("primary");
        fake.ways_around = ways("residential");
    }
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let mut ride = lisbon_trip();
    ride["mode"] = json!("bike");
    ride["avoid"] = json!(["busy-roads"]);
    let (status, _, body) = post_json(&app, "/routes", &ride).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body["routes"].as_array().map(Vec::len),
        Some(2),
        "a way round found before isn't listed twice"
    );
    assert!(body["routes"][0].get("avoid_unmet").is_none());
    let fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
    let asked: Vec<&Value> = fake
        .bodies
        .iter()
        .filter(|body| body.get("locations").is_some())
        .collect();
    assert_eq!(asked.len(), 2, "one way round is enough");
    assert_eq!(
        asked[1]["exclude_locations"].as_array().map(Vec::len),
        Some(1),
        "only the busy stretch is left out"
    );
    assert!(asked[1].get("alternates").is_none());
}

#[tokio::test]
async fn a_ride_with_no_way_round_a_busy_road_says_so() {
    let (address, fake) = fake_valhalla().await;
    fake.lock().unwrap_or_else(PoisonError::into_inner).ways = Some(json!([
        { "length": 0.9, "road_class": "primary", "begin_shape_index": 0, "end_shape_index": 2 },
    ]));
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let mut ride = lisbon_trip();
    ride["mode"] = json!("bike");
    ride["avoid"] = json!(["busy-roads"]);
    let (status, _, body) = post_json(&app, "/routes", &ride).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body["routes"].as_array().map(Vec::len),
        Some(2),
        "a way that is no quieter isn't offered"
    );
    assert_eq!(body["routes"][0]["avoid_unmet"], json!(["busy-roads"]));
}

#[tokio::test]
async fn a_route_with_nothing_left_to_avoid_is_unmarked() {
    let (address, fake) = fake_valhalla().await;
    let quiet = json!([{ "length": 2.0, "use": "road", "road_class": "residential" }]);
    fake.lock().unwrap_or_else(PoisonError::into_inner).ways = Some(quiet);
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let mut ride = lisbon_trip();
    ride["mode"] = json!("bike");
    ride["avoid"] = json!(["busy-roads"]);
    let (status, _, body) = post_json(&app, "/routes", &ride).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["routes"][0].get("avoid_unmet").is_none());

    // The choices there were before ask the engine for nothing more than the route.
    let before = calls(&fake);
    post_json(&app, "/routes", &lisbon_trip()).await;
    assert_eq!(calls(&fake), before + 1);
    let fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
    assert_eq!(
        fake.bodies[0]["costing_options"]["bicycle"],
        json!({ "bicycle_type": "hybrid", "use_hills": 0.25, "use_roads": 0 })
    );
}

#[tokio::test]
async fn only_driving_guidance_asks_for_speed_limits() {
    let (address, fake) = fake_valhalla().await;
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let mut walk = lisbon_trip();
    walk["mode"] = json!("walk");
    walk["avoid"] = json!([]);
    let (status, _, body) = post_json(&app, "/routes/navigation", &walk).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, _, _) = post_json(&app, "/routes", &lisbon_trip()).await;
    assert_eq!(status, StatusCode::OK);
    let fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
    assert_eq!(fake.bodies.len(), 2);
    assert!(fake.bodies.iter().all(|body| body.get("filters").is_none()));
}

#[tokio::test]
async fn a_place_outside_the_area_is_a_clear_problem() {
    let (address, fake) = fake_valhalla().await;
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    // Lisbon to Porto: the destination is outside the area.
    let trip = json!({ "mode": "drive", "stops": [[-9.14, 38.72], [-8.61, 41.15]] });
    let (status, _, body) = post_json(&app, "/routes", &trip).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["type"], "/api/wayline/v1/problems/outside-coverage");
    assert_eq!(
        body["detail"],
        "The destination is outside the area this server routes in."
    );

    let area = json!({ "mode": "walk", "center": [-8.61, 41.15], "minutes": [15] });
    let (status, _, body) = post_json(&app, "/isochrones", &area).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["type"], "/api/wayline/v1/problems/outside-coverage");
    assert_eq!(calls(&fake), 0, "Valhalla isn't asked");
}

#[tokio::test]
async fn requests_outside_the_limits_are_refused_before_valhalla() {
    let (address, fake) = fake_valhalla().await;
    let (app, _) = module(format!("http://{address}"), Vec::new()).await;
    let many: Vec<[f64; 2]> = (0..21)
        .map(|index| [f64::from(index) * 0.01, 0.0])
        .collect();
    let bad = [
        json!({ "mode": "walk", "stops": [[-9.14, 38.72]] }),
        json!({ "mode": "walk", "stops": many }),
        json!({ "mode": "walk", "stops": [[-9.14, 38.72], [190.0, 38.72]] }),
        json!({ "mode": "walk", "stops": [[-9.14, 38.72], [-9.14, 38.72]] }),
        json!({ "mode": "walk", "stops": [[-9.14, 38.72], [-9.13, 38.71]], "heading": 400 }),
        json!({ "mode": "walk", "stops": [[-9.14, 38.72], [-9.13, 38.71]], "preference": "shortest" }),
        json!({ "mode": "walk", "stops": [[-9.14, 38.72], [-9.13, 38.71]], "language": "en_US" }),
        json!({ "mode": "walk", "stops": [[-9.14, 38.72], [-9.13, 38.71]], "speed": 5 }),
        json!({ "mode": "fly", "stops": [[-9.14, 38.72], [-9.13, 38.71]] }),
    ];
    for request in bad {
        let (status, _, body) = post_json(&app, "/routes", &request).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{request}");
        assert_eq!(body["type"], "/api/wayline/v1/problems/invalid-request");
    }
    for minutes in [json!([]), json!([121]), json!([5, 10, 15, 20, 25])] {
        let area = json!({ "mode": "walk", "center": [36.82, -1.29], "minutes": minutes });
        let (status, _, _) = post_json(&app, "/isochrones", &area).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{minutes}");
    }
    assert_eq!(calls(&fake), 0);
}

#[tokio::test]
async fn no_route_is_a_problem_without_valhallas_words() {
    let (address, fake) = fake_valhalla().await;
    let (app, _) = module(format!("http://{address}"), Vec::new()).await;
    let trip = json!({ "mode": "walk", "stops": [[-9.14, 38.72], [-9.13, 38.71]] });

    fake.lock().unwrap_or_else(PoisonError::into_inner).error = Some(NO_PATH);
    let (status, _, body) = post_json(&app, "/routes", &trip).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["type"], "/api/wayline/v1/problems/no-route");
    assert_eq!(body["detail"], "No route connects these places.");

    fake.lock().unwrap_or_else(PoisonError::into_inner).error = Some(NO_EDGES);
    let (status, _, body) = post_json(&app, "/routes/navigation", &trip).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(body["type"], "/api/wayline/v1/problems/no-route");
    assert!(!body.to_string().contains("edges"));
}

#[tokio::test]
async fn travel_time_areas_anywhere() {
    let (address, fake) = fake_valhalla().await;
    let (app, _) = module(format!("http://{address}"), Vec::new()).await;
    let area = json!({ "mode": "walk", "center": [36.8219, -1.2921], "minutes": [30, 15, 15] });
    let (status, headers, body) = post_json(&app, "/isochrones", &area).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(body["type"], "FeatureCollection");
    assert_eq!(body["source"]["server"], "maps.example.org");
    let features = body["features"].as_array().expect("features");
    assert_eq!(features.len(), 2);
    assert_eq!(features[0]["properties"]["contour"], 30);

    let fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
    let sent = &fake.bodies[0];
    assert_eq!(fake.paths[0], "/isochrone");
    assert_eq!(sent["costing"], "pedestrian");
    assert_eq!(sent["contours"], json!([{ "time": 15 }, { "time": 30 }]));
    assert_eq!(sent["polygons"], true);
    assert_eq!(sent["generalize"], 30);
}

#[tokio::test]
async fn an_engine_that_is_down_is_a_503_and_not_ready() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = listener.local_addr().expect("address");
    drop(listener);
    let (app, routing) = module(format!("http://{address}"), Vec::new()).await;
    let trip = json!({ "mode": "bike", "stops": [[-9.14, 38.72], [-9.13, 38.71]] });
    let (status, _, body) = post_json(&app, "/routes", &trip).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        body["type"],
        "/api/wayline/v1/problems/upstream-unavailable"
    );
    assert!(!body.to_string().contains(&address.port().to_string()));
    assert!(matches!(routing.ready().await, Readiness::NotReady(_)));

    let (address, _fake) = fake_valhalla().await;
    let (_, routing) = module(format!("http://{address}"), Vec::new()).await;
    assert_eq!(routing.ready().await, Readiness::Ready);
}

/// Five places around Lisbon: a start, three stops and a destination.
fn round_trip() -> Value {
    json!({
        "mode": "drive",
        "stops": [
            [-9.149994, 38.725419], [-9.1399, 38.7137], [-9.1427, 38.7369],
            [-9.1366, 38.7077], [-9.1600, 38.7200],
        ],
        "alternatives": true,
        "avoid": ["tolls"],
    })
}

#[tokio::test]
async fn stops_come_back_in_the_order_to_visit_them() {
    let (address, fake) = fake_valhalla().await;
    fake.lock().unwrap_or_else(PoisonError::into_inner).order = vec![0, 2, 1, 3, 4];
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let (status, headers, body) = post_json(&app, "/routes/order", &round_trip()).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(body["order"], json!([0, 2, 1, 3, 4]));
    assert_eq!(body["source"]["server"], "maps.example.org");
    assert_eq!(body["providers"][0]["name"], "Valhalla");

    let fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
    assert_eq!(fake.paths, ["/optimized_route"]);
    let sent = &fake.bodies[0];
    assert_eq!(sent["costing"], "auto");
    assert_eq!(sent["costing_options"]["auto"]["use_tolls"], 0);
    assert_eq!(sent["locations"].as_array().map(Vec::len), Some(5));
    // Only the order is wanted, in Valhalla's own format, which names each position.
    for key in ["format", "alternates", "banner_instructions"] {
        assert!(sent.get(key).is_none(), "{key}");
    }
    assert!(fake.headers[0].get(header::COOKIE).is_none());
}

#[tokio::test]
async fn one_stop_between_the_ends_has_only_one_order() {
    let (address, fake) = fake_valhalla().await;
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let mut trip = round_trip();
    trip["stops"].as_array_mut().expect("stops").truncate(3);
    let (status, _, body) = post_json(&app, "/routes/order", &trip).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["order"], json!([0, 1, 2]));
    assert_eq!(calls(&fake), 0);
}

#[tokio::test]
async fn an_order_keeps_the_limits_and_area_of_a_route() {
    let (address, fake) = fake_valhalla().await;
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let mut far = round_trip();
    far["stops"][2] = json!([36.82, -1.29]);
    let (status, _, body) = post_json(&app, "/routes/order", &far).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        body["detail"],
        "Stop 2 is outside the area this server routes in."
    );
    let mut many = round_trip();
    many["stops"] = json!(vec![[-9.14, 38.72]; 21]);
    let (status, _, body) = post_json(&app, "/routes/order", &many).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(calls(&fake), 0, "the engine isn't asked");
}

#[tokio::test]
async fn an_order_that_moves_an_end_or_repeats_a_stop_is_not_passed_on() {
    let (address, fake) = fake_valhalla().await;
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    for order in [
        vec![1, 0, 2, 3, 4],
        vec![0, 1, 1, 3, 4],
        vec![0, 1, 2, 4],
        vec![0, 1, 2, 3, 4, 5],
    ] {
        fake.lock().unwrap_or_else(PoisonError::into_inner).order = order.clone();
        let (status, _, _) = post_json(&app, "/routes/order", &round_trip()).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{order:?}");
    }
}

#[tokio::test]
async fn an_order_takes_unpaved_roads_when_nothing_else_leads_there() {
    let (address, fake) = fake_valhalla().await;
    {
        let mut fake = fake.lock().unwrap_or_else(PoisonError::into_inner);
        fake.only_unpaved = true;
        fake.order = vec![0, 3, 2, 1, 4];
    }
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    let mut trip = round_trip();
    trip["avoid"] = json!(["unpaved"]);
    let (status, _, body) = post_json(&app, "/routes/order", &trip).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["order"], json!([0, 3, 2, 1, 4]));
    assert_eq!(calls(&fake), 2);
}

#[tokio::test]
async fn an_order_to_a_place_with_no_way_to_it_is_no_route() {
    let (address, fake) = fake_valhalla().await;
    let (app, _) = module(format!("http://{address}"), lisbon()).await;
    for error in [UNREACHABLE, NO_PATH] {
        fake.lock().unwrap_or_else(PoisonError::into_inner).error = Some(error);
        let (status, _, body) = post_json(&app, "/routes/order", &round_trip()).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
        assert_eq!(body["detail"], "No route connects these places.");
    }
}
