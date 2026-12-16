//! Finishing an OpenStreetMap sign-in that the browser started.

use std::future::Future;

/// What the server sends OpenStreetMap to trade a sign-in code for a token (OAuth 2 with PKCE).
#[derive(Debug, Clone, PartialEq, Eq)]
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

/// Who signed in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OsmUser {
    /// The OpenStreetMap user id.
    pub id: i64,
    /// The OpenStreetMap display name.
    pub name: String,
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

/// Leaves every OpenStreetMap sign-in to the browser. Used until the server has its shared
/// outbound HTTP client; the browser then signs in for editing as it does on a site with no
/// accounts.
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
