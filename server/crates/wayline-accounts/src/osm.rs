//! Finishing an OpenStreetMap sign-in that the browser started.

use std::future::Future;

use axum::http::{
    HeaderValue,
    header::{ACCEPT, AUTHORIZATION},
};
use serde::{Deserialize, Serialize};
use wayline_kit::Upstream;

/// What the server sends OpenStreetMap to trade a sign-in code for a token (OAuth 2 with PKCE).
#[derive(Clone, PartialEq, Eq)]
pub struct CodeExchange {
    /// The code OpenStreetMap gave the browser.
    pub code: String,
    /// The PKCE verifier the browser made.
    pub verifier: String,
    /// The sign-in page OpenStreetMap sent the browser back to.
    pub redirect_uri: String,
    /// This site's registered OpenStreetMap app.
    pub client_id: String,
}

impl std::fmt::Debug for CodeExchange {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CodeExchange")
            .field("client_id", &self.client_id)
            .finish_non_exhaustive()
    }
}

/// Who signed in.
#[derive(Clone, PartialEq, Eq)]
pub struct OsmUser {
    /// The OpenStreetMap user id.
    pub id: i64,
    /// The OpenStreetMap display name.
    pub name: String,
}

impl std::fmt::Debug for OsmUser {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OsmUser").finish_non_exhaustive()
    }
}

/// Why OpenStreetMap couldn't finish a sign-in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OsmFailure {
    /// OpenStreetMap refused the code.
    Refused,
    /// OpenStreetMap answered without a token.
    NoToken,
    /// The account details were missing or unreadable.
    NoDetails,
    /// OpenStreetMap couldn't be reached in time.
    Unreachable,
}

/// The OpenStreetMap server accounts sign in with.
pub trait OsmServer: Send + Sync + 'static {
    /// Whether this server can finish sign-ins at all. When it can't, the browser finishes
    /// them itself, without a Wayline account.
    fn available(&self) -> bool;

    /// Trades a sign-in code for an access token.
    fn exchange(
        &self,
        exchange: &CodeExchange,
    ) -> impl Future<Output = Result<String, OsmFailure>> + Send;

    /// Reads who an access token belongs to.
    fn user(&self, token: &str) -> impl Future<Output = Result<OsmUser, OsmFailure>> + Send;
}

/// Finishes OpenStreetMap sign-ins through the shared outbound HTTP client.
#[derive(Clone)]
pub(crate) struct HttpOsmServer {
    upstream: Upstream,
    website: String,
    api: String,
}

impl std::fmt::Debug for HttpOsmServer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HttpOsmServer").finish_non_exhaustive()
    }
}

impl HttpOsmServer {
    pub(crate) fn new(upstream: Upstream, website: String, api: String) -> Self {
        Self {
            upstream,
            website: website.trim_end_matches('/').to_owned(),
            api: api.trim_end_matches('/').to_owned(),
        }
    }
}

#[derive(Serialize)]
struct TokenRequest<'a> {
    grant_type: &'static str,
    client_id: &'a str,
    code: &'a str,
    redirect_uri: &'a str,
    code_verifier: &'a str,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: Option<String>,
}

#[derive(Deserialize)]
struct UserDetailsResponse {
    user: UserDetails,
}

#[derive(Deserialize)]
struct UserDetails {
    id: i64,
    display_name: String,
}

impl OsmServer for HttpOsmServer {
    fn available(&self) -> bool {
        true
    }

    async fn exchange(&self, exchange: &CodeExchange) -> Result<String, OsmFailure> {
        let response = self
            .upstream
            .post(&format!("{}/oauth2/token", self.website))
            .form(&TokenRequest {
                grant_type: "authorization_code",
                client_id: &exchange.client_id,
                code: &exchange.code,
                redirect_uri: &exchange.redirect_uri,
                code_verifier: &exchange.verifier,
            })
            .header(ACCEPT, HeaderValue::from_static("application/json"))
            .send()
            .await
            .map_err(|_| OsmFailure::Unreachable)?;
        if response.status().is_client_error() {
            return Err(OsmFailure::Refused);
        }
        if !response.status().is_success() {
            return Err(OsmFailure::Unreachable);
        }
        response
            .json::<TokenResponse>()
            .map_err(|_| OsmFailure::NoToken)?
            .access_token
            .filter(|token| !token.is_empty())
            .ok_or(OsmFailure::NoToken)
    }

    async fn user(&self, token: &str) -> Result<OsmUser, OsmFailure> {
        let authorization = HeaderValue::from_str(&["Bearer ", token].concat())
            .map_err(|_| OsmFailure::NoDetails)?;
        let response = self
            .upstream
            .get(&format!("{}/api/0.6/user/details.json", self.api))
            .header(ACCEPT, HeaderValue::from_static("application/json"))
            .header(AUTHORIZATION, authorization)
            .send()
            .await
            .map_err(|_| OsmFailure::Unreachable)?;
        if response.status().is_client_error() {
            return Err(OsmFailure::NoDetails);
        }
        if !response.status().is_success() {
            return Err(OsmFailure::Unreachable);
        }
        let details = response
            .json::<UserDetailsResponse>()
            .map_err(|_| OsmFailure::NoDetails)?
            .user;
        if details.id <= 0 || details.display_name.trim().is_empty() {
            return Err(OsmFailure::NoDetails);
        }
        Ok(OsmUser {
            id: details.id,
            name: details.display_name,
        })
    }
}

/// Leaves OpenStreetMap sign-ins to the browser, which can still sign in for editing without a
/// Wayline account.
#[derive(Debug, Clone, Copy, Default)]
pub struct BrowserOnly;

impl OsmServer for BrowserOnly {
    fn available(&self) -> bool {
        false
    }

    async fn exchange(&self, _exchange: &CodeExchange) -> Result<String, OsmFailure> {
        Err(OsmFailure::Unreachable)
    }

    async fn user(&self, _token: &str) -> Result<OsmUser, OsmFailure> {
        Err(OsmFailure::Unreachable)
    }
}

#[cfg(test)]
mod tests {
    use std::{sync::Arc, time::Duration};

    use axum::{
        Router,
        body::Bytes,
        extract::State,
        http::{HeaderMap, StatusCode},
        response::IntoResponse,
        routing::{get, post},
    };
    use tokio::{net::TcpListener, sync::Mutex};
    use wayline_kit::{Shared, UpstreamSettings};

    use super::{CodeExchange, HttpOsmServer, OsmFailure, OsmServer};

    #[derive(Clone, Default)]
    struct Fake {
        token_status: Arc<Mutex<Option<StatusCode>>>,
        user_status: Arc<Mutex<Option<StatusCode>>>,
        user_delay: Arc<Mutex<Option<Duration>>>,
        token_body: Arc<Mutex<Bytes>>,
        user_body: Arc<Mutex<Bytes>>,
        token_request: Arc<Mutex<Option<(HeaderMap, Bytes)>>>,
        user_request: Arc<Mutex<Option<HeaderMap>>>,
    }

    async fn token(State(fake): State<Fake>, headers: HeaderMap, body: Bytes) -> impl IntoResponse {
        *fake.token_request.lock().await = Some((headers, body));
        (
            fake.token_status.lock().await.unwrap_or(StatusCode::OK),
            fake.token_body.lock().await.clone(),
        )
    }

    async fn user(State(fake): State<Fake>, headers: HeaderMap) -> impl IntoResponse {
        *fake.user_request.lock().await = Some(headers);
        let delay = *fake.user_delay.lock().await;
        if let Some(delay) = delay {
            tokio::time::sleep(delay).await;
        }
        (
            fake.user_status.lock().await.unwrap_or(StatusCode::OK),
            fake.user_body.lock().await.clone(),
        )
    }

    async fn server(fake: Fake) -> (HttpOsmServer, tokio::task::JoinHandle<()>) {
        server_with_settings(
            fake,
            UpstreamSettings {
                timeout_ms: 500,
                ..UpstreamSettings::default()
            },
        )
        .await
    }

    async fn server_with_settings(
        fake: Fake,
        settings: UpstreamSettings,
    ) -> (HttpOsmServer, tokio::task::JoinHandle<()>) {
        *fake.token_body.lock().await = Bytes::from_static(br#"{"access_token":"test-token"}"#);
        *fake.user_body.lock().await =
            Bytes::from_static(br#"{"user":{"id":42,"display_name":"Example mapper"}}"#);
        let app = Router::new()
            .route("/oauth2/token", post(token))
            .route("/api/0.6/user/details.json", get(user))
            .with_state(fake);
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("listener");
        let address = listener.local_addr().expect("address");
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.expect("server");
        });
        let upstream = Shared::new()
            .upstream("osm-test", &settings)
            .expect("upstream");
        let base = format!("http://{address}");
        (HttpOsmServer::new(upstream, base.clone(), base), task)
    }

    fn exchange() -> CodeExchange {
        CodeExchange {
            code: "private-code".to_owned(),
            verifier: "private-verifier".to_owned(),
            redirect_uri: "https://wayline.example/osm-login.html".to_owned(),
            client_id: "wayline-client".to_owned(),
        }
    }

    #[tokio::test]
    async fn exchanges_pkce_code_and_looks_up_user_with_bearer_token() {
        let fake = Fake::default();
        let (osm, task) = server(fake.clone()).await;
        let token = osm.exchange(&exchange()).await.expect("token");
        assert_eq!(token, "test-token");
        let (headers, body) = fake
            .token_request
            .lock()
            .await
            .clone()
            .expect("token request");
        assert_eq!(
            headers
                .get("content-type")
                .and_then(|value| value.to_str().ok()),
            Some("application/x-www-form-urlencoded")
        );
        assert_eq!(
            body.as_ref(),
            "grant_type=authorization_code&client_id=wayline-client&code=private-code&redirect_uri=https%3A%2F%2Fwayline.example%2Fosm-login.html&code_verifier=private-verifier"
                .as_bytes()
        );

        let person = osm.user(&token).await.expect("user");
        assert_eq!(person.id, 42);
        assert_eq!(person.name, "Example mapper");
        let headers = fake
            .user_request
            .lock()
            .await
            .clone()
            .expect("user request");
        assert_eq!(
            headers
                .get("authorization")
                .and_then(|value| value.to_str().ok()),
            Some(concat!("Bearer ", "test-token"))
        );
        task.abort();
    }

    #[tokio::test]
    async fn maps_refused_and_malformed_upstream_answers() {
        let fake = Fake::default();
        *fake.token_status.lock().await = Some(StatusCode::BAD_REQUEST);
        let (osm, task) = server(fake.clone()).await;
        assert_eq!(osm.exchange(&exchange()).await, Err(OsmFailure::Refused));
        *fake.token_status.lock().await = None;
        *fake.token_body.lock().await = Bytes::from_static(br#"{"error":"invalid_grant"}"#);
        assert_eq!(osm.exchange(&exchange()).await, Err(OsmFailure::NoToken));
        *fake.user_body.lock().await =
            Bytes::from_static(br#"{"user":{"id":-1,"display_name":""}}"#);
        assert_eq!(osm.user("token").await, Err(OsmFailure::NoDetails));
        *fake.token_status.lock().await = Some(StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            osm.exchange(&exchange()).await,
            Err(OsmFailure::Unreachable)
        );
        task.abort();
    }

    #[tokio::test]
    async fn maps_upstream_errors_and_timeouts() {
        let fake = Fake::default();
        *fake.user_status.lock().await = Some(StatusCode::UNAUTHORIZED);
        let (osm, task) = server(fake).await;
        assert_eq!(osm.user("token").await, Err(OsmFailure::NoDetails));
        task.abort();

        let fake = Fake::default();
        *fake.user_delay.lock().await = Some(Duration::from_millis(200));
        let (osm, task) = server_with_settings(
            fake,
            UpstreamSettings {
                timeout_ms: 100,
                ..UpstreamSettings::default()
            },
        )
        .await;
        assert_eq!(osm.user("token").await, Err(OsmFailure::Unreachable));
        task.abort();

        let settings = UpstreamSettings::default();
        let upstream = Shared::new()
            .upstream("osm-test", &settings)
            .expect("upstream");
        let osm = HttpOsmServer::new(
            upstream,
            "http://127.0.0.1:1".to_owned(),
            "http://127.0.0.1:1".to_owned(),
        );
        assert_eq!(
            osm.exchange(&exchange()).await,
            Err(OsmFailure::Unreachable)
        );
    }

    #[test]
    fn debug_output_hides_codes_verifiers_redirects_and_user_identity() {
        let exchange = exchange();
        let debug = format!("{exchange:?}");
        assert!(!debug.contains("private-code"));
        assert!(!debug.contains("private-verifier"));
        assert!(!debug.contains("wayline.example"));

        let user = super::OsmUser {
            id: 42,
            name: "Example mapper".to_owned(),
        };
        let debug = format!("{user:?}");
        assert!(!debug.contains("42"));
        assert!(!debug.contains("Example mapper"));
    }
}
