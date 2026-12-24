//! What each account request does, apart from HTTP: the same rules and words as the Node
//! accounts service, so the web app can't tell the two apart.

use std::{
    borrow::Cow,
    net::IpAddr,
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering},
    },
    time::Duration,
};
use tokio::sync::Semaphore;

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Serialize;
use serde_json::{Map, Value, json};
use sha2::{Digest as _, Sha256};

use crate::{
    Config,
    attempts::Attempts,
    mangrove::MangroveIdentities,
    osm::{CodeExchange, OsmFailure, OsmServer, OsmUser},
    password::{self, MAXIMUM_PASSWORD, MINIMUM_PASSWORD, browser_length},
    picture::{self, PictureError},
    review_key::{self, KeyError},
    store::{
        AccountId, AccountStore, LinkOutcome, OsmLink, Picture, StoreError, StoredAccount,
        StoredDevice, StoredReviewKey, StoredSession,
    },
    time::{iso, now_ms},
};

const DAY_MS: i64 = 86_400_000;

/// The most reviewers one request can ask about: more than a place page shows at once.
const MAX_REVIEWERS: usize = 50;

/// The key in a request body, checked.
fn checked_review_key(body: &Map<String, Value>) -> Result<review_key::ReviewKey, Refusal> {
    review_key::check(body.get("key").unwrap_or(&Value::Null)).map_err(|error| {
        Refusal::new(
            400,
            match error {
                KeyError::NotAKey => "That isn’t a Mangrove review key.",
                KeyError::Mismatched => "That Mangrove review key is damaged.",
            },
        )
    })
}

/// The account's review keys as the web app reads them.
fn review_keys_body(keys: &[StoredReviewKey]) -> Value {
    let describe = |key: &StoredReviewKey| {
        json!({
            "key": serde_json::from_str::<Value>(&key.private_jwk).unwrap_or(Value::Null),
            "publicKey": key.public_key,
            "addedAt": iso(key.added_at),
        })
    };
    json!({
        "current": keys.iter().find(|key| key.current).map(describe),
        "old": keys.iter().filter(|key| !key.current).map(describe).collect::<Vec<_>>(),
    })
}
/// How long a session lasts without use.
pub(crate) const SESSION_DAYS: i64 = 60;
/// How long a device's token lasts without being used. Each use moves it on, a day at a time.
pub(crate) const DEVICE_DAYS: i64 = 365;
/// How many characters of a device token's hash name the device in the account's list.
pub(crate) const DEVICE_ID_LENGTH: usize = 16;
const SWEEP_MS: i64 = 60 * 60_000;

/// An account as the web app sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    /// The account's id.
    pub id: AccountId,
    /// Null for an account that only signs in with OpenStreetMap.
    pub username: Option<String>,
    /// Whether the account has a password.
    pub has_password: bool,
    /// The linked OpenStreetMap account.
    pub osm: Option<OsmView>,
    /// When the account was made, in UTC ISO 8601.
    pub created_at: String,
    /// Which picture the account shows: `letter`, `osm` or `upload`. Only its owner sees it.
    pub picture: &'static str,
    /// When the stored picture last changed, in milliseconds since 1970, to tell a new picture
    /// from a cached one. Absent for the letter.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub picture_version: Option<i64>,
}

/// A linked OpenStreetMap account as the web app sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OsmView {
    /// The OpenStreetMap user id.
    pub id: i64,
    /// The OpenStreetMap display name.
    pub name: String,
}

impl From<StoredAccount> for AccountView {
    fn from(account: StoredAccount) -> Self {
        Self {
            id: account.id,
            username: account.username,
            has_password: account.password.is_some(),
            // The OpenStreetMap picture needs a link; unlinking clears the choice anyway. A
            // choice with no stored image shows the letter.
            picture: match (account.picture, account.picture_at) {
                (Picture::Osm, Some(_)) if account.osm.is_some() => "osm",
                (Picture::Upload, Some(_)) => "upload",
                _ => "letter",
            },
            picture_version: match account.picture {
                Picture::Letter => None,
                Picture::Osm | Picture::Upload => account.picture_at,
            },
            osm: account.osm.map(|link| OsmView {
                id: link.id,
                name: link.name,
            }),
            created_at: iso(account.created_at),
        }
    }
}

/// A request the accounts service turned down, with the words the web app shows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    /// The HTTP status.
    pub status: u16,
    /// What to tell the person.
    pub message: Cow<'static, str>,
    /// The browser should finish an OpenStreetMap sign-in itself.
    pub fallback: bool,
}

impl Refusal {
    pub(crate) fn new(status: u16, message: impl Into<Cow<'static, str>>) -> Self {
        Self {
            status,
            message: message.into(),
            fallback: false,
        }
    }

    fn sign_in_first() -> Self {
        Self::new(401, "Sign in first.")
    }

    fn wrong_password() -> Self {
        Self::new(403, "That password is not right.")
    }

    fn too_many_attempts() -> Self {
        Self::new(429, "Too many attempts. Wait a few minutes and try again.")
    }

    fn username_taken() -> Self {
        Self::new(409, "That username is taken.")
    }

    pub(crate) fn went_wrong(status: u16) -> Self {
        Self::new(status, "Something went wrong. Try again.")
    }
}

impl From<StoreError> for Refusal {
    fn from(error: StoreError) -> Self {
        match error {
            StoreError::UsernameTaken => Self::username_taken(),
            StoreError::Failed(error) => {
                // The error comes from the database driver and holds no request values, but
                // only its kind is logged all the same.
                tracing::error!(
                    target: "wayline::accounts",
                    kind = %error_kind(&error),
                    "the account store failed"
                );
                Self::went_wrong(500)
            }
        }
    }
}

fn error_kind(error: &anyhow::Error) -> &'static str {
    match error.downcast_ref::<sqlx::Error>() {
        Some(sqlx::Error::Database(_)) => "database",
        Some(sqlx::Error::Io(_)) => "io",
        Some(sqlx::Error::PoolTimedOut) => "pool timed out",
        Some(_) => "driver",
        None => "other",
    }
}

/// A signed-in browser, or a device signed in with its own token.
#[derive(Debug, Clone)]
pub(crate) struct Session {
    /// The SHA-256 of the cookie or token, as stored.
    pub(crate) hash: String,
    /// The cookie itself, to send again when the session is extended.
    pub(crate) token: String,
    pub(crate) account_id: AccountId,
    pub(crate) expires_at: i64,
    /// A device's token, sent as `Authorization: Bearer`, rather than a browser's cookie.
    pub(crate) device: bool,
}

/// What a request does to the browser's session cookie.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CookieChange {
    /// Leave it.
    Keep,
    /// Set it to this token for the full session length.
    Set(String),
    /// Remove it.
    Clear,
}

/// A request's answer: the JSON body and what happens to the cookie.
#[derive(Debug)]
pub(crate) struct Answer {
    pub(crate) body: Value,
    pub(crate) cookie: CookieChange,
}

impl Answer {
    fn of(body: Value) -> Self {
        Self {
            body,
            cookie: CookieChange::Keep,
        }
    }

    fn with_cookie(mut self, cookie: CookieChange) -> Self {
        self.cookie = cookie;
        self
    }
}

/// A string field of a JSON body the way the Node service read it (`String(body.x ?? '')`):
/// missing and null read as empty, numbers and true or false as their text.
fn text(body: &Map<String, Value>, key: &str) -> String {
    match body.get(key) {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(flag)) => flag.to_string(),
        _ => String::new(),
    }
}

fn link_first() -> Refusal {
    Refusal::new(
        400,
        "Link your OpenStreetMap account first to use its picture.",
    )
}

/// Prepares a picture off the async threads. `None` when the work itself failed.
async fn prepare_picture(original: Vec<u8>) -> Result<Vec<u8>, Option<PictureError>> {
    tokio::task::spawn_blocking(move || picture::prepare(&original))
        .await
        .map_err(|_| None)?
        .map_err(Some)
}

fn check_username(value: &str) -> Result<String, Refusal> {
    let username = value.trim();
    let bytes = username.as_bytes();
    let fits = (3..=32).contains(&bytes.len())
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'));
    if fits {
        Ok(username.to_owned())
    } else {
        Err(Refusal::new(
            400,
            "Usernames are 3 to 32 letters, numbers, dots, dashes or underscores, starting with a letter or number.",
        ))
    }
}

fn check_password(value: String) -> Result<String, Refusal> {
    let length = browser_length(&value);
    if length < MINIMUM_PASSWORD {
        return Err(Refusal::new(
            400,
            format!("Passwords need at least {MINIMUM_PASSWORD} characters."),
        ));
    }
    if length > MAXIMUM_PASSWORD {
        return Err(Refusal::new(
            400,
            format!("Passwords can be at most {MAXIMUM_PASSWORD} characters."),
        ));
    }
    Ok(value)
}

/// The SHA-256 of a session cookie in hex, the only form a session is stored in.
pub(crate) fn session_hash(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn new_token() -> Result<String, Refusal> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| Refusal::went_wrong(500))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// Password hashing is slow and takes tens of megabytes at a time, so only this many run at
/// once. Others wait their turn.
const PASSWORD_WORKERS: usize = 4;
static PASSWORD_WORK: Semaphore = Semaphore::const_new(PASSWORD_WORKERS);

/// Runs password work off the async threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, Refusal> {
    let turn = PASSWORD_WORK
        .acquire()
        .await
        .map_err(|_| Refusal::went_wrong(500))?;
    // The turn goes with the work, which runs on even if the request is given up.
    tokio::task::spawn_blocking(move || {
        let _turn = turn;
        work()
    })
    .await
    .map_err(|_| Refusal::went_wrong(500))
}

/// The redirect address of an OpenStreetMap sign-in, if it is this site's sign-in page.
fn sign_in_page(value: &str) -> Option<String> {
    let uri: axum::http::Uri = value.parse().ok()?;
    let scheme = uri.scheme_str()?;
    let fits = matches!(scheme, "http" | "https")
        && uri.authority().is_some()
        && uri.path().ends_with("/osm-login.html");
    fits.then(|| value.to_owned())
}

/// The accounts service: the store, the OpenStreetMap server and the attempt limits.
#[derive(Debug)]
pub struct Service<S, O> {
    store: S,
    osm: O,
    config: Config,
    /// Asked which reviewers are linked to an account's review key, unless switched off.
    identities: Option<MangroveIdentities>,
    /// Failed sign-ins per visitor address.
    sign_ins: Attempts,
    /// Failed sign-ins per username, so one account can't be guessed at from many addresses.
    usernames: Attempts,
    /// New accounts per visitor address.
    creations: Attempts,
    /// Unknown usernames are checked against this, so they take as long as a wrong password.
    decoy: Arc<str>,
    last_sweep: AtomicI64,
}

impl<S: AccountStore, O: OsmServer> Service<S, O> {
    /// A service over `store`, finishing OpenStreetMap sign-ins with `osm`.
    pub async fn new(store: S, osm: O, config: Config) -> anyhow::Result<Self> {
        let decoy =
            tokio::task::spawn_blocking(|| password::hash("wayline-decoy-password")).await??;
        let now = now_ms();
        store
            .expire_sessions(now)
            .await
            .map_err(|error| match error {
                StoreError::Failed(error) => error,
                StoreError::UsernameTaken => anyhow::anyhow!("unexpected unique violation"),
            })?;
        Ok(Self {
            store,
            osm,
            config,
            identities: None,
            sign_ins: Attempts::new(30, Duration::from_secs(15 * 60)),
            usernames: Attempts::new(10, Duration::from_secs(15 * 60)),
            creations: Attempts::new(20, Duration::from_secs(60 * 60)),
            decoy: decoy.into(),
            last_sweep: AtomicI64::new(now),
        })
    }

    /// Also counts reviews by keys that share a Mangrove identity with an account's current
    /// review key.
    #[must_use]
    pub fn with_identities(mut self, identities: MangroveIdentities) -> Self {
        self.identities = Some(identities);
        self
    }

    /// The store, for readiness checks.
    pub(crate) fn store(&self) -> &S {
        &self.store
    }

    /// Whether cookies are sent only over HTTPS.
    pub(crate) fn secure_cookies(&self) -> bool {
        self.config.secure_cookies
    }

    /// The public path the session cookie is limited to.
    pub(crate) fn cookie_path(&self) -> &str {
        &self.config.cookie_path
    }

    /// Removes ended sessions about once an hour.
    pub(crate) async fn sweep(&self) -> Result<(), Refusal> {
        let now = now_ms();
        let last = self.last_sweep.load(Ordering::Relaxed);
        if now - last > SWEEP_MS
            && self
                .last_sweep
                .compare_exchange(last, now, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok()
        {
            self.store.expire_sessions(now).await?;
        }
        Ok(())
    }

    /// The first live session among the cookie values a browser sent, if any.
    pub(crate) async fn session_from(&self, tokens: &[String]) -> Result<Option<Session>, Refusal> {
        for token in tokens {
            if let Some(session) = self.session(Some(token)).await? {
                return Ok(Some(session));
            }
        }
        Ok(None)
    }

    /// The live session for a cookie value, if any.
    pub(crate) async fn session(&self, token: Option<&str>) -> Result<Option<Session>, Refusal> {
        let Some(token) = token else {
            return Ok(None);
        };
        let well_formed = token.len() == 43
            && token
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'));
        if !well_formed {
            return Ok(None);
        }
        let hash = session_hash(token);
        let Some(stored) = self.store.session(&hash).await? else {
            return Ok(None);
        };
        if stored.expires_at < now_ms() {
            return Ok(None);
        }
        Ok(Some(Session {
            hash,
            token: token.to_owned(),
            account_id: stored.account_id,
            expires_at: stored.expires_at,
            device: stored.device,
        }))
    }

    /// The live device session for an `Authorization: Bearer` token, if any. A browser's cookie
    /// value doesn't count, so a cookie can't be replayed as a token.
    pub(crate) async fn device_session(&self, token: &str) -> Result<Option<Session>, Refusal> {
        Ok(self
            .session(Some(token))
            .await?
            .filter(|session| session.device))
    }

    /// Turns the session a sign-in just started into a token for a named device, which is sent
    /// back in the answer instead of a cookie. The name is trimmed and must be 1 to 64 printable
    /// characters. Returns the token.
    pub(crate) async fn make_device(
        &self,
        started: &CookieChange,
        name: &str,
    ) -> Result<String, Refusal> {
        let CookieChange::Set(token) = started else {
            return Err(Refusal::new(500, "Something went wrong. Try again."));
        };
        let name = name.trim();
        self.store
            .make_device(&session_hash(token), name, now_ms() + DEVICE_DAYS * DAY_MS)
            .await?;
        Ok(token.clone())
    }

    /// The signed-in account's devices.
    pub(crate) async fn devices(&self, session: &Session) -> Result<Vec<StoredDevice>, Refusal> {
        Ok(self.store.devices(session.account_id).await?)
    }

    /// Ends one of the signed-in account's devices by its id. False when it has no such device.
    pub(crate) async fn end_device(&self, session: &Session, id: &str) -> Result<bool, Refusal> {
        let well_formed = id.len() == DEVICE_ID_LENGTH
            && id
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
        if !well_formed {
            return Ok(false);
        }
        Ok(self.store.end_device(session.account_id, id).await?)
    }

    /// Slides a session in use forward, a day at a time. A device's token moves on without a cookie.
    pub(crate) async fn extend(&self, session: &Session) -> Result<CookieChange, Refusal> {
        let now = now_ms();
        if session.device {
            if session.expires_at - now < (DEVICE_DAYS - 1) * DAY_MS {
                self.store
                    .extend_session(&session.hash, now + DEVICE_DAYS * DAY_MS)
                    .await?;
            }
            return Ok(CookieChange::Keep);
        }
        if session.expires_at - now < (SESSION_DAYS - 1) * DAY_MS {
            self.store
                .extend_session(&session.hash, now + SESSION_DAYS * DAY_MS)
                .await?;
            return Ok(CookieChange::Set(session.token.clone()));
        }
        Ok(CookieChange::Keep)
    }

    async fn describe(&self, id: AccountId) -> Result<Option<AccountView>, Refusal> {
        Ok(self.store.account(id).await?.map(AccountView::from))
    }

    async fn start_session(&self, account_id: AccountId) -> Result<CookieChange, Refusal> {
        let token = new_token()?;
        let now = now_ms();
        self.store
            .start_session(
                &session_hash(&token),
                StoredSession {
                    account_id,
                    expires_at: now + SESSION_DAYS * DAY_MS,
                    device: false,
                },
                now,
            )
            .await?;
        Ok(CookieChange::Set(token))
    }

    async fn end_session(&self, session: Option<&Session>) -> Result<(), Refusal> {
        if let Some(session) = session {
            self.store.end_session(&session.hash).await?;
        }
        Ok(())
    }

    async fn check_account_password(&self, id: AccountId, password: String) -> Result<(), Refusal> {
        let Some(stored) = self
            .store
            .account(id)
            .await?
            .and_then(|account| account.password)
        else {
            return Ok(());
        };
        if blocking(move || password::verify(&password, &stored)).await? {
            Ok(())
        } else {
            Err(Refusal::wrong_password())
        }
    }

    fn require(session: Option<&Session>) -> Result<&Session, Refusal> {
        session.ok_or_else(Refusal::sign_in_first)
    }

    /// `GET me`: who is signed in.
    pub(crate) async fn me(&self, session: Option<&Session>) -> Result<Answer, Refusal> {
        let account = match session {
            Some(session) => self.describe(session.account_id).await?,
            None => None,
        };
        Ok(Answer::of(json!({ "account": account })))
    }

    /// `POST register`: a new account with a username and password.
    pub(crate) async fn register(
        &self,
        session: Option<&Session>,
        visitor: IpAddr,
        body: &Map<String, Value>,
    ) -> Result<Answer, Refusal> {
        if session.is_some() {
            return Err(Refusal::new(409, "You are already signed in."));
        }
        // Counted before the slow hash, so requests sent together can't all slip under the
        // limit, and given back if no account is made.
        if !self.creations.reserve(&visitor) {
            return Err(Refusal::new(
                429,
                "Too many new accounts from here. Try again later.",
            ));
        }
        let created = async {
            let username = check_username(&text(body, "username"))?;
            let password = check_password(text(body, "password"))?;
            let hash = blocking(move || password::hash(&password))
                .await?
                .map_err(|_| Refusal::went_wrong(500))?;
            Ok::<_, Refusal>(self.store.create(&username, &hash, now_ms()).await?)
        }
        .await;
        let id = created.inspect_err(|_| self.creations.release(&visitor))?;
        let cookie = self.start_session(id).await?;
        let account = self.describe(id).await?;
        Ok(Answer::of(json!({ "account": account })).with_cookie(cookie))
    }

    /// `POST sign-in`: a username and password.
    pub(crate) async fn sign_in(
        &self,
        session: Option<&Session>,
        visitor: IpAddr,
        body: &Map<String, Value>,
    ) -> Result<Answer, Refusal> {
        let username = text(body, "username").trim().to_lowercase();
        // Each try is counted as a failure before the slow check, so a burst of requests can't
        // try more passwords than the limits allow. A sign-in that succeeds gives its count back.
        let visitor_left = self.sign_ins.reserve(&visitor);
        if !visitor_left || !self.usernames.reserve(username.as_str()) {
            if visitor_left {
                self.sign_ins.release(&visitor);
            }
            return Err(Refusal::new(
                429,
                "Too many sign-in attempts. Wait a few minutes and try again.",
            ));
        }
        let checked = async {
            let account = if username.is_empty() {
                None
            } else {
                self.store.by_username(&username).await?
            };
            let stored = account
                .as_ref()
                .and_then(|account| account.password.clone())
                .unwrap_or_else(|| self.decoy.to_string());
            let password = text(body, "password");
            let matches = blocking(move || password::verify(&password, &stored)).await?;
            Ok::<_, Refusal>(account.filter(|account| matches && account.password.is_some()))
        }
        .await;
        let account = match checked {
            Ok(Some(account)) => account,
            Ok(None) => {
                return Err(Refusal::new(
                    401,
                    "That username and password don\u{2019}t match.",
                ));
            }
            // Nothing was checked, so nothing counts.
            Err(refusal) => {
                self.sign_ins.release(&visitor);
                self.usernames.release(username.as_str());
                return Err(refusal);
            }
        };
        self.sign_ins.release(&visitor);
        self.usernames.clear(username.as_str());
        self.end_session(session).await?;
        let cookie = self.start_session(account.id).await?;
        let account = self.describe(account.id).await?;
        Ok(Answer::of(json!({ "account": account })).with_cookie(cookie))
    }

    /// `POST sign-out`.
    pub(crate) async fn sign_out(&self, session: Option<&Session>) -> Result<Answer, Refusal> {
        self.end_session(session).await?;
        Ok(Answer::of(json!({ "account": null })).with_cookie(CookieChange::Clear))
    }

    /// Finishes an OpenStreetMap sign-in that the browser started, and reads who it belongs to.
    async fn osm_identity(&self, body: &Map<String, Value>) -> Result<(String, OsmUser), Refusal> {
        let code = text(body, "code");
        let verifier = text(body, "verifier");
        let redirect = sign_in_page(&text(body, "redirectUri"));
        let Some(redirect_uri) = redirect.filter(|_| !code.is_empty() && !verifier.is_empty())
        else {
            return Err(Refusal::new(
                400,
                "This sign-in could not be completed. Start again from Wayline.",
            ));
        };
        let exchange = CodeExchange {
            code,
            verifier,
            redirect_uri,
            client_id: self.config.osm_client_id.clone(),
        };
        let token = self
            .osm
            .exchange(&exchange)
            .await
            .map_err(|failure| match failure {
                OsmFailure::Refused => Refusal::new(
                    502,
                    "OpenStreetMap could not complete the sign-in. Start again from Wayline.",
                ),
                OsmFailure::NoToken => {
                    Refusal::new(502, "OpenStreetMap could not complete the sign-in.")
                }
                OsmFailure::NoDetails => {
                    Refusal::new(502, "Your OpenStreetMap account details are unavailable.")
                }
                OsmFailure::Unreachable => Refusal::went_wrong(502),
            })?;
        let user = self
            .osm
            .user(&token)
            .await
            .map_err(|failure| match failure {
                OsmFailure::Unreachable => Refusal::went_wrong(502),
                _ => Refusal::new(502, "Your OpenStreetMap account details are unavailable."),
            })?;
        Ok((token, user))
    }

    /// Links an OpenStreetMap account to the signed-in account. A refusal here is reported in
    /// the answer as `linkError`, not as an error status.
    async fn link(&self, id: AccountId, user: &OsmUser) -> Result<Option<String>, Refusal> {
        let link = OsmLink {
            id: user.id,
            name: user.name.clone(),
        };
        Ok(match self.store.link_osm(id, &link, now_ms()).await? {
            LinkOutcome::Linked => None,
            LinkOutcome::NoAccount => Some(String::from("Sign in first.")),
            LinkOutcome::LinkedElsewhere(name) => Some(format!(
                "This account is already linked to {name} on OpenStreetMap. Unlink it first."
            )),
            LinkOutcome::TakenByFullAccount => Some(String::from(
                "That OpenStreetMap account is already linked to another Wayline account.",
            )),
        })
    }

    /// `POST osm`: signs in with OpenStreetMap, or links it to the signed-in account when the
    /// browser asks to.
    pub(crate) async fn osm(
        &self,
        session: Option<&Session>,
        body: &Map<String, Value>,
    ) -> Result<Answer, Refusal> {
        let server = text(body, "server");
        if server.trim_end_matches('/') != self.config.osm_api()
            || self.config.osm_client_id.is_empty()
            || !self.osm.available()
        {
            // The browser is on another OpenStreetMap server (the test server), or this server
            // can't finish sign-ins: the browser finishes the sign-in itself.
            return Err(Refusal {
                fallback: true,
                ..Refusal::new(400, "Wayline accounts use the main OpenStreetMap server.")
            });
        }
        let (token, user) = self.osm_identity(body).await?;
        let mut cookie = CookieChange::Keep;
        let mut link_error = None;
        let account_id = match session {
            Some(session) => {
                if body.get("link") == Some(&Value::Bool(true)) {
                    link_error = self.link(session.account_id, &user).await?;
                }
                Some(session.account_id)
            }
            None => {
                let id = match self.store.by_osm(user.id).await? {
                    Some(owner) => owner.id,
                    None => {
                        let link = OsmLink {
                            id: user.id,
                            name: user.name.clone(),
                        };
                        self.store.create_with_osm(&link, now_ms()).await?
                    }
                };
                cookie = self.start_session(id).await?;
                Some(id)
            }
        };
        self.store
            .rename_osm(&OsmLink {
                id: user.id,
                name: user.name.clone(),
            })
            .await?;
        let account = match account_id {
            Some(id) => self.describe(id).await?,
            None => None,
        };
        let mut answer = json!({
            "token": token,
            "user": { "id": user.id, "name": user.name },
            "account": account,
        });
        if let (Some(error), Some(object)) = (link_error, answer.as_object_mut()) {
            object.insert(String::from("linkError"), Value::String(error));
        }
        Ok(Answer::of(answer).with_cookie(cookie))
    }

    /// `POST osm/unlink`.
    pub(crate) async fn unlink(&self, session: Option<&Session>) -> Result<Answer, Refusal> {
        let session = Self::require(session)?;
        let account = self.store.account(session.account_id).await?;
        if account.and_then(|account| account.password).is_none() {
            return Err(Refusal::new(
                400,
                "Add a username and password first, so you can still sign in.",
            ));
        }
        self.store.unlink_osm(session.account_id).await?;
        let account = self.describe(session.account_id).await?;
        Ok(Answer::of(json!({ "account": account })))
    }

    /// `POST picture`: which picture the account shows, `letter` or `osm`. Choosing `osm`
    /// copies the picture from the linked OpenStreetMap profile now; choosing it again copies
    /// it again. The letter keeps no picture at all.
    pub(crate) async fn picture(
        &self,
        session: Option<&Session>,
        body: &Map<String, Value>,
    ) -> Result<Answer, Refusal> {
        let session = Self::require(session)?;
        match text(body, "picture").as_str() {
            "letter" => {
                self.store
                    .set_picture(session.account_id, Picture::Letter, &[], now_ms())
                    .await?;
            }
            "osm" => {
                let link = self
                    .store
                    .account(session.account_id)
                    .await?
                    .and_then(|account| account.osm)
                    .ok_or_else(link_first)?;
                let original = match self.osm.picture(link.id).await {
                    Ok(Some(original)) => original,
                    Ok(None) => {
                        return Err(Refusal::new(
                            400,
                            "Your OpenStreetMap profile has no picture yet. Add one there, then try again.",
                        ));
                    }
                    Err(_) => {
                        return Err(Refusal::new(
                            502,
                            "OpenStreetMap couldn’t send your picture. Try again later.",
                        ));
                    }
                };
                let image = prepare_picture(original).await.map_err(|_| {
                    Refusal::new(400, "Your OpenStreetMap picture couldn’t be read.")
                })?;
                if !self
                    .store
                    .set_picture(session.account_id, Picture::Osm, &image, now_ms())
                    .await?
                {
                    return Err(link_first());
                }
            }
            _ => {
                return Err(Refusal::new(
                    400,
                    "Choose the letter or your OpenStreetMap picture, or upload one.",
                ));
            }
        }
        let account = self.describe(session.account_id).await?;
        Ok(Answer::of(json!({ "account": account })))
    }

    /// `POST picture/upload`: a picture the person uploaded, as the request body. It is stored
    /// only as the server's own small PNG copy, with nothing of the original's metadata.
    pub(crate) async fn upload_picture(
        &self,
        session: Option<&Session>,
        original: Vec<u8>,
    ) -> Result<Answer, Refusal> {
        let session = Self::require(session)?;
        let image = prepare_picture(original)
            .await
            .map_err(|error| match error {
                Some(PictureError::TooLarge) => Refusal::new(413, "Pictures can be up to 5 MB."),
                _ => Refusal::new(400, "Choose a PNG, JPEG, WebP or GIF picture."),
            })?;
        self.store
            .set_picture(session.account_id, Picture::Upload, &image, now_ms())
            .await?;
        let account = self.describe(session.account_id).await?;
        Ok(Answer::of(json!({ "account": account })))
    }

    /// `GET picture/image`: the signed-in account's own picture and when it changed. Nobody
    /// else's picture can be read.
    pub(crate) async fn picture_image(
        &self,
        session: Option<&Session>,
    ) -> Result<Option<(Vec<u8>, i64)>, Refusal> {
        let session = Self::require(session)?;
        let account = self.store.account(session.account_id).await?;
        if account.is_none_or(|account| account.picture == Picture::Letter) {
            return Ok(None);
        }
        Ok(self.store.picture_image(session.account_id).await?)
    }

    /// `GET review-key`: the signed-in account's Mangrove review keys, for its own devices to
    /// sign reviews with. The current one signs new reviews; old ones stay so their reviews can
    /// still be edited or deleted.
    pub(crate) async fn review_keys(&self, session: Option<&Session>) -> Result<Answer, Refusal> {
        let session = Self::require(session)?;
        let keys = self.store.review_keys(session.account_id).await?;
        Ok(Answer::of(review_keys_body(&keys)))
    }

    /// `POST review-key`: gives the signed-in account its first review key, made on the device
    /// that writes its first review. An account that already has one keeps it, and the answer
    /// carries that one, so every device writes as the same reviewer.
    pub(crate) async fn add_review_key(
        &self,
        session: Option<&Session>,
        body: &Map<String, Value>,
    ) -> Result<Answer, Refusal> {
        let session = Self::require(session)?;
        let key = checked_review_key(body)?;
        if !self
            .store
            .add_review_key(
                session.account_id,
                &key.public_key,
                &key.private_jwk,
                now_ms(),
            )
            .await?
        {
            return Err(Refusal::new(
                409,
                "That Mangrove reviewer belongs to another account here.",
            ));
        }
        self.review_keys(Some(session)).await
    }

    /// `POST review-key/use`: makes a Mangrove key the person already has (from a key file or
    /// MapComplete) the one that signs the account's new reviews. The key it had before is kept,
    /// so its reviews can still be edited or deleted from Wayline.
    pub(crate) async fn use_review_key(
        &self,
        session: Option<&Session>,
        body: &Map<String, Value>,
    ) -> Result<Answer, Refusal> {
        let session = Self::require(session)?;
        let key = checked_review_key(body)?;
        if !self
            .store
            .use_review_key(
                session.account_id,
                &key.public_key,
                &key.private_jwk,
                now_ms(),
            )
            .await?
        {
            return Err(Refusal::new(
                409,
                "That Mangrove reviewer belongs to another account here.",
            ));
        }
        self.review_keys(Some(session)).await
    }

    /// `POST review-key/retire`: stops the current key signing new reviews. It is kept, so its
    /// reviews can still be edited or deleted, and the next review makes a new one.
    pub(crate) async fn retire_review_key(
        &self,
        session: Option<&Session>,
    ) -> Result<Answer, Refusal> {
        let session = Self::require(session)?;
        self.store.retire_review_key(session.account_id).await?;
        self.review_keys(Some(session)).await
    }

    /// Which of these reviewers, named by public key, are this server's accounts with a picture
    /// to show on their reviews, with when each picture last changed; and which are the signed-in
    /// account by way of a linked Mangrove identity. An account's current review key counts, and
    /// any key Mangrove binds to the same identity.
    pub(crate) async fn reviewer_pictures(
        &self,
        session: Option<&Session>,
        public_keys: &[String],
    ) -> Result<(Vec<(String, i64)>, Vec<String>), Refusal> {
        if public_keys.len() > MAX_REVIEWERS {
            return Err(Refusal::new(400, "Ask about at most 50 reviewers at once."));
        }
        let mut asked: Vec<String> = public_keys
            .iter()
            .filter(|key| key.len() <= 512)
            .cloned()
            .collect();
        asked.sort();
        asked.dedup();
        let mut found = self.store.reviewer_pictures(&asked).await?;
        let Some(identities) = &self.identities else {
            return Ok((found, Vec::new()));
        };
        let others: Vec<String> = asked
            .iter()
            .filter(|key| found.iter().all(|(shown, _)| shown != *key))
            .cloned()
            .collect();
        if !others.is_empty() {
            let accounts = self.store.pictured_reviewers().await?;
            found.extend(identities.matching(&others, &accounts).await);
            found.sort();
        }
        let mut own = Vec::new();
        if let Some(session) = session {
            let current: Vec<(String, ())> = self
                .store
                .review_keys(session.account_id)
                .await?
                .into_iter()
                .filter(|key| key.current)
                .map(|key| (key.public_key, ()))
                .collect();
            own.extend(identities.matching(&asked, &current).await.into_keys());
            own.sort();
        }
        Ok((found, own))
    }

    /// The picture shown on this reviewer's reviews.
    pub(crate) async fn reviewer_picture(
        &self,
        public_key: &str,
    ) -> Result<Option<(Vec<u8>, i64)>, Refusal> {
        if public_key.len() > 512 {
            return Ok(None);
        }
        if let Some(picture) = self.store.reviewer_picture(public_key).await? {
            return Ok(Some(picture));
        }
        let Some(identities) = &self.identities else {
            return Ok(None);
        };
        let accounts: Vec<(String, String)> = self
            .store
            .pictured_reviewers()
            .await?
            .into_iter()
            .map(|(key, _)| (key.clone(), key))
            .collect();
        let asked = [public_key.to_owned()];
        match identities.matching(&asked, &accounts).await.get(public_key) {
            Some(account) => Ok(self.store.reviewer_picture(account).await?),
            None => Ok(None),
        }
    }

    /// `POST credentials`: turns an OpenStreetMap-only account into a full Wayline account.
    pub(crate) async fn credentials(
        &self,
        session: Option<&Session>,
        body: &Map<String, Value>,
    ) -> Result<Answer, Refusal> {
        let session = Self::require(session)?;
        let account = self.store.account(session.account_id).await?;
        if account.and_then(|account| account.username).is_some() {
            return Err(Refusal::new(409, "This account already has a username."));
        }
        let username = check_username(&text(body, "username"))?;
        let password = check_password(text(body, "password"))?;
        let hash = blocking(move || password::hash(&password))
            .await?
            .map_err(|_| Refusal::went_wrong(500))?;
        self.store
            .set_credentials(session.account_id, &username, &hash)
            .await?;
        let account = self.describe(session.account_id).await?;
        Ok(Answer::of(json!({ "account": account })))
    }

    /// `POST password`: a new password, which signs out the account's other browsers.
    pub(crate) async fn password(
        &self,
        session: Option<&Session>,
        visitor: IpAddr,
        body: &Map<String, Value>,
    ) -> Result<Answer, Refusal> {
        let session = Self::require(session)?;
        let account = self.store.account(session.account_id).await?;
        if account.and_then(|account| account.password).is_none() {
            return Err(Refusal::new(400, "Add a username and password first."));
        }
        if !self.sign_ins.reserve(&visitor) {
            return Err(Refusal::too_many_attempts());
        }
        let password = check_password(text(body, "password"))
            .inspect_err(|_| self.sign_ins.release(&visitor))?;
        self.check_account_password(session.account_id, text(body, "current"))
            .await?;
        self.sign_ins.release(&visitor);
        let hash = blocking(move || password::hash(&password))
            .await?
            .map_err(|_| Refusal::went_wrong(500))?;
        self.store.set_password(session.account_id, &hash).await?;
        self.store
            .end_other_sessions(session.account_id, &session.hash)
            .await?;
        let account = self.describe(session.account_id).await?;
        Ok(Answer::of(json!({ "account": account })))
    }

    /// `POST delete`: deletes the account, its link and its sessions.
    pub(crate) async fn delete(
        &self,
        session: Option<&Session>,
        visitor: IpAddr,
        body: &Map<String, Value>,
    ) -> Result<Answer, Refusal> {
        let session = Self::require(session)?;
        if !self.sign_ins.reserve(&visitor) {
            return Err(Refusal::too_many_attempts());
        }
        self.check_account_password(session.account_id, text(body, "password"))
            .await?;
        self.sign_ins.release(&visitor);
        self.store.delete(session.account_id).await?;
        Ok(Answer::of(json!({ "account": null })).with_cookie(CookieChange::Clear))
    }
}

#[cfg(test)]
mod tests {
    use super::{PASSWORD_WORKERS, blocking, check_username, session_hash, sign_in_page};

    #[tokio::test]
    async fn only_so_much_password_work_runs_at_once() {
        use std::sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        };

        let running = Arc::new(AtomicUsize::new(0));
        let most = Arc::new(AtomicUsize::new(0));
        let jobs: Vec<_> = (0..PASSWORD_WORKERS * 4)
            .map(|_| {
                let (running, most) = (Arc::clone(&running), Arc::clone(&most));
                tokio::spawn(blocking(move || {
                    most.fetch_max(running.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    std::thread::sleep(std::time::Duration::from_millis(20));
                    running.fetch_sub(1, Ordering::SeqCst);
                }))
            })
            .collect();
        for job in jobs {
            assert!(job.await.expect("joined").is_ok());
        }
        assert!(most.load(Ordering::SeqCst) <= PASSWORD_WORKERS);
    }

    #[test]
    fn usernames_follow_the_web_rules() {
        assert_eq!(check_username(" Carmen ").ok().as_deref(), Some("Carmen"));
        assert!(check_username("x").is_err());
        assert!(check_username(".dots").is_err());
        assert!(check_username("ok.name_with-bits").is_ok());
        assert!(check_username(&"a".repeat(33)).is_err());
        assert!(check_username("café").is_err());
    }

    #[test]
    fn only_the_sign_in_page_is_a_redirect() {
        assert!(sign_in_page("https://maps.example/wayline/osm-login.html").is_some());
        assert!(sign_in_page("http://localhost:5173/osm-login.html").is_some());
        assert!(sign_in_page("https://evil.example/steal").is_none());
        assert!(sign_in_page("javascript:alert(1)//osm-login.html").is_none());
        assert!(sign_in_page("/osm-login.html").is_none());
    }

    #[test]
    fn sessions_are_stored_as_sha256() {
        assert_eq!(
            session_hash("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
