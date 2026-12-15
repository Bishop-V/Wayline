//! A small module for tests, with routes that exercise the middleware.
#![allow(
    dead_code,
    unreachable_pub,
    reason = "each test file uses a different part"
)]

use std::{sync::Arc, time::Duration};

use axum::{
    Router,
    body::{Body, Bytes, to_bytes},
    extract::Path,
    http::Request,
    response::Response,
    routing::{get, post},
};
use serde::Deserialize;
use tower::ServiceExt;
use wayline_kit::{Metrics, Module, Readiness, Settings, Shared, Validate};
use wayline_server::{App, Modules, router};

pub struct Probe {
    ready: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProbeConfig {
    #[serde(default = "ready_by_default")]
    ready: bool,
}

const fn ready_by_default() -> bool {
    true
}

impl Validate for ProbeConfig {
    fn validate(&self) -> Result<(), String> {
        Ok(())
    }
}

impl Module for Probe {
    const NAME: &'static str = "probe";
    type Config = ProbeConfig;

    async fn build(config: Self::Config, _shared: &Shared) -> anyhow::Result<Self> {
        Ok(Self {
            ready: config.ready,
        })
    }

    fn routes(self: &Arc<Self>) -> Router {
        Router::new()
            .route(
                "/probe/{id}",
                get(|Path(id): Path<String>| async move { format!("{} characters", id.len()) }),
            )
            .route(
                "/probe/echo",
                post(|body: Bytes| async move { body.len().to_string() }),
            )
            .route(
                "/probe/panic",
                get(|| async {
                    std::panic::panic_any("SECRETQUERY 987654321");
                    #[allow(unreachable_code, reason = "the handler needs a return type")]
                    "unreachable"
                }),
            )
            .route(
                "/probe/slow",
                get(|| async {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    "late"
                }),
            )
    }

    async fn ready(&self) -> Readiness {
        if self.ready {
            Readiness::Ready
        } else {
            Readiness::NotReady("still loading".to_owned())
        }
    }
}

/// A server with the probe module, from settings text.
pub async fn server(settings: &str) -> (Router, Arc<Metrics>) {
    let mut settings = Settings::from_toml(settings).expect("valid test settings");
    let mut modules = Modules::new();
    modules
        .add::<Probe>(&mut settings, &Shared::new())
        .await
        .expect("the probe builds");
    settings
        .refuse_unknown_modules()
        .expect("no unknown modules");
    let metrics = Arc::new(Metrics::default());
    let app = Arc::new(App::new(settings.server, modules, Arc::clone(&metrics)));
    (router(app), metrics)
}

pub async fn send(router: &Router, request: Request<Body>) -> Response {
    router
        .clone()
        .oneshot(request)
        .await
        .expect("the router always answers")
}

pub async fn get_path(router: &Router, path: &str) -> Response {
    send(
        router,
        Request::get(path)
            .body(Body::empty())
            .expect("a valid request"),
    )
    .await
}

pub async fn json(response: Response) -> serde_json::Value {
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("the body reads");
    serde_json::from_slice(&bytes).expect("the body is JSON")
}
