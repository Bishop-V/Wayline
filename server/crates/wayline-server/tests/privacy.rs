//! Logs and metrics must hold nothing a visitor sent: no query text, coordinates, ids from the
//! path, bodies, addresses or user agents. See docs/backend/operations.md, "Privacy rules".

mod common;

use std::{
    io::Write,
    sync::{Arc, Mutex, PoisonError},
};

use axum::{
    body::Body,
    http::{Request, header},
};
use common::{send, server};
use tracing_subscriber::fmt::MakeWriter;
use wayline_kit::{Metrics, Settings, Shared};
use wayline_server::{App, build_modules, logging, router};

const SECRETS: [&str; 6] = [
    "SECRETQUERY",
    "12.3456",
    "65.4321",
    "987654321",
    "203.0.113.77",
    "SECRETAGENT",
];

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Captured {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock().unwrap_or_else(PoisonError::into_inner)).into_owned()
    }
}

impl Write for Captured {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'writer> MakeWriter<'writer> for Captured {
    type Writer = Self;

    fn make_writer(&'writer self) -> Self::Writer {
        self.clone()
    }
}

#[tokio::test]
async fn logs_and_metrics_hold_nothing_a_visitor_sent() {
    let captured = Captured::default();
    let _logging = tracing::subscriber::set_default(logging::subscriber(captured.clone()));
    let (router, metrics) = server("[modules.probe]\n").await;

    let paths = [
        "/api/wayline/v1/probe/987654321?q=SECRETQUERY&at=12.3456,65.4321",
        "/api/wayline/v1/unknown/987654321?q=SECRETQUERY",
        "/healthz?q=SECRETQUERY",
        "/api/wayline/v1/probe/panic?q=SECRETQUERY",
    ];
    for path in paths {
        send(
            &router,
            Request::get(path)
                .header("x-forwarded-for", "203.0.113.77")
                .header(header::USER_AGENT, "SECRETAGENT")
                .body(Body::empty())
                .expect("a valid request"),
        )
        .await;
    }
    send(
        &router,
        Request::post("/api/wayline/v1/probe/echo?near=12.3456,65.4321")
            .header(header::USER_AGENT, "SECRETAGENT")
            .body(Body::from("SECRETQUERY 987654321"))
            .expect("a valid request"),
    )
    .await;

    let logs = captured.text();
    let metrics = metrics.render();
    assert!(
        logs.contains("/api/wayline/v1/probe/{id}"),
        "requests were logged by template: {logs}"
    );
    for secret in SECRETS {
        assert!(!logs.contains(secret), "{secret} reached the logs: {logs}");
        assert!(!metrics.contains(secret), "{secret} reached the metrics");
    }
}

#[tokio::test]
async fn searches_leave_no_words_or_positions_in_the_logs() {
    let captured = Captured::default();
    let _logging = tracing::subscriber::set_default(logging::subscriber(captured.clone()));
    let mut settings =
        Settings::from_toml("[modules.search]\nphoton_url = \"\"\n").expect("valid settings");
    let modules = build_modules(&mut settings, &Shared::new(), false)
        .await
        .expect("search builds");
    let metrics = Arc::new(Metrics::default());
    let router = router(Arc::new(App::new(
        settings.server,
        modules,
        Arc::clone(&metrics),
    )));
    for path in [
        "/api/wayline/v1/search?q=SECRETQUERY&lat=12.3456&lon=65.4321",
        "/api/wayline/v1/search/suggest?q=SECRETQUERY&lat=12.3456&lon=65.4321",
        "/api/wayline/v1/reverse?lat=12.3456&lon=65.4321",
        "/api/wayline/v1/search?q=SECRETQUERY&lat=12.3456",
    ] {
        send(
            &router,
            Request::get(path)
                .header(header::USER_AGENT, "SECRETAGENT")
                .body(Body::empty())
                .expect("a valid request"),
        )
        .await;
    }
    let logs = captured.text();
    let metrics = metrics.render();
    assert!(
        logs.contains("/api/wayline/v1/search"),
        "searches were logged by path: {logs}"
    );
    for secret in SECRETS {
        assert!(!logs.contains(secret), "{secret} reached the logs: {logs}");
        assert!(!metrics.contains(secret), "{secret} reached the metrics");
    }
}

#[tokio::test]
async fn accounts_leave_no_usernames_or_passwords_in_the_logs() {
    let captured = Captured::default();
    let _logging = tracing::subscriber::set_default(logging::subscriber(captured.clone()));
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    let dir = std::env::temp_dir().join(format!(
        "wayline-privacy-acct-{}-{nanos}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("temp dir");
    let db = dir.join("accounts.db");
    let config = format!(
        "[modules.accounts]\ndatabase = {:?}\nsecure_cookies = false\n",
        db.to_string_lossy()
    );
    let mut settings = Settings::from_toml(&config).expect("valid settings");
    let modules = build_modules(&mut settings, &Shared::new(), false)
        .await
        .expect("accounts builds");
    let metrics = Arc::new(Metrics::default());
    let router = router(Arc::new(App::new(
        settings.server,
        modules,
        Arc::clone(&metrics),
    )));

    let secret_user = "SECRETACCOUNTUSER";
    let secret_pass = "SECRETPASSWORD12345";
    for path in [
        "/api/wayline/v1/account",
        "/api/wayline/v1/account/sessions",
    ] {
        send(
            &router,
            Request::post(path)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-forwarded-for", "203.0.113.77")
                .header(header::USER_AGENT, "SECRETAGENT")
                .body(Body::from(format!(
                    r#"{{"username":"{secret_user}","password":"{secret_pass}"}}"#
                )))
                .expect("a valid request"),
        )
        .await;
    }

    let logs = captured.text();
    let metrics = metrics.render();
    assert!(
        logs.contains("/api/wayline/v1/account"),
        "account requests were logged by route: {logs}"
    );
    for secret in [secret_user, secret_pass, "203.0.113.77", "SECRETAGENT"] {
        assert!(!logs.contains(secret), "{secret} reached the logs: {logs}");
        assert!(!metrics.contains(secret), "{secret} reached the metrics");
    }
    let _ = std::fs::remove_dir_all(dir);
}
