//! One live connection: what it follows and what it is sent.

use std::{
    collections::BTreeMap,
    net::IpAddr,
    sync::{Arc, PoisonError},
    time::Duration,
};

use axum::{
    body::Bytes,
    extract::ws::{Message, WebSocket},
};
use tokio::{
    sync::{OwnedSemaphorePermit, mpsc},
    task::AbortHandle,
    time::{Instant, MissedTickBehavior},
};
use wayline_kit::{ApiProblem, BoardSource};
use wayline_model::{LiveMessage, LiveRequest, Problem, ProblemKind, VehiclesInView};

use crate::{BAD_BOX, Live, config, feed::Watching};

/// The largest message a client may send.
pub(crate) const MAX_MESSAGE_BYTES: usize = 8 * 1024;
/// The most things one connection may follow.
const MAX_SUBSCRIPTIONS: usize = 8;
/// The longest name for a subscription.
const MAX_ID_BYTES: usize = 64;
/// How often to check that the client is still there.
const PING_EVERY: Duration = Duration::from_secs(30);
/// How long a client may be silent. Answering a ping counts.
const SILENCE: Duration = Duration::from_secs(75);
/// How long one message may take to send before the client counts as gone.
const SEND_WITHIN: Duration = Duration::from_secs(10);
/// How often to look for vehicles that went stale without a new report.
const RECHECK_EVERY: Duration = Duration::from_secs(10);
/// How often a followed departure board is asked for again.
const BOARD_EVERY: Duration = Duration::from_secs(20);

/// A connection's place among those the server has room for, given back when dropped.
pub(crate) struct Place {
    live: Arc<Live>,
    address: Option<IpAddr>,
    _permit: OwnedSemaphorePermit,
}

impl Place {
    pub(crate) fn take(live: &Arc<Live>, address: Option<IpAddr>) -> Result<Self, ApiProblem> {
        let permit = Arc::clone(&live.connections)
            .try_acquire_owned()
            .map_err(|_| {
                ApiProblem(
                    Problem::of(ProblemKind::UpstreamUnavailable)
                        .with_detail("This server has no room for another live connection."),
                )
            })?;
        if let Some(address) = address {
            let mut visitors = live.visitors.lock().unwrap_or_else(PoisonError::into_inner);
            let open = visitors.entry(address).or_default();
            if *open >= live.max_per_visitor {
                return Err(ApiProblem(
                    Problem::of(ProblemKind::RateLimited)
                        .with_detail("Too many live connections from here. Close one first."),
                ));
            }
            *open += 1;
        }
        Ok(Self {
            live: Arc::clone(live),
            address,
            _permit: permit,
        })
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let Some(address) = self.address else {
            return;
        };
        let mut visitors = self
            .live
            .visitors
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(open) = visitors.get_mut(&address) {
            *open -= 1;
            if *open == 0 {
                visitors.remove(&address);
            }
        }
    }
}

enum Subscription {
    View {
        view: [f64; 4],
        /// What the client was last sent, so nothing is sent twice.
        sent: Option<VehiclesInView>,
        _watching: Vec<Watching>,
    },
    Board {
        _follower: Follower,
    },
}

/// The task that keeps asking for one board. It ends with the subscription.
struct Follower(AbortHandle);

impl Drop for Follower {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// The client left, or can't keep up.
struct Gone;

struct Connection<'a> {
    socket: WebSocket,
    live: &'a Live,
    subscriptions: BTreeMap<String, Subscription>,
    boards: mpsc::Sender<LiveMessage>,
}

/// Runs a connection until the client leaves.
pub(crate) async fn serve(socket: WebSocket, live: &Live) {
    let (boards, mut board_updates) = mpsc::channel(8);
    let mut connection = Connection {
        socket,
        live,
        subscriptions: BTreeMap::new(),
        boards,
    };
    let mut reports = live.reports.subscribe();
    let mut ping = tokio::time::interval(PING_EVERY);
    let mut recheck = tokio::time::interval(RECHECK_EVERY);
    ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
    recheck.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut heard_at = Instant::now();
    loop {
        let step = tokio::select! {
            message = connection.socket.recv() => {
                heard_at = Instant::now();
                match message {
                    Some(Ok(Message::Text(text))) => connection.answer(&text).await,
                    Some(Ok(Message::Binary(_))) => connection.refuse(None, invalid("Send JSON as text messages.")).await,
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => Ok(()),
                    Some(Ok(Message::Close(_)) | Err(_)) | None => Err(Gone),
                }
            }
            // The module holds the other end for as long as the server runs.
            _ = reports.changed() => connection.send_vehicles().await,
            _ = recheck.tick() => connection.send_vehicles().await,
            Some(update) = board_updates.recv() => connection.send(&update).await,
            _ = ping.tick() => {
                if heard_at.elapsed() > SILENCE {
                    Err(Gone)
                } else {
                    connection.send_raw(Message::Ping(Bytes::new())).await
                }
            }
        };
        if step.is_err() {
            return;
        }
    }
}

fn invalid(detail: &str) -> Problem {
    Problem::of(ProblemKind::InvalidRequest).with_detail(detail)
}

impl Connection<'_> {
    async fn send_raw(&mut self, message: Message) -> Result<(), Gone> {
        match tokio::time::timeout(SEND_WITHIN, self.socket.send(message)).await {
            Ok(Ok(())) => Ok(()),
            _ => Err(Gone),
        }
    }

    async fn send(&mut self, message: &LiveMessage) -> Result<(), Gone> {
        // A board that was already on its way when the client stopped following it.
        if let LiveMessage::Departures { id, .. } = message
            && !matches!(self.subscriptions.get(id), Some(Subscription::Board { .. }))
        {
            return Ok(());
        }
        let text = serde_json::to_string(message).map_err(|_| Gone)?;
        self.send_raw(Message::Text(text.into())).await
    }

    async fn refuse(&mut self, id: Option<String>, problem: Problem) -> Result<(), Gone> {
        self.send(&LiveMessage::Error { id, problem }).await
    }

    async fn answer(&mut self, text: &str) -> Result<(), Gone> {
        let Ok(request) = serde_json::from_str::<LiveRequest>(text) else {
            return self
                .refuse(None, invalid("The message isn't a known live request."))
                .await;
        };
        match request {
            LiveRequest::Unsubscribe { id } => {
                self.subscriptions.remove(&id);
                Ok(())
            }
            LiveRequest::Subscribe { id, view, stops } => {
                match self.subscription(&id, view, stops) {
                    Ok(subscription) => {
                        self.subscriptions.insert(id, subscription);
                        self.send_vehicles().await
                    }
                    Err(detail) => self.refuse(Some(id), invalid(detail)).await,
                }
            }
        }
    }

    fn subscription(
        &self,
        id: &str,
        view: Option<[f64; 4]>,
        stops: Vec<String>,
    ) -> Result<Subscription, &'static str> {
        if id.is_empty() || id.len() > MAX_ID_BYTES {
            return Err("`id` must be 1 to 64 characters.");
        }
        if !self.subscriptions.contains_key(id) && self.subscriptions.len() >= MAX_SUBSCRIPTIONS {
            return Err("One connection can follow up to 8 things.");
        }
        match (view, stops.is_empty()) {
            (Some(view), true) if config::valid_box(view) => Ok(Subscription::View {
                view,
                sent: None,
                _watching: self.live.feeds_in(view).map(|feed| feed.watch()).collect(),
            }),
            (Some(_), true) => Err(BAD_BOX),
            (None, false) => {
                let boards = self
                    .live
                    .boards
                    .get()
                    .ok_or("This server has no departure boards.")?;
                let follow = follow_board(
                    id.to_owned(),
                    stops,
                    Arc::clone(boards),
                    self.boards.clone(),
                );
                Ok(Subscription::Board {
                    _follower: Follower(tokio::spawn(follow).abort_handle()),
                })
            }
            _ => Err("Give either `view` or `stops`."),
        }
    }

    /// Sends every followed view whose vehicles changed since the last message.
    async fn send_vehicles(&mut self) -> Result<(), Gone> {
        let mut updates = Vec::new();
        for (id, subscription) in &mut self.subscriptions {
            let Subscription::View { view, sent, .. } = subscription else {
                continue;
            };
            let vehicles = self.live.vehicles_in(*view);
            if sent.as_ref() != Some(&vehicles) {
                *sent = Some(vehicles.clone());
                updates.push(LiveMessage::Vehicles {
                    id: id.clone(),
                    view: vehicles,
                });
            }
        }
        for update in &updates {
            self.send(update).await?;
        }
        Ok(())
    }
}

/// Sends a board at once and then whenever it changes. A problem is sent once, until the board
/// answers again.
async fn follow_board(
    id: String,
    stops: Vec<String>,
    boards: Arc<dyn BoardSource>,
    updates: mpsc::Sender<LiveMessage>,
) {
    let mut sent = None;
    let mut tick = tokio::time::interval(BOARD_EVERY);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        let message = match boards.board(stops.clone()).await {
            Ok(board) => LiveMessage::Departures {
                id: id.clone(),
                board: Box::new(board),
            },
            Err(ApiProblem(problem)) => LiveMessage::Error {
                id: Some(id.clone()),
                problem,
            },
        };
        if sent.as_ref() != Some(&message) {
            if updates.send(message.clone()).await.is_err() {
                return;
            }
            sent = Some(message);
        }
    }
}
