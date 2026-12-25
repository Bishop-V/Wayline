#![allow(clippy::unwrap_used, reason = "test fixture assertions")]
//! The module end to end: made-up agencies served over HTTP, read by the module and asked for
//! over HTTP and a WebSocket.

use std::{
    net::{IpAddr, Ipv4Addr},
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use axum::{
    Extension, Router,
    body::{Body, to_bytes},
    extract::{Path, State},
    http::{HeaderMap, Request, StatusCode, header},
    response::{IntoResponse, Redirect, Response},
    routing::get,
};
use futures_util::{SinkExt, StreamExt};
use prost::Message as _;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};
use tower::ServiceExt;
use wayline_kit::{
    AlertSource, BoardFuture, BoardSource, Module, Private, Shared, Validate, Visitor,
};
use wayline_live::{
    Config, FeedConfig, Live,
    gtfs::{
        Alert, EntitySelector, FeedEntity, FeedHeader, FeedMessage, Position, TimeRange,
        TranslatedString, Translation, TripDescriptor, VehiclePosition,
    },
};
use wayline_model::{Departure, DeparturesResponse, Source, TransitMode};

const LISBON: [f64; 4] = [-9.3, 38.6, -9.0, 38.9];

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn vehicle(id: &str, route: &str, lon: f32, lat: f32, observed: u64) -> FeedEntity {
    FeedEntity {
        id: id.to_owned(),
        is_deleted: None,
        vehicle: Some(VehiclePosition {
            trip: Some(TripDescriptor {
                trip_id: Some(format!("trip-{id}")),
                route_id: Some(route.to_owned()),
                direction_id: None,
                start_time: None,
                start_date: None,
            }),
            position: Some(Position {
                latitude: lat,
                longitude: lon,
                bearing: Some(90.0),
            }),
            timestamp: Some(observed),
        }),
        alert: None,
    }
}

fn alert(title: &str, periods: &[(u64, u64)], about: Vec<EntitySelector>) -> FeedEntity {
    FeedEntity {
        id: title.to_owned(),
        is_deleted: None,
        vehicle: None,
        alert: Some(Alert {
            active_period: periods
                .iter()
                .map(|&(start, end)| TimeRange {
                    start: Some(start),
                    end: Some(end),
                })
                .collect(),
            informed_entity: about,
            header_text: Some(TranslatedString {
                translation: vec![Translation {
                    text: title.to_owned(),
                    language: None,
                }],
            }),
            description_text: None,
        }),
    }
}

fn feed(timestamp: u64, entity: Vec<FeedEntity>) -> Vec<u8> {
    FeedMessage {
        header: Some(FeedHeader {
            gtfs_realtime_version: "2.0".to_owned(),
            timestamp: Some(timestamp),
        }),
        entity,
    }
    .encode_to_vec()
}

/// Agencies' feeds by path, which a test can change while the module runs.
#[derive(Clone, Default)]
struct Agencies {
    feeds: Arc<Mutex<std::collections::HashMap<String, Vec<u8>>>>,
    asked: Arc<AtomicUsize>,
    unchanged: Arc<AtomicUsize>,
    headers: Arc<Mutex<Vec<HeaderMap>>>,
}

impl Agencies {
    fn publish(&self, path: &str, body: Vec<u8>) {
        self.feeds.lock().unwrap().insert(path.to_owned(), body);
    }

    async fn serve(&self) -> String {
        async fn answer(
            State(agencies): State<Agencies>,
            Path(path): Path<String>,
            headers: HeaderMap,
        ) -> Response {
            agencies.asked.fetch_add(1, Ordering::Relaxed);
            agencies.headers.lock().unwrap().push(headers.clone());
            let Some(body) = agencies.feeds.lock().unwrap().get(&path).cloned() else {
                return StatusCode::NOT_FOUND.into_response();
            };
            let tag = format!(
                "\"{:x}\"",
                body.iter().fold(7_u64, |sum, &byte| {
                    sum.wrapping_mul(31).wrapping_add(u64::from(byte))
                })
            );
            if headers
                .get(header::IF_NONE_MATCH)
                .is_some_and(|known| known == tag.as_str())
            {
                agencies.unchanged.fetch_add(1, Ordering::Relaxed);
                return StatusCode::NOT_MODIFIED.into_response();
            }
            ([(header::ETAG, tag)], body).into_response()
        }
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = Router::new()
            .route("/{path}", get(answer))
            .with_state(self.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}")
    }
}

fn config(feeds: &[(&str, FeedConfig)]) -> Config {
    let config = Config {
        feeds: feeds
            .iter()
            .map(|(id, feed)| ((*id).to_owned(), feed.clone()))
            .collect(),
        vehicle_poll_secs: 1,
        max_connections_per_visitor: 2,
        ..Config::default()
    };
    config.validate().unwrap();
    config
}

async fn start(config: Config) -> Arc<Live> {
    let live = Arc::new(Live::build(config, &Shared::new()).await.unwrap());
    for task in live.tasks() {
        tokio::spawn(task.run);
    }
    live
}

async fn ask(live: &Arc<Live>, path: &str) -> (StatusCode, Value) {
    let request = Request::get(path).body(Body::empty()).unwrap();
    let response = live.routes().oneshot(request).await.unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

/// Serves the module and gives back the address of `/live`.
async fn serve(live: &Arc<Live>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = live
        .routes()
        .layer(Extension(Visitor(Private::new(IpAddr::V4(
            Ipv4Addr::LOCALHOST,
        )))));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("ws://{address}/live")
}

async fn send(socket: &mut Socket, message: Value) {
    socket
        .send(Message::Text(message.to_string().into()))
        .await
        .unwrap();
}

/// The next message that isn't a ping.
async fn next(socket: &mut Socket) -> Value {
    loop {
        let message = tokio::time::timeout(Duration::from_secs(15), socket.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        if let Message::Text(text) = message {
            return serde_json::from_str(&text).unwrap();
        }
    }
}

/// The next message that `wanted` accepts.
async fn next_where(socket: &mut Socket, wanted: impl Fn(&Value) -> bool) -> Value {
    loop {
        let message = next(socket).await;
        if wanted(&message) {
            return message;
        }
    }
}

fn ids(answer: &Value) -> Vec<&str> {
    answer["vehicles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|vehicle| vehicle["id"].as_str().unwrap())
        .collect()
}

#[test]
fn reads_a_feed_made_by_another_implementation() {
    let message = FeedMessage::decode(include_bytes!("fixtures/city.pb").as_slice()).unwrap();
    assert_eq!(message.header.unwrap().timestamp, Some(1_797_000_000));
    assert_eq!(message.entity.len(), 4);
    let tram = message.entity[0].vehicle.as_ref().unwrap();
    let trip = tram.trip.as_ref().unwrap();
    assert_eq!(trip.trip_id.as_deref(), Some("t-100"));
    assert_eq!(trip.route_id.as_deref(), Some("28E"));
    assert_eq!(trip.direction_id, Some(1));
    let position = tram.position.as_ref().unwrap();
    assert_eq!((position.latitude, position.longitude), (38.7139, -9.1334));
    assert_eq!(position.bearing, Some(92.5));
    assert_eq!(tram.timestamp, Some(1_796_999_980));
    assert_eq!(message.entity[2].is_deleted, Some(true));
    let alert = message.entity[3].alert.as_ref().unwrap();
    assert_eq!(alert.active_period[0].start, Some(1_796_990_000));
    assert_eq!(alert.informed_entity[0].route_type, Some(0));
    assert_eq!(alert.informed_entity[1].stop_id.as_deref(), Some("s-9"));
    let trip = alert.informed_entity[2].trip.as_ref().unwrap();
    assert_eq!(
        (trip.trip_id.as_deref(), trip.direction_id),
        (Some("t-100"), Some(0))
    );
    let title = alert.header_text.as_ref().unwrap();
    assert_eq!(title.translation[1].language.as_deref(), Some("en"));
    assert!(
        alert.description_text.as_ref().unwrap().translation[0]
            .text
            .contains("Graça")
    );
}

#[tokio::test]
async fn answers_the_fresh_vehicles_of_every_feed_in_view() {
    let agencies = Agencies::default();
    let time = now();
    agencies.publish(
        "trams",
        feed(
            time - 5,
            vec![
                vehicle("v1", "28E", -9.13, 38.71, time - 8),
                vehicle("old", "28E", -9.14, 38.71, time - 400),
                vehicle("lost", "28E", 0.0, 0.0, time),
                vehicle("away", "28E", -8.61, 41.15, time),
                FeedEntity {
                    is_deleted: Some(true),
                    ..vehicle("gone", "28E", -9.13, 38.71, time)
                },
            ],
        ),
    );
    agencies.publish(
        "buses",
        feed(time, vec![vehicle("v1", "728-20261", -9.1, 38.7, time)]),
    );
    agencies.publish(
        "stopped",
        feed(time - 600, vec![vehicle("s", "1", -9.1, 38.7, time)]),
    );
    let base = agencies.serve().await;
    let live = start(config(&[
        (
            "buses",
            FeedConfig {
                name: "City buses".to_owned(),
                website: "https://buses.example.org".to_owned(),
                vehicles: format!("{base}/buses"),
                versioned_route_ids: true,
                ..FeedConfig::default()
            },
        ),
        (
            "far",
            FeedConfig {
                vehicles: format!("{base}/far"),
                area: Some([174.0, -37.5, 175.5, -36.0]),
                ..FeedConfig::default()
            },
        ),
        (
            "missing",
            FeedConfig {
                vehicles: format!("{base}/missing"),
                ..FeedConfig::default()
            },
        ),
        (
            "stopped",
            FeedConfig {
                vehicles: format!("{base}/stopped"),
                ..FeedConfig::default()
            },
        ),
        (
            "trams",
            FeedConfig {
                vehicles: format!("{base}/trams"),
                ..FeedConfig::default()
            },
        ),
    ]))
    .await;
    // Nobody has asked for vehicles, so no agency was bothered.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(agencies.asked.load(Ordering::Relaxed), 0);

    let (status, answer) = ask(&live, "/live/vehicles?bbox=-9.3,38.6,-9.0,38.9").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ids(&answer), ["buses_v1", "trams_v1"]);
    assert_eq!(answer["more"], false);
    let feeds: Vec<_> = answer["feeds"]
        .as_array()
        .unwrap()
        .iter()
        .map(|feed| {
            (
                feed["id"].as_str().unwrap(),
                feed["stale"].as_bool().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        feeds,
        [
            ("buses", false),
            ("missing", true),
            ("stopped", true),
            ("trams", false)
        ]
    );
    assert_eq!(answer["providers"][0]["name"], "City buses");
    let bus = &answer["vehicles"][0];
    assert_eq!(bus["route_id"], "buses_728-20261");
    assert_eq!(bus["line_name"], "728");
    assert_eq!(bus["trip_id"], "buses_trip-v1");
    assert_eq!(bus["location"], json!([-9.1, 38.7]));
    assert_eq!(answer["vehicles"][1]["line_name"], "28E");

    let (_, elsewhere) = ask(&live, "/live/vehicles?bbox=170,-40,-170,-30").await;
    assert_eq!(ids(&elsewhere), Vec::<&str>::new());
    for bad in [
        "",
        "?bbox=1,2,3",
        "?bbox=0,60,1,50",
        "?bbox=0,0,NaN,1",
        "?bbox=0,0,999,1",
    ] {
        let (status, _) = ask(&live, &format!("/live/vehicles{bad}")).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
    }
}

#[tokio::test]
async fn a_vehicle_time_that_cannot_be_right_gives_way_to_the_feeds() {
    // 8 June 1989, long before any live feed.
    const LONG_AGO: u64 = 613_283_072;
    let agencies = Agencies::default();
    let time = now();
    agencies.publish(
        "broken",
        feed(
            time - 5,
            vec![
                vehicle("a", "1", -9.13, 38.71, LONG_AGO),
                vehicle("b", "1", -9.14, 38.71, LONG_AGO + 31),
                vehicle("hour", "1", -9.12, 38.71, time - 3600),
                vehicle("days", "1", -9.11, 38.71, time - 3 * 24 * 3600),
            ],
        ),
    );
    // With no time of its own, there is nothing to put in the vehicles' place.
    let mut unstated =
        FeedMessage::decode(feed(0, vec![vehicle("c", "1", -9.1, 38.7, LONG_AGO)]).as_slice())
            .unwrap();
    unstated.header.as_mut().unwrap().timestamp = None;
    agencies.publish("unstated", unstated.encode_to_vec());
    let base = agencies.serve().await;
    let one = |path: &str| FeedConfig {
        vehicles: format!("{base}/{path}"),
        ..FeedConfig::default()
    };
    let live = start(config(&[
        ("broken", one("broken")),
        ("unstated", one("unstated")),
    ]))
    .await;

    let (_, answer) = ask(&live, "/live/vehicles?bbox=-9.3,38.6,-9.0,38.9").await;
    assert_eq!(ids(&answer), ["broken_a", "broken_b"]);
    let reported = answer["feeds"][0]["updated_at"].as_str().unwrap();
    for shown in answer["vehicles"].as_array().unwrap() {
        assert_eq!(shown["observed_at"], reported);
    }
    assert_eq!(answer["feeds"][1]["stale"], true);
}

/// Feeds may redirect to another host, but only over https. A module that didn't allow it at all
/// would count the 303 as an answer, not as a failure.
#[tokio::test]
async fn refuses_a_feed_that_redirects_without_https() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let away = format!("http://localhost:{}/file", address.port());
    let app = Router::new().route(
        "/alerts",
        get(move || async move { Redirect::to(&away).into_response() }),
    );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let shared = Shared::new();
    let config = config(&[(
        "city-bus",
        FeedConfig {
            alerts: format!("http://{address}/alerts"),
            ..FeedConfig::default()
        },
    )]);
    let live = Arc::new(Live::build(config, &shared).await.unwrap());
    for task in live.tasks() {
        tokio::spawn(task.run);
    }
    let refused =
        "wayline_upstream_requests_total{upstream=\"gtfs-realtime\",outcome=\"failure\"} 1";
    tokio::time::timeout(Duration::from_secs(10), async {
        while !shared.metrics().render().contains(refused) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn sends_each_new_report_and_never_the_same_one_twice() {
    let agencies = Agencies::default();
    let time = now();
    agencies.publish(
        "trams",
        feed(time, vec![vehicle("v1", "28E", -9.13, 38.71, time)]),
    );
    let base = agencies.serve().await;
    let live = start(config(&[(
        "trams",
        FeedConfig {
            vehicles: format!("{base}/trams"),
            ..FeedConfig::default()
        },
    )]))
    .await;
    let address = serve(&live).await;
    let (mut socket, _) = connect_async(&address).await.unwrap();
    send(
        &mut socket,
        json!({"type": "subscribe", "id": "map", "view": LISBON}),
    )
    .await;
    let first = next_where(&mut socket, |message| message["feeds"][0]["stale"] == false).await;
    assert_eq!(
        (&first["type"], &first["id"]),
        (&json!("vehicles"), &json!("map"))
    );
    assert_eq!(first["vehicles"][0]["location"], json!([-9.13, 38.71]));

    // The feed is asked again meanwhile and says nothing changed, so nothing is sent.
    tokio::time::sleep(Duration::from_millis(2_500)).await;
    assert!(agencies.unchanged.load(Ordering::Relaxed) > 0);
    let published = std::time::Instant::now();
    agencies.publish(
        "trams",
        feed(time + 3, vec![vehicle("v1", "28E", -9.12, 38.72, time + 3)]),
    );
    let second = next(&mut socket).await;
    assert_eq!(second["vehicles"][0]["location"], json!([-9.12, 38.72]));
    assert!(published.elapsed() < Duration::from_secs(5));

    // The map moved away, then the client stopped following.
    send(
        &mut socket,
        json!({"type": "subscribe", "id": "map", "view": [2.2, 48.8, 2.5, 48.9]}),
    )
    .await;
    assert_eq!(next(&mut socket).await["vehicles"], json!([]));
    send(&mut socket, json!({"type": "unsubscribe", "id": "map"})).await;
    agencies.publish(
        "trams",
        feed(time + 6, vec![vehicle("v1", "28E", 2.3, 48.85, time + 6)]),
    );
    let more = tokio::time::timeout(Duration::from_secs(3), next(&mut socket)).await;
    assert!(more.is_err(), "{more:?}");

    // Nothing of the visitor reaches the agency.
    for headers in agencies.headers.lock().unwrap().iter() {
        let mut names: Vec<_> = headers.keys().map(header::HeaderName::as_str).collect();
        names.retain(|name| !["host", "accept", "user-agent", "if-none-match"].contains(name));
        assert_eq!(names, Vec::<&str>::new());
        assert!(
            headers["user-agent"]
                .to_str()
                .unwrap()
                .starts_with("Wayline/")
        );
    }
}

#[tokio::test]
async fn explains_what_a_connection_cannot_do() {
    let live = start(config(&[])).await;
    let address = serve(&live).await;
    let (mut socket, _) = connect_async(&address).await.unwrap();
    for (message, id) in [
        (json!({"type": "dance"}), Value::Null),
        (json!({"type": "subscribe", "id": "a"}), json!("a")),
        (
            json!({"type": "subscribe", "id": "a", "view": [0, 60, 1, 50]}),
            json!("a"),
        ),
        (
            json!({"type": "subscribe", "id": "a", "view": LISBON, "stops": ["x"]}),
            json!("a"),
        ),
        (
            json!({"type": "subscribe", "id": "a", "stops": ["x"]}),
            json!("a"),
        ),
        (
            json!({"type": "subscribe", "id": "", "view": LISBON}),
            json!(""),
        ),
    ] {
        send(&mut socket, message).await;
        let answer = next(&mut socket).await;
        assert_eq!(answer["type"], "error");
        assert_eq!(answer["id"], id);
        assert_eq!(answer["problem"]["status"], 400);
    }
    for count in 0..9 {
        send(
            &mut socket,
            json!({"type": "subscribe", "id": format!("v{count}"), "view": LISBON}),
        )
        .await;
        let expected = if count < 8 { "vehicles" } else { "error" };
        assert_eq!(next(&mut socket).await["type"], expected);
    }

    // Two connections from one address are allowed here, and closing one makes room again.
    let (second, _) = connect_async(&address).await.unwrap();
    assert!(connect_async(&address).await.is_err());
    drop(second);
    let again = async {
        while connect_async(&address).await.is_err() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(5), again)
        .await
        .unwrap();
}

fn departure(feed: &str, route: &str, stop: &str) -> Departure {
    Departure {
        kind: TransitMode::Bus,
        mode: "BUS".to_owned(),
        route_id: Some(format!("{feed}_{route}")),
        route_type: Some(3),
        direction_id: Some("1".to_owned()),
        route_short_name: "7".to_owned(),
        route_long_name: None,
        display_name: None,
        line_name: "7".to_owned(),
        colors: None,
        agency_name: None,
        headsign: String::new(),
        real_time: false,
        cancelled: false,
        trip_cancelled: false,
        trip_id: Some(format!("20261214_18:05_{feed}_t9")),
        stop_id: Some(format!("{feed}_{stop}")),
        stop_name: String::new(),
        stop_code: None,
        departure: "2026-12-14T18:05:00Z".to_owned(),
        scheduled_departure: None,
        time_zone: None,
        platform: None,
    }
}

/// A board with one departure of the feed named in the stop ID.
#[derive(Debug)]
struct Boards(Arc<Live>);

impl BoardSource for Boards {
    fn board(&self, stop_ids: Vec<String>) -> BoardFuture<'_> {
        Box::pin(async move {
            let departures = vec![departure("bergen", "7-old", "s1")];
            Ok(DeparturesResponse {
                source: Source {
                    server: "wayline.test".to_owned(),
                    name: "Wayline".to_owned(),
                },
                providers: Vec::new(),
                alerts: self.0.alerts_for(&stop_ids, &departures),
                stop_ids,
                time_zone: None,
                has_real_time: false,
                line_groups: Vec::new(),
                departures,
                answered_by: None,
                no_timetable: false,
            })
        })
    }
}

#[tokio::test]
async fn finds_the_alerts_for_a_board() {
    let of = |selector: EntitySelector| vec![selector];
    let route = |id: &str| EntitySelector {
        route_id: Some(id.to_owned()),
        ..EntitySelector::default()
    };
    let stop = |id: &str| EntitySelector {
        stop_id: Some(id.to_owned()),
        ..EntitySelector::default()
    };
    let trip = |id: &str| EntitySelector {
        trip: Some(TripDescriptor {
            trip_id: Some(id.to_owned()),
            ..TripDescriptor::default()
        }),
        ..EntitySelector::default()
    };
    let agencies = Agencies::default();
    let time = now();
    agencies.publish(
        "alerts",
        feed(
            time,
            vec![
                alert("route", &[], of(route("7-new"))),
                alert("other route", &[], of(route("70-new"))),
                alert("stop", &[], of(stop("s2"))),
                alert("departure's stop", &[], of(stop("s1"))),
                alert("other stop", &[], of(stop("s3"))),
                alert("trip", &[], of(trip("t9"))),
                alert("other trip", &[], of(trip("9"))),
                alert(
                    "kind",
                    &[],
                    of(EntitySelector {
                        route_type: Some(3),
                        ..EntitySelector::default()
                    }),
                ),
                alert(
                    "other direction",
                    &[],
                    of(EntitySelector {
                        direction_id: Some(0),
                        ..route("7-new")
                    }),
                ),
                alert("nothing named", &[], of(EntitySelector::default())),
                alert("over", &[(time - 90, time - 30)], of(route("7-new"))),
                alert("not yet", &[(time + 900, 0)], of(route("7-new"))),
                alert("now", &[(1, 5), (time - 90, 0)], of(route("7-new"))),
            ],
        ),
    );
    let base = agencies.serve().await;
    let alerts = FeedConfig {
        alerts: format!("{base}/alerts"),
        versioned_route_ids: true,
        ..FeedConfig::default()
    };
    let live = start(config(&[("bergen", alerts)])).await;
    let titles = |stops: &[&str], departures: &[Departure]| -> Vec<String> {
        let stops: Vec<_> = stops.iter().map(|&stop| stop.to_owned()).collect();
        live.alerts_for(&stops, departures)
            .into_iter()
            .map(|alert| alert.title)
            .collect()
    };
    let read = async {
        while titles(&["bergen_s2"], &[]).is_empty() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(5), read)
        .await
        .unwrap();

    assert_eq!(
        titles(&["bergen_s2"], &[departure("bergen", "7-old", "s1")]),
        ["route", "stop", "departure's stop", "trip", "kind", "now"]
    );
    // The same route number, kind and trip at another agency's stop have nothing to do with it.
    assert_eq!(
        titles(&["oslo_s2"], &[departure("oslo", "7-old", "s1")]),
        Vec::<String>::new()
    );

    let (_, all) = ask(&live, "/transit/alerts").await;
    assert_eq!(all["alerts"].as_array().unwrap().len(), 11);
    assert_eq!(all["alerts"][0]["affects"][0]["route_id"], "bergen_7-new");

    live.connect_boards(Arc::new(Boards(Arc::clone(&live))));
    let (mut socket, _) = connect_async(serve(&live).await).await.unwrap();
    send(
        &mut socket,
        json!({"type": "subscribe", "id": "stop", "stops": ["bergen_s2"]}),
    )
    .await;
    let board = next(&mut socket).await;
    assert_eq!(
        (&board["type"], &board["id"]),
        (&json!("departures"), &json!("stop"))
    );
    assert_eq!(board["board"]["stop_ids"], json!(["bergen_s2"]));
    assert_eq!(board["board"]["alerts"].as_array().unwrap().len(), 6);
}

#[test]
fn refuses_settings_that_cannot_work() {
    let with = |id: &str, feed: FeedConfig| Config {
        feeds: [(id.to_owned(), feed)].into(),
        ..Config::default()
    };
    let good = FeedConfig {
        vehicles: "https://transit.example.org/vehicles.pb".to_owned(),
        area: Some([176.0, -20.0, -178.0, -12.0]),
        ..FeedConfig::default()
    };
    assert_eq!(with("city-bus", good.clone()).validate(), Ok(()));
    for (id, feed) in [
        ("city bus", good.clone()),
        (
            "a",
            FeedConfig {
                vehicles: "vehicles.pb".to_owned(),
                ..good.clone()
            },
        ),
        (
            "a",
            FeedConfig {
                vehicles: String::new(),
                ..good.clone()
            },
        ),
        (
            "a",
            FeedConfig {
                area: Some([0.0, 50.0, 1.0, 40.0]),
                ..good.clone()
            },
        ),
    ] {
        assert!(with(id, feed.clone()).validate().is_err(), "{id} {feed:?}");
    }
    assert!(
        Config {
            vehicle_poll_secs: 0,
            ..Config::default()
        }
        .validate()
        .is_err()
    );
    assert!(
        Config {
            max_connections: 0,
            ..Config::default()
        }
        .validate()
        .is_err()
    );
}

/// A made-up agency's timetable: a bus that runs east along a parallel in the morning, and one
/// that leaves at 24:30, after midnight, on a tram line with a long name.
fn timetable(folder: &std::path::Path, name: &str) {
    use std::io::Write as _;
    let tables = [
        (
            "agency.txt",
            "\u{feff}agency_name,agency_url,agency_timezone\nTown,https://example.org,Europe/Lisbon\n",
        ),
        (
            "routes.txt",
            "route_id,route_short_name,route_long_name,route_type\nr-7,7,\"Hill, and back\",3\nr-night,Night tram,,900\n",
        ),
        (
            "trips.txt",
            "route_id,service_id,trip_id,trip_headsign,shape_id\nr-7,d,day,\"Harbour, East\",line\nr-night,d,late,Depot,\nr-7,d,loop,Loop,back\n",
        ),
        (
            "stop_times.txt",
            "trip_id,arrival_time,departure_time,stop_id,stop_sequence\nday,8:00:00,8:00:00,a,1\nday,8:30:00,8:30:00,b,2\nlate,24:30:00,24:30:00,a,1\nlate,25:10:00,25:10:00,b,2\n",
        ),
        (
            "shapes.txt",
            "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nline,38.71,-9.12,2\nline,38.71,-9.14,1\nback,38.75,-9.14,1\nback,38.75,-9.12,2\nback,38.75,-9.14,3\n",
        ),
    ];
    let file = std::fs::File::create(folder.join(format!("{name}.zip"))).unwrap();
    let mut zip = zip::ZipWriter::new(file);
    for (table, text) in tables {
        zip.start_file(table, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
}

/// A vehicle as feeds that send little report it: a trip ID, a position and a time.
fn bare(id: &str, trip: &str, lon: f32, lat: f32, observed: u64) -> FeedEntity {
    let mut entity = vehicle(id, "", lon, lat, observed);
    let found = entity.vehicle.as_mut().unwrap();
    found.trip = Some(TripDescriptor {
        trip_id: Some(trip.to_owned()),
        ..TripDescriptor::default()
    });
    found.position.as_mut().unwrap().bearing = None;
    entity
}

#[tokio::test]
async fn fills_in_what_the_timetable_knows_about_a_trip() {
    let folder = std::env::temp_dir().join(format!("wayline-live-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    timetable(&folder, "town");
    // Half past midnight on 2 January 2027 in Lisbon, in the run that belongs to the 1st.
    let night = 1_798_850_100_u64;
    let time = now();
    let agencies = Agencies::default();
    let mut routed = vehicle("routed", "r-7", -9.13, 38.71, time);
    routed
        .vehicle
        .as_mut()
        .unwrap()
        .trip
        .as_mut()
        .unwrap()
        .trip_id = Some("day".to_owned());
    let mut dated = bare("dated", "late", -9.13, 38.73, time);
    let trip = dated.vehicle.as_mut().unwrap().trip.as_mut().unwrap();
    trip.start_date = Some("20270105".to_owned());
    trip.start_time = Some("24:35:00".to_owned());
    agencies.publish(
        "town",
        feed(
            time,
            vec![
                bare("day", "day", -9.13, 38.71, time),
                routed,
                dated,
                bare("unknown", "nowhere", -9.13, 38.72, time),
            ],
        ),
    );
    let base = agencies.serve().await;
    let live = start(config(&[(
        "town",
        FeedConfig {
            vehicles: format!("{base}/town"),
            ..FeedConfig::default()
        },
    )]))
    .await;
    live.use_timetables(&folder);

    let (_, answer) = ask(&live, "/live/vehicles?bbox=-9.3,38.6,-9.0,38.9").await;
    let found = |id: &str| {
        answer["vehicles"]
            .as_array()
            .unwrap()
            .iter()
            .find(|vehicle| vehicle["id"] == format!("town_{id}"))
            .unwrap()
            .clone()
    };
    let day = found("day");
    assert_eq!(
        (&day["route_id"], &day["line_name"], &day["mode"]),
        (&json!("town_r-7"), &json!("7"), &json!("bus"))
    );
    assert_eq!(day["headsign"], "Harbour, East");
    assert_eq!(day["bearing"], 90.0);
    assert!(
        day["timetable_trip_id"]
            .as_str()
            .unwrap()
            .ends_with("_08:00_town_day")
    );
    // What the feed sends itself wins.
    assert_eq!(found("routed")["bearing"], 90.0);
    assert_eq!(found("routed")["line_name"], "7");
    let dated = found("dated");
    assert_eq!(dated["timetable_trip_id"], "20270105_24:35_town_late");
    // A long name isn't shown on the map, and there is no way or move to tell a direction by.
    assert_eq!(dated["mode"], "light-rail");
    assert_eq!(dated.get("line_name"), None);
    assert_eq!(dated.get("bearing"), None);
    let unknown = found("unknown");
    for field in [
        "route_id",
        "line_name",
        "mode",
        "headsign",
        "timetable_trip_id",
    ] {
        assert_eq!(unknown.get(field), None, "{field}");
    }

    // A later report: after midnight the run belongs to the day before, and a vehicle
    // that moved north without a bearing is heading north.
    agencies.publish(
        "town",
        feed(
            time + 2,
            vec![
                bare("dated", "late", -9.13, 38.731, time + 2),
                bare("unknown", "nowhere", -9.13, 38.721, time + 2),
                bare("night", "late", -9.13, 38.73, night),
            ],
        ),
    );
    tokio::time::sleep(Duration::from_millis(2_500)).await;
    let (_, answer) = ask(&live, "/live/vehicles?bbox=-9.3,38.6,-9.0,38.9").await;
    for vehicle in answer["vehicles"].as_array().unwrap() {
        match vehicle["id"].as_str().unwrap() {
            // Just after midnight on the 2nd is still the run of the 1st.
            "town_night" => assert_eq!(vehicle["timetable_trip_id"], "20270101_24:30_town_late"),
            _ => assert_eq!(vehicle["bearing"], 0.0, "{vehicle}"),
        }
    }
    std::fs::remove_dir_all(&folder).unwrap();
}

#[tokio::test]
async fn a_vehicle_on_a_doubled_stretch_faces_the_way_it_moves() {
    let folder = std::env::temp_dir().join(format!("wayline-live-back-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    timetable(&folder, "town");
    let time = now();
    let agencies = Agencies::default();
    let at =
        |lon: f32, observed: u64| feed(observed, vec![bare("bus", "loop", lon, 38.75, observed)]);
    agencies.publish("town", at(-9.128, time));
    let base = agencies.serve().await;
    let live = start(config(&[(
        "town",
        FeedConfig {
            vehicles: format!("{base}/town"),
            ..FeedConfig::default()
        },
    )]))
    .await;
    live.use_timetables(&folder);
    let bearing = async || {
        let (_, answer) = ask(&live, "/live/vehicles?bbox=-9.3,38.6,-9.0,38.9").await;
        answer["vehicles"][0]["bearing"].clone()
    };
    // Nothing says which way it goes yet, so it takes the first piece.
    assert_eq!(bearing().await, 90.0);
    // It moves west, on the way back, and then waits there.
    for (lon, later) in [(-9.131, 2), (-9.131, 4)] {
        agencies.publish("town", at(lon, time + later));
        tokio::time::sleep(Duration::from_millis(2_500)).await;
        assert_eq!(bearing().await, 270.0);
    }
    std::fs::remove_dir_all(&folder).unwrap();
}
