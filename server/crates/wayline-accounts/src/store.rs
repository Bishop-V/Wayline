//! Where accounts and sessions are kept: the [`AccountStore`] trait and its SQLite store.
//!
//! The SQLite store uses the Node accounts service's tables as they are, so its file works
//! unchanged. Its queries stay within SQL that PostgreSQL also accepts (no `COLLATE NOCASE`
//! in queries, no SQLite date functions, times as whole milliseconds), so a PostgreSQL store
//! for a bigger server is a second implementation of the trait, not a rewrite.

use std::{future::Future, path::Path, str::FromStr as _, time::Duration};

use sqlx::{
    Row as _, SqlitePool,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
};

/// An account's id. The Node service numbered accounts from 1, and new ones carry on from
/// there.
pub type AccountId = i64;

/// One account as stored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredAccount {
    /// The account's id.
    pub id: AccountId,
    /// The username as it was typed, or none for an OpenStreetMap-only account.
    pub username: Option<String>,
    /// The password hash, or none for an OpenStreetMap-only account.
    pub password: Option<String>,
    /// When the account was made, in milliseconds since 1970 (UTC).
    pub created_at: i64,
    /// The linked OpenStreetMap account, if any.
    pub osm: Option<OsmLink>,
    /// The picture the account shows.
    pub picture: Picture,
    /// When the stored picture last changed, in milliseconds since 1970 (UTC), if one is stored.
    pub picture_at: Option<i64>,
}

/// Which picture an account shows. Wayline keeps only this choice, never an image.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Picture {
    /// The first letter of the account's name, drawn by the app.
    #[default]
    Letter,
    /// A copy of the picture on the linked OpenStreetMap profile, made when it was chosen.
    Osm,
    /// A picture the person uploaded.
    Upload,
}

impl Picture {
    /// How the choice is stored: `NULL` for the letter.
    fn stored(self) -> Option<&'static str> {
        match self {
            Self::Letter => None,
            Self::Osm => Some("osm"),
            Self::Upload => Some("upload"),
        }
    }

    fn read(value: Option<&str>) -> Self {
        match value {
            Some("osm") => Self::Osm,
            Some("upload") => Self::Upload,
            _ => Self::Letter,
        }
    }
}

/// An OpenStreetMap account linked to a Wayline account.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OsmLink {
    /// The OpenStreetMap user id.
    pub id: i64,
    /// The OpenStreetMap display name, refreshed at each sign-in.
    pub name: String,
}

/// One signed-in browser or device, found by the SHA-256 of its cookie or device token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StoredSession {
    /// The account it is signed in to.
    pub account_id: AccountId,
    /// When it stops working, in milliseconds since 1970 (UTC).
    pub expires_at: i64,
    /// Whether it is a named device's token, sent as `Authorization: Bearer`, rather than a
    /// browser's cookie.
    pub device: bool,
}

/// A device signed in with its own token, as the account page lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredDevice {
    /// The SHA-256 of the token, as stored. Only its start is ever shown, as the device's id.
    pub hash: String,
    /// The name the device gave itself.
    pub name: String,
    /// When it signed in, in milliseconds since 1970 (UTC).
    pub created_at: i64,
    /// When its token stops working unless it is used, in milliseconds since 1970 (UTC).
    pub expires_at: i64,
}

/// One synced item, encrypted on the device, as the server last received it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredSyncItem {
    /// The device's id for the item.
    pub item: String,
    /// Where its newest change sits in the account's change log.
    pub seq: i64,
    /// The encrypted item, base64url, or `None` once removed.
    pub data: Option<String>,
}

/// What came of storing synced changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncStored {
    /// Stored; the newest point in the account's change log.
    Latest(i64),
    /// Refused, because the account would hold more than the limit of items.
    Full,
}

/// What came of linking an OpenStreetMap account.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkOutcome {
    /// Linked, or already linked to this same OpenStreetMap account.
    Linked,
    /// The Wayline account is gone.
    NoAccount,
    /// The Wayline account is linked to another OpenStreetMap account, with this name.
    LinkedElsewhere(String),
    /// The OpenStreetMap account belongs to another account with a password.
    TakenByFullAccount,
}

/// One of an account's Mangrove review keys.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredReviewKey {
    /// The public key as Mangrove names a reviewer: PEM on one line.
    pub public_key: String,
    /// The private key as a JSON Web Key, as JSON text.
    pub private_jwk: String,
    /// Whether it signs the account's new reviews. Others are kept so their reviews can still
    /// be edited or deleted.
    pub current: bool,
    /// When the account got it, in milliseconds since 1970 (UTC).
    pub added_at: i64,
}

/// Why a store call failed.
#[derive(Debug)]
pub enum StoreError {
    /// A username that is already in use.
    UsernameTaken,
    /// Anything else. The message never holds values from a request.
    Failed(anyhow::Error),
}

impl From<sqlx::Error> for StoreError {
    fn from(error: sqlx::Error) -> Self {
        let unique = error
            .as_database_error()
            .is_some_and(sqlx::error::DatabaseError::is_unique_violation);
        if unique {
            Self::UsernameTaken
        } else {
            Self::Failed(error.into())
        }
    }
}

/// The result of a store call.
pub type StoreResult<T> = Result<T, StoreError>;

/// Where accounts, OpenStreetMap links and sessions are kept.
///
/// Usernames are compared without case: callers pass them in lower case to the lookups.
pub trait AccountStore: Send + Sync + 'static {
    /// Whether the store can answer.
    fn ping(&self) -> impl Future<Output = StoreResult<()>> + Send;
    /// One account with its OpenStreetMap link.
    fn account(
        &self,
        id: AccountId,
    ) -> impl Future<Output = StoreResult<Option<StoredAccount>>> + Send;
    /// The account with this username, given in lower case.
    fn by_username(
        &self,
        lower: &str,
    ) -> impl Future<Output = StoreResult<Option<StoredAccount>>> + Send;
    /// The account linked to this OpenStreetMap user.
    fn by_osm(
        &self,
        osm_id: i64,
    ) -> impl Future<Output = StoreResult<Option<StoredAccount>>> + Send;
    /// A new account with a username and password hash.
    fn create(
        &self,
        username: &str,
        password: &str,
        now: i64,
    ) -> impl Future<Output = StoreResult<AccountId>> + Send;
    /// A new OpenStreetMap-only account linked to this user, in one step.
    fn create_with_osm(
        &self,
        osm: &OsmLink,
        now: i64,
    ) -> impl Future<Output = StoreResult<AccountId>> + Send;
    /// Gives an OpenStreetMap-only account a username and password.
    fn set_credentials(
        &self,
        id: AccountId,
        username: &str,
        password: &str,
    ) -> impl Future<Output = StoreResult<()>> + Send;
    /// Replaces the password hash.
    fn set_password(
        &self,
        id: AccountId,
        password: &str,
    ) -> impl Future<Output = StoreResult<()>> + Send;
    /// Deletes an account, its link and its sessions.
    fn delete(&self, id: AccountId) -> impl Future<Output = StoreResult<()>> + Send;
    /// Links an OpenStreetMap user to an account, in one step. An OpenStreetMap-only account
    /// that already holds the link is the same person's and is removed.
    fn link_osm(
        &self,
        id: AccountId,
        osm: &OsmLink,
        now: i64,
    ) -> impl Future<Output = StoreResult<LinkOutcome>> + Send;
    /// Records an OpenStreetMap user's current display name.
    fn rename_osm(&self, osm: &OsmLink) -> impl Future<Output = StoreResult<()>> + Send;
    /// Removes an account's OpenStreetMap link, and its OpenStreetMap picture with it.
    fn unlink_osm(&self, id: AccountId) -> impl Future<Output = StoreResult<()>> + Send;
    /// Records which picture an account shows, with the prepared image for an OpenStreetMap
    /// or uploaded picture, in one step. The letter keeps no image. The OpenStreetMap picture
    /// is recorded only while the account has an OpenStreetMap link; answers whether the
    /// choice was recorded.
    fn set_picture(
        &self,
        id: AccountId,
        picture: Picture,
        image: &[u8],
        now: i64,
    ) -> impl Future<Output = StoreResult<bool>> + Send;
    /// The account's stored picture (a PNG) and when it last changed.
    fn picture_image(
        &self,
        id: AccountId,
    ) -> impl Future<Output = StoreResult<Option<(Vec<u8>, i64)>>> + Send;
    /// Gives an account its first review key, in one step. An account that already has one
    /// keeps it, so two devices writing a first review at once end up with one key. Answers
    /// false when another account holds this key.
    fn add_review_key(
        &self,
        id: AccountId,
        public_key: &str,
        private_jwk: &str,
        now: i64,
    ) -> impl Future<Output = StoreResult<bool>> + Send;
    /// Makes a key the one that signs the account's new reviews, in one step. The key it had
    /// before is kept as an old one, so its reviews can still be edited or deleted. Answers
    /// false when another account holds this key.
    fn use_review_key(
        &self,
        id: AccountId,
        public_key: &str,
        private_jwk: &str,
        now: i64,
    ) -> impl Future<Output = StoreResult<bool>> + Send;
    /// Stops the account's current review key signing new reviews, keeping it as an old one.
    fn retire_review_key(&self, id: AccountId) -> impl Future<Output = StoreResult<()>> + Send;
    /// Of these reviewers' public keys, the ones that are some account's current review key while
    /// that account shows a picture, with when the picture last changed.
    fn reviewer_pictures(
        &self,
        public_keys: &[String],
    ) -> impl Future<Output = StoreResult<Vec<(String, i64)>>> + Send;
    /// The picture of the account whose current review key this is, and when it last changed.
    /// The current review key of every account that shows a picture, with when the picture last
    /// changed, newest key first.
    fn pictured_reviewers(&self) -> impl Future<Output = StoreResult<Vec<(String, i64)>>> + Send;
    fn reviewer_picture(
        &self,
        public_key: &str,
    ) -> impl Future<Output = StoreResult<Option<(Vec<u8>, i64)>>> + Send;
    /// The account's review keys, the current one first.
    fn review_keys(
        &self,
        id: AccountId,
    ) -> impl Future<Output = StoreResult<Vec<StoredReviewKey>>> + Send;
    /// The session with this cookie hash.
    fn session(
        &self,
        hash: &str,
    ) -> impl Future<Output = StoreResult<Option<StoredSession>>> + Send;
    /// Stores a new session.
    fn start_session(
        &self,
        hash: &str,
        session: StoredSession,
        now: i64,
    ) -> impl Future<Output = StoreResult<()>> + Send;
    /// Moves a session's end.
    fn extend_session(
        &self,
        hash: &str,
        expires_at: i64,
    ) -> impl Future<Output = StoreResult<()>> + Send;
    /// Ends one session.
    fn end_session(&self, hash: &str) -> impl Future<Output = StoreResult<()>> + Send;
    /// Ends every session of an account but one.
    fn end_other_sessions(
        &self,
        id: AccountId,
        keep: &str,
    ) -> impl Future<Output = StoreResult<()>> + Send;
    /// Removes sessions that ended before `now`.
    fn expire_sessions(&self, now: i64) -> impl Future<Output = StoreResult<()>> + Send;
    /// Turns a new session into a named device's token, ending at `expires_at`.
    fn make_device(
        &self,
        hash: &str,
        name: &str,
        expires_at: i64,
    ) -> impl Future<Output = StoreResult<()>> + Send;
    /// The account's devices, newest first.
    fn devices(&self, id: AccountId)
    -> impl Future<Output = StoreResult<Vec<StoredDevice>>> + Send;
    /// The account's sync key, made from `fresh` if it has none yet. `None` while private sync is on,
    /// when the server holds no key.
    fn sync_key(
        &self,
        id: AccountId,
        fresh: &str,
        now: i64,
    ) -> impl Future<Output = StoreResult<Option<String>>> + Send;
    /// Whether private sync is on, and its passkeys as `(credential id, wrapped key)`.
    fn sync_privacy(
        &self,
        id: AccountId,
    ) -> impl Future<Output = StoreResult<(bool, Vec<(String, String)>)>> + Send;
    /// Turns private sync on with one passkey: forgets the server's key and clears every synced
    /// item to a removal, at the next points in the change log, as they were encrypted with a key the
    /// server held. The device sends them again under its new key.
    fn go_private(
        &self,
        id: AccountId,
        passkey: (&str, &str),
        now: i64,
    ) -> impl Future<Output = StoreResult<()>> + Send;
    /// Adds a passkey to private sync. False when private sync is off.
    fn add_sync_passkey(
        &self,
        id: AccountId,
        passkey: (&str, &str),
        now: i64,
    ) -> impl Future<Output = StoreResult<bool>> + Send;
    /// Turns private sync off: the server keeps `key` again and forgets the passkeys.
    fn go_server_held(
        &self,
        id: AccountId,
        key: &str,
        now: i64,
    ) -> impl Future<Output = StoreResult<()>> + Send;
    /// The account's items whose newest change came after `since`, oldest first, at most `limit`,
    /// and the newest point in its change log.
    fn sync_changes(
        &self,
        id: AccountId,
        since: i64,
        limit: i64,
    ) -> impl Future<Output = StoreResult<(Vec<StoredSyncItem>, i64)>> + Send;
    /// Stores changes in order, each at the next point in the account's change log, unless the
    /// account would then hold more than `max_items` items.
    fn put_sync_changes(
        &self,
        id: AccountId,
        changes: &[(String, Option<String>)],
        max_items: i64,
        now: i64,
    ) -> impl Future<Output = StoreResult<SyncStored>> + Send;
    /// Ends the account's device whose token hash starts with `prefix`. False when it has none.
    fn end_device(
        &self,
        id: AccountId,
        prefix: &str,
    ) -> impl Future<Output = StoreResult<bool>> + Send;
}

/// One step in the accounts database's history: the statements that bring a file from the
/// previous version to `version`, and the statement that records it.
struct Migration {
    version: i64,
    statements: &'static [&'static str],
    /// `PRAGMA user_version = <version>`. SQLite can't bind a pragma's value, so each step
    /// spells its own; a test checks it matches `version`.
    record: &'static str,
}

/// Every step, oldest first. Add a new step at the end for each change, and never edit one
/// that has been released: servers that already ran it won't run it again. Steps only add where
/// they can (new tables, new columns), so the previous release can still read the file.
const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        // The tables as the Node accounts service made them. `IF NOT EXISTS` leaves a file it made
        // alone; that file has no schema version yet, so it starts here too.
        statements: &[
            "CREATE TABLE IF NOT EXISTS accounts (
        id INTEGER PRIMARY KEY,
        username TEXT UNIQUE COLLATE NOCASE,
        password TEXT,
        created_at INTEGER NOT NULL
    )",
            "CREATE TABLE IF NOT EXISTS osm_links (
        account_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
        osm_id INTEGER NOT NULL UNIQUE,
        osm_name TEXT NOT NULL,
        linked_at INTEGER NOT NULL
    )",
            "CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
    )",
            "CREATE INDEX IF NOT EXISTS sessions_by_account ON sessions(account_id)",
        ],
        record: "PRAGMA user_version = 1",
    },
    Migration {
        version: 2,
        // Which picture the account shows: `NULL` for its letter, `osm` for the linked
        // OpenStreetMap profile's picture. Only the choice is kept, never an image.
        statements: &["ALTER TABLE accounts ADD COLUMN picture TEXT"],
        record: "PRAGMA user_version = 2",
    },
    Migration {
        version: 3,
        // The picture an account shows when it isn't the letter: a PNG the server made from an
        // upload or from the OpenStreetMap profile's picture, at most 256 pixels square and with
        // no metadata. It goes with the account.
        statements: &["CREATE TABLE IF NOT EXISTS account_pictures (
        account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        image BLOB NOT NULL,
        updated_at INTEGER NOT NULL
    )"],
        record: "PRAGMA user_version = 3",
    },
    Migration {
        version: 4,
        // Mangrove review keys. Each is one account's, so one account on this server can claim
        // a reviewer. One per account signs new reviews; the others are kept so their reviews
        // can still be edited or deleted. They go with the account.
        statements: &[
            "CREATE TABLE IF NOT EXISTS review_keys (
        public_key TEXT PRIMARY KEY,
        account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        private_key TEXT NOT NULL,
        is_current INTEGER NOT NULL,
        added_at INTEGER NOT NULL
    )",
            "CREATE INDEX IF NOT EXISTS review_keys_by_account ON review_keys(account_id)",
            "CREATE UNIQUE INDEX IF NOT EXISTS review_keys_current ON review_keys(account_id) WHERE is_current = 1",
        ],
        record: "PRAGMA user_version = 4",
    },
    Migration {
        version: 5,
        // The name of a phone or other device that signed in with its own token, sent as
        // `Authorization: Bearer`. `NULL` for a browser's cookie. The previous release reads
        // such a row as an ordinary session.
        statements: &["ALTER TABLE sessions ADD COLUMN device TEXT"],
        record: "PRAGMA user_version = 5",
    },
    Migration {
        version: 6,
        // Synced saved places and lists. The device encrypts each item before it leaves it, and
        // names it with an id it derives from the key, so the server holds only ciphertext. The
        // key is kept here so a new device gets the lists back after sign-in. A removed item
        // stays as a row with no data, so other devices learn it was removed. All of it goes with
        // the account.
        statements: &[
            "CREATE TABLE IF NOT EXISTS sync_keys (
        account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        created_at INTEGER NOT NULL
    )",
            "CREATE TABLE IF NOT EXISTS sync_items (
        account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        item TEXT NOT NULL,
        seq INTEGER NOT NULL,
        data TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, item)
    )",
            "CREATE INDEX IF NOT EXISTS sync_items_by_seq ON sync_items(account_id, seq)",
        ],
        record: "PRAGMA user_version = 6",
    },
    Migration {
        version: 7,
        // Private sync: when `private` is 1, the account's devices hold the sync key and the server
        // keeps none (`key` is empty). Each passkey that unlocks it keeps the key encrypted with a
        // secret only that passkey gives, which the server can't open.
        statements: &[
            "ALTER TABLE sync_keys ADD COLUMN private INTEGER NOT NULL DEFAULT 0",
            "CREATE TABLE IF NOT EXISTS sync_passkeys (
        account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        credential_id TEXT NOT NULL,
        wrapped TEXT NOT NULL,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, credential_id)
    )",
        ],
        record: "PRAGMA user_version = 7",
    },
];

/// The schema version this program writes: the last step's.
const SCHEMA_VERSION: i64 = 7;

/// Brings the database up to [`SCHEMA_VERSION`], in one transaction that holds the write lock
/// from the start, so two servers starting at once take turns. Refuses a file made by a newer
/// program rather than writing to tables it doesn't know.
async fn migrate(pool: &SqlitePool) -> anyhow::Result<()> {
    let mut connection = pool.acquire().await?;
    sqlx::query("BEGIN IMMEDIATE")
        .execute(&mut *connection)
        .await?;
    let result = apply_missing(&mut connection).await;
    let end = if result.is_ok() { "COMMIT" } else { "ROLLBACK" };
    sqlx::query(end).execute(&mut *connection).await?;
    result
}

async fn apply_missing(connection: &mut sqlx::SqliteConnection) -> anyhow::Result<()> {
    let found: i64 = sqlx::query_scalar("PRAGMA user_version")
        .fetch_one(&mut *connection)
        .await?;
    if found > SCHEMA_VERSION {
        anyhow::bail!(
            "the accounts database has schema version {found}, made by a newer wayline; this one reads up to {SCHEMA_VERSION}"
        );
    }
    for migration in MIGRATIONS.iter().filter(|step| step.version > found) {
        for statement in migration.statements {
            sqlx::query(*statement).execute(&mut *connection).await?;
        }
        sqlx::query(migration.record)
            .execute(&mut *connection)
            .await?;
        tracing::info!(version = migration.version, "updated the accounts database");
    }
    Ok(())
}

/// One account with its OpenStreetMap link, chosen by `$clause`. A macro, so
/// every query stays a fixed string that sqlx accepts without auditing.
macro_rules! account_where {
    ($clause:literal) => {
        concat!(
            "SELECT a.id, a.username, a.password, a.created_at, a.picture, p.updated_at AS picture_at,
    l.osm_id, l.osm_name
    FROM accounts a LEFT JOIN osm_links l ON l.account_id = a.id
    LEFT JOIN account_pictures p ON p.account_id = a.id WHERE ",
            $clause
        )
    };
}

/// Goes back to the letter if the account shows its OpenStreetMap picture, and drops that copy.
async fn forget_osm_picture(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    id: AccountId,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "DELETE FROM account_pictures WHERE account_id = ?
    AND EXISTS (SELECT 1 FROM accounts WHERE id = ? AND picture = 'osm')",
    )
    .bind(id)
    .bind(id)
    .execute(&mut **tx)
    .await?;
    sqlx::query("UPDATE accounts SET picture = NULL WHERE id = ? AND picture = 'osm'")
        .bind(id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Accounts in one SQLite file.
#[derive(Debug, Clone)]
pub struct SqliteStore {
    pool: SqlitePool,
}

impl SqliteStore {
    /// Opens the file, making it and its folder if needed.
    pub async fn open(path: &Path) -> anyhow::Result<Self> {
        if let Some(folder) = path
            .parent()
            .filter(|folder| !folder.as_os_str().is_empty())
        {
            std::fs::create_dir_all(folder)?;
        }
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Normal)
            .pragma("temp_store", "MEMORY")
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(3));
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options)
            .await?;
        Self::with_pool(pool).await
    }

    /// A store that lives only in memory, for tests.
    pub async fn in_memory() -> anyhow::Result<Self> {
        let options = SqliteConnectOptions::from_str("sqlite::memory:")?.foreign_keys(true);
        // Each connection to `:memory:` is its own database, so keep to one.
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await?;
        Self::with_pool(pool).await
    }

    async fn with_pool(pool: SqlitePool) -> anyhow::Result<Self> {
        migrate(&pool).await?;
        Ok(Self { pool })
    }

    async fn one_account(
        &self,
        sql: &'static str,
        value: Value<'_>,
    ) -> StoreResult<Option<StoredAccount>> {
        let query = sqlx::query(sql);
        let query = match value {
            Value::Int(value) => query.bind(value),
            Value::Text(value) => query.bind(value),
        };
        let row = query.fetch_optional(&self.pool).await?;
        Ok(row.map(|row| read_account(&row)).transpose()?)
    }
}

enum Value<'a> {
    Int(i64),
    Text(&'a str),
}

fn read_account(row: &sqlx::sqlite::SqliteRow) -> Result<StoredAccount, sqlx::Error> {
    let osm_id: Option<i64> = row.try_get("osm_id")?;
    let osm_name: Option<String> = row.try_get("osm_name")?;
    let picture: Option<String> = row.try_get("picture")?;
    let picture_at: Option<i64> = row.try_get("picture_at")?;
    Ok(StoredAccount {
        id: row.try_get("id")?,
        username: row.try_get("username")?,
        password: row.try_get("password")?,
        created_at: row.try_get("created_at")?,
        osm: osm_id.map(|id| OsmLink {
            id,
            name: osm_name.unwrap_or_default(),
        }),
        picture: Picture::read(picture.as_deref()),
        picture_at,
    })
}

impl AccountStore for SqliteStore {
    async fn ping(&self) -> StoreResult<()> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        Ok(())
    }

    async fn account(&self, id: AccountId) -> StoreResult<Option<StoredAccount>> {
        self.one_account(account_where!("a.id = ?"), Value::Int(id))
            .await
    }

    async fn by_username(&self, lower: &str) -> StoreResult<Option<StoredAccount>> {
        self.one_account(account_where!("lower(a.username) = ?"), Value::Text(lower))
            .await
    }

    async fn by_osm(&self, osm_id: i64) -> StoreResult<Option<StoredAccount>> {
        self.one_account(account_where!("l.osm_id = ?"), Value::Int(osm_id))
            .await
    }

    async fn create(&self, username: &str, password: &str, now: i64) -> StoreResult<AccountId> {
        let row = sqlx::query(
            "INSERT INTO accounts (username, password, created_at) VALUES (?, ?, ?) RETURNING id",
        )
        .bind(username)
        .bind(password)
        .bind(now)
        .fetch_one(&self.pool)
        .await?;
        Ok(row.try_get("id")?)
    }

    async fn create_with_osm(&self, osm: &OsmLink, now: i64) -> StoreResult<AccountId> {
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let row = sqlx::query(
            "INSERT INTO accounts (username, password, created_at) VALUES (NULL, NULL, ?) RETURNING id",
        )
        .bind(now)
        .fetch_one(&mut *tx)
        .await?;
        let id: AccountId = row.try_get("id")?;
        sqlx::query(
            "INSERT INTO osm_links (account_id, osm_id, osm_name, linked_at) VALUES (?, ?, ?, ?)",
        )
        .bind(id)
        .bind(osm.id)
        .bind(&osm.name)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(id)
    }

    async fn set_credentials(
        &self,
        id: AccountId,
        username: &str,
        password: &str,
    ) -> StoreResult<()> {
        sqlx::query("UPDATE accounts SET username = ?, password = ? WHERE id = ?")
            .bind(username)
            .bind(password)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn set_password(&self, id: AccountId, password: &str) -> StoreResult<()> {
        sqlx::query("UPDATE accounts SET password = ? WHERE id = ?")
            .bind(password)
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn delete(&self, id: AccountId) -> StoreResult<()> {
        sqlx::query("DELETE FROM accounts WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn link_osm(&self, id: AccountId, osm: &OsmLink, now: i64) -> StoreResult<LinkOutcome> {
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let current = sqlx::query(account_where!("a.id = ?"))
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .map(|row| read_account(&row))
            .transpose()?;
        let Some(current) = current else {
            return Ok(LinkOutcome::NoAccount);
        };
        match current.osm {
            Some(link) if link.id == osm.id => return Ok(LinkOutcome::Linked),
            Some(link) => return Ok(LinkOutcome::LinkedElsewhere(link.name)),
            None => {}
        }
        let owner = sqlx::query(account_where!("l.osm_id = ?"))
            .bind(osm.id)
            .fetch_optional(&mut *tx)
            .await?
            .map(|row| read_account(&row))
            .transpose()?;
        if let Some(owner) = owner {
            if owner.password.is_some() {
                return Ok(LinkOutcome::TakenByFullAccount);
            }
            // An OpenStreetMap-only account holds nothing but the link and its sessions, so
            // merging it is removing it.
            sqlx::query("DELETE FROM accounts WHERE id = ?")
                .bind(owner.id)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query(
            "INSERT INTO osm_links (account_id, osm_id, osm_name, linked_at) VALUES (?, ?, ?, ?)",
        )
        .bind(id)
        .bind(osm.id)
        .bind(&osm.name)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        // An OpenStreetMap picture left from an earlier link (or from a service that didn't
        // clear it) is that account's, so a new link goes back to the letter. An upload stays.
        forget_osm_picture(&mut tx, id).await?;
        tx.commit().await?;
        Ok(LinkOutcome::Linked)
    }

    async fn rename_osm(&self, osm: &OsmLink) -> StoreResult<()> {
        sqlx::query("UPDATE osm_links SET osm_name = ? WHERE osm_id = ?")
            .bind(&osm.name)
            .bind(osm.id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn unlink_osm(&self, id: AccountId) -> StoreResult<()> {
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query("DELETE FROM osm_links WHERE account_id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        forget_osm_picture(&mut tx, id).await?;
        tx.commit().await?;
        Ok(())
    }

    async fn set_picture(
        &self,
        id: AccountId,
        picture: Picture,
        image: &[u8],
        now: i64,
    ) -> StoreResult<bool> {
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        // One transaction, so an unlink from another browser can't slip in between a check and
        // the write and leave the OpenStreetMap picture chosen with no link.
        let chosen = match picture {
            Picture::Osm => {
                sqlx::query(
                    "UPDATE accounts SET picture = ? WHERE id = ?
    AND EXISTS (SELECT 1 FROM osm_links WHERE account_id = ?)",
                )
                .bind(picture.stored())
                .bind(id)
                .bind(id)
                .execute(&mut *tx)
                .await?
            }
            Picture::Letter | Picture::Upload => {
                sqlx::query("UPDATE accounts SET picture = ? WHERE id = ?")
                    .bind(picture.stored())
                    .bind(id)
                    .execute(&mut *tx)
                    .await?
            }
        };
        if chosen.rows_affected() == 0 {
            return Ok(false);
        }
        if picture == Picture::Letter {
            sqlx::query("DELETE FROM account_pictures WHERE account_id = ?")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        } else {
            sqlx::query(
                "INSERT INTO account_pictures (account_id, image, updated_at) VALUES (?, ?, ?)
    ON CONFLICT (account_id) DO UPDATE SET image = excluded.image, updated_at = excluded.updated_at",
            )
            .bind(id)
            .bind(image)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(true)
    }

    async fn picture_image(&self, id: AccountId) -> StoreResult<Option<(Vec<u8>, i64)>> {
        let row =
            sqlx::query("SELECT image, updated_at FROM account_pictures WHERE account_id = ?")
                .bind(id)
                .fetch_optional(&self.pool)
                .await?;
        Ok(row
            .map(|row| -> Result<(Vec<u8>, i64), sqlx::Error> {
                Ok((row.try_get("image")?, row.try_get("updated_at")?))
            })
            .transpose()?)
    }

    async fn add_review_key(
        &self,
        id: AccountId,
        public_key: &str,
        private_jwk: &str,
        now: i64,
    ) -> StoreResult<bool> {
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let holder: Option<i64> =
            sqlx::query_scalar("SELECT account_id FROM review_keys WHERE public_key = ?")
                .bind(public_key)
                .fetch_optional(&mut *tx)
                .await?;
        if holder.is_some_and(|holder| holder != id) {
            return Ok(false);
        }
        let has_current: Option<i64> =
            sqlx::query_scalar("SELECT 1 FROM review_keys WHERE account_id = ? AND is_current = 1")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
        if has_current.is_none() {
            if holder.is_some() {
                sqlx::query("UPDATE review_keys SET is_current = 1 WHERE public_key = ?")
                    .bind(public_key)
                    .execute(&mut *tx)
                    .await?;
            } else {
                sqlx::query(
                    "INSERT INTO review_keys (public_key, account_id, private_key, is_current, added_at)
    SELECT ?, id, ?, 1, ? FROM accounts WHERE id = ?",
                )
                .bind(public_key)
                .bind(private_jwk)
                .bind(now)
                .bind(id)
                .execute(&mut *tx)
                .await?;
            }
        }
        tx.commit().await?;
        Ok(true)
    }

    async fn use_review_key(
        &self,
        id: AccountId,
        public_key: &str,
        private_jwk: &str,
        now: i64,
    ) -> StoreResult<bool> {
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let holder: Option<i64> =
            sqlx::query_scalar("SELECT account_id FROM review_keys WHERE public_key = ?")
                .bind(public_key)
                .fetch_optional(&mut *tx)
                .await?;
        if holder.is_some_and(|holder| holder != id) {
            return Ok(false);
        }
        sqlx::query("UPDATE review_keys SET is_current = 0 WHERE account_id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        if holder.is_some() {
            sqlx::query("UPDATE review_keys SET is_current = 1, added_at = ? WHERE public_key = ?")
                .bind(now)
                .bind(public_key)
                .execute(&mut *tx)
                .await?;
        } else {
            sqlx::query(
                "INSERT INTO review_keys (public_key, account_id, private_key, is_current, added_at)
    SELECT ?, id, ?, 1, ? FROM accounts WHERE id = ?",
            )
            .bind(public_key)
            .bind(private_jwk)
            .bind(now)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(true)
    }

    async fn retire_review_key(&self, id: AccountId) -> StoreResult<()> {
        sqlx::query("UPDATE review_keys SET is_current = 0 WHERE account_id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn reviewer_pictures(&self, public_keys: &[String]) -> StoreResult<Vec<(String, i64)>> {
        let mut found = Vec::new();
        for key in public_keys {
            let changed: Option<i64> = sqlx::query_scalar(
                "SELECT p.updated_at FROM review_keys k
    JOIN accounts a ON a.id = k.account_id
    JOIN account_pictures p ON p.account_id = k.account_id
    WHERE k.is_current = 1 AND a.picture IS NOT NULL AND k.public_key = ?",
            )
            .bind(key)
            .fetch_optional(&self.pool)
            .await?;
            if let Some(changed) = changed {
                found.push((key.clone(), changed));
            }
        }
        Ok(found)
    }

    async fn pictured_reviewers(&self) -> StoreResult<Vec<(String, i64)>> {
        let rows = sqlx::query(
            "SELECT k.public_key, p.updated_at FROM review_keys k
    JOIN accounts a ON a.id = k.account_id
    JOIN account_pictures p ON p.account_id = k.account_id
    WHERE k.is_current = 1 AND a.picture IS NOT NULL
    ORDER BY k.added_at DESC",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|row| Ok((row.try_get("public_key")?, row.try_get("updated_at")?)))
            .collect()
    }

    async fn reviewer_picture(&self, public_key: &str) -> StoreResult<Option<(Vec<u8>, i64)>> {
        let row = sqlx::query(
            "SELECT p.image, p.updated_at FROM review_keys k
    JOIN accounts a ON a.id = k.account_id
    JOIN account_pictures p ON p.account_id = k.account_id
    WHERE k.is_current = 1 AND a.picture IS NOT NULL AND k.public_key = ?",
        )
        .bind(public_key)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row
            .map(|row| -> Result<(Vec<u8>, i64), sqlx::Error> {
                Ok((row.try_get("image")?, row.try_get("updated_at")?))
            })
            .transpose()?)
    }

    async fn review_keys(&self, id: AccountId) -> StoreResult<Vec<StoredReviewKey>> {
        let rows = sqlx::query(
            "SELECT public_key, private_key, is_current, added_at FROM review_keys
    WHERE account_id = ? ORDER BY is_current DESC, added_at DESC, public_key",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .map(|row| -> Result<StoredReviewKey, sqlx::Error> {
                Ok(StoredReviewKey {
                    public_key: row.try_get("public_key")?,
                    private_jwk: row.try_get("private_key")?,
                    current: row.try_get::<i64, _>("is_current")? == 1,
                    added_at: row.try_get("added_at")?,
                })
            })
            .collect::<Result<_, _>>()?)
    }

    async fn session(&self, hash: &str) -> StoreResult<Option<StoredSession>> {
        let row = sqlx::query("SELECT account_id, expires_at, device FROM sessions WHERE id = ?")
            .bind(hash)
            .fetch_optional(&self.pool)
            .await?;
        Ok(row
            .map(|row| -> Result<StoredSession, sqlx::Error> {
                Ok(StoredSession {
                    account_id: row.try_get("account_id")?,
                    expires_at: row.try_get("expires_at")?,
                    device: row.try_get::<Option<String>, _>("device")?.is_some(),
                })
            })
            .transpose()?)
    }

    async fn start_session(&self, hash: &str, session: StoredSession, now: i64) -> StoreResult<()> {
        sqlx::query(
            "INSERT INTO sessions (id, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
        )
        .bind(hash)
        .bind(session.account_id)
        .bind(now)
        .bind(session.expires_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    async fn extend_session(&self, hash: &str, expires_at: i64) -> StoreResult<()> {
        sqlx::query("UPDATE sessions SET expires_at = ? WHERE id = ?")
            .bind(expires_at)
            .bind(hash)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn end_session(&self, hash: &str) -> StoreResult<()> {
        sqlx::query("DELETE FROM sessions WHERE id = ?")
            .bind(hash)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn end_other_sessions(&self, id: AccountId, keep: &str) -> StoreResult<()> {
        sqlx::query("DELETE FROM sessions WHERE account_id = ? AND id <> ?")
            .bind(id)
            .bind(keep)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn expire_sessions(&self, now: i64) -> StoreResult<()> {
        sqlx::query("DELETE FROM sessions WHERE expires_at < ?")
            .bind(now)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn make_device(&self, hash: &str, name: &str, expires_at: i64) -> StoreResult<()> {
        sqlx::query("UPDATE sessions SET device = ?, expires_at = ? WHERE id = ?")
            .bind(name)
            .bind(expires_at)
            .bind(hash)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn devices(&self, id: AccountId) -> StoreResult<Vec<StoredDevice>> {
        let rows = sqlx::query(
            "SELECT id, device, created_at, expires_at FROM sessions
             WHERE account_id = ? AND device IS NOT NULL ORDER BY created_at DESC, id",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .iter()
            .map(|row| {
                Ok(StoredDevice {
                    hash: row.try_get("id")?,
                    name: row.try_get("device")?,
                    created_at: row.try_get("created_at")?,
                    expires_at: row.try_get("expires_at")?,
                })
            })
            .collect::<Result<_, sqlx::Error>>()?)
    }

    async fn sync_key(&self, id: AccountId, fresh: &str, now: i64) -> StoreResult<Option<String>> {
        // Two devices asking at once both get the first key stored.
        sqlx::query(
            "INSERT OR IGNORE INTO sync_keys (account_id, key, created_at) VALUES (?, ?, ?)",
        )
        .bind(id)
        .bind(fresh)
        .bind(now)
        .execute(&self.pool)
        .await?;
        let row = sqlx::query("SELECT key, private FROM sync_keys WHERE account_id = ?")
            .bind(id)
            .fetch_one(&self.pool)
            .await?;
        let private: i64 = row.try_get("private")?;
        if private != 0 {
            return Ok(None);
        }
        Ok(Some(row.try_get("key")?))
    }

    async fn sync_privacy(&self, id: AccountId) -> StoreResult<(bool, Vec<(String, String)>)> {
        let private: Option<i64> =
            sqlx::query_scalar("SELECT private FROM sync_keys WHERE account_id = ?")
                .bind(id)
                .fetch_optional(&self.pool)
                .await?;
        let rows = sqlx::query(
            "SELECT credential_id, wrapped FROM sync_passkeys WHERE account_id = ? ORDER BY added_at, credential_id",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await?;
        let passkeys = rows
            .iter()
            .map(|row| Ok((row.try_get("credential_id")?, row.try_get("wrapped")?)))
            .collect::<Result<_, sqlx::Error>>()?;
        Ok((private == Some(1), passkeys))
    }

    async fn go_private(&self, id: AccountId, passkey: (&str, &str), now: i64) -> StoreResult<()> {
        let mut connection = self.pool.acquire().await?;
        sqlx::query("BEGIN IMMEDIATE")
            .execute(&mut *connection)
            .await?;
        let result = async {
            sqlx::query(
                "INSERT INTO sync_keys (account_id, key, created_at, private) VALUES (?, '', ?, 1)
                 ON CONFLICT (account_id) DO UPDATE SET key = '', private = 1",
            )
            .bind(id)
            .bind(now)
            .execute(&mut *connection)
            .await?;
            sqlx::query("DELETE FROM sync_passkeys WHERE account_id = ?")
                .bind(id)
                .execute(&mut *connection)
                .await?;
            sqlx::query(
                "INSERT INTO sync_passkeys (account_id, credential_id, wrapped, added_at) VALUES (?, ?, ?, ?)",
            )
            .bind(id)
            .bind(passkey.0)
            .bind(passkey.1)
            .bind(now)
            .execute(&mut *connection)
            .await?;
            let mut seq: i64 = sqlx::query_scalar(
                "SELECT COALESCE(MAX(seq), 0) FROM sync_items WHERE account_id = ?",
            )
            .bind(id)
            .fetch_one(&mut *connection)
            .await?;
            let items: Vec<String> = sqlx::query_scalar(
                "SELECT item FROM sync_items WHERE account_id = ? AND data IS NOT NULL ORDER BY seq",
            )
            .bind(id)
            .fetch_all(&mut *connection)
            .await?;
            for item in items {
                seq += 1;
                sqlx::query(
                    "UPDATE sync_items SET data = NULL, seq = ?, updated_at = ? WHERE account_id = ? AND item = ?",
                )
                .bind(seq)
                .bind(now)
                .bind(id)
                .bind(item)
                .execute(&mut *connection)
                .await?;
            }
            Ok::<_, sqlx::Error>(())
        }
        .await;
        let end = if result.is_ok() { "COMMIT" } else { "ROLLBACK" };
        sqlx::query(end).execute(&mut *connection).await?;
        Ok(result?)
    }

    async fn add_sync_passkey(
        &self,
        id: AccountId,
        passkey: (&str, &str),
        now: i64,
    ) -> StoreResult<bool> {
        let added = sqlx::query(
            "INSERT OR REPLACE INTO sync_passkeys (account_id, credential_id, wrapped, added_at)
             SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sync_keys WHERE account_id = ? AND private = 1)",
        )
        .bind(id)
        .bind(passkey.0)
        .bind(passkey.1)
        .bind(now)
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(added.rows_affected() > 0)
    }

    async fn go_server_held(&self, id: AccountId, key: &str, now: i64) -> StoreResult<()> {
        let mut connection = self.pool.acquire().await?;
        sqlx::query("BEGIN IMMEDIATE")
            .execute(&mut *connection)
            .await?;
        let result = async {
            sqlx::query(
                "INSERT INTO sync_keys (account_id, key, created_at, private) VALUES (?, ?, ?, 0)
                 ON CONFLICT (account_id) DO UPDATE SET key = excluded.key, private = 0",
            )
            .bind(id)
            .bind(key)
            .bind(now)
            .execute(&mut *connection)
            .await?;
            sqlx::query("DELETE FROM sync_passkeys WHERE account_id = ?")
                .bind(id)
                .execute(&mut *connection)
                .await?;
            Ok::<_, sqlx::Error>(())
        }
        .await;
        let end = if result.is_ok() { "COMMIT" } else { "ROLLBACK" };
        sqlx::query(end).execute(&mut *connection).await?;
        Ok(result?)
    }

    async fn sync_changes(
        &self,
        id: AccountId,
        since: i64,
        limit: i64,
    ) -> StoreResult<(Vec<StoredSyncItem>, i64)> {
        let rows = sqlx::query(
            "SELECT item, seq, data FROM sync_items WHERE account_id = ? AND seq > ? ORDER BY seq LIMIT ?",
        )
        .bind(id)
        .bind(since)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        let items = rows
            .iter()
            .map(|row| {
                Ok(StoredSyncItem {
                    item: row.try_get("item")?,
                    seq: row.try_get("seq")?,
                    data: row.try_get("data")?,
                })
            })
            .collect::<Result<Vec<_>, sqlx::Error>>()?;
        let latest: i64 =
            sqlx::query_scalar("SELECT COALESCE(MAX(seq), 0) FROM sync_items WHERE account_id = ?")
                .bind(id)
                .fetch_one(&self.pool)
                .await?;
        Ok((items, latest))
    }

    async fn put_sync_changes(
        &self,
        id: AccountId,
        changes: &[(String, Option<String>)],
        max_items: i64,
        now: i64,
    ) -> StoreResult<SyncStored> {
        // One transaction that holds the write lock from the start, so two devices sending at
        // once get points in the change log one after the other.
        let mut connection = self.pool.acquire().await?;
        sqlx::query("BEGIN IMMEDIATE")
            .execute(&mut *connection)
            .await?;
        let result = async {
            let mut seq: i64 = sqlx::query_scalar(
                "SELECT COALESCE(MAX(seq), 0) FROM sync_items WHERE account_id = ?",
            )
            .bind(id)
            .fetch_one(&mut *connection)
            .await?;
            for (item, data) in changes {
                seq += 1;
                sqlx::query(
                    "INSERT INTO sync_items (account_id, item, seq, data, updated_at) VALUES (?, ?, ?, ?, ?)
                     ON CONFLICT (account_id, item) DO UPDATE SET seq = excluded.seq, data = excluded.data,
                     updated_at = excluded.updated_at",
                )
                .bind(id)
                .bind(item)
                .bind(seq)
                .bind(data)
                .bind(now)
                .execute(&mut *connection)
                .await?;
            }
            let held: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sync_items WHERE account_id = ? AND data IS NOT NULL",
            )
            .bind(id)
            .fetch_one(&mut *connection)
            .await?;
            Ok::<_, sqlx::Error>(if held > max_items { SyncStored::Full } else { SyncStored::Latest(seq) })
        }
        .await;
        let end = if matches!(result, Ok(SyncStored::Latest(_))) {
            "COMMIT"
        } else {
            "ROLLBACK"
        };
        sqlx::query(end).execute(&mut *connection).await?;
        Ok(result?)
    }

    async fn end_device(&self, id: AccountId, prefix: &str) -> StoreResult<bool> {
        // The prefix is hex only, checked by the caller, so it can't widen the match.
        let ended = sqlx::query(
            "DELETE FROM sessions WHERE account_id = ? AND device IS NOT NULL AND substr(id, 1, ?) = ?",
        )
        .bind(id)
        .bind(i64::try_from(prefix.len()).unwrap_or(0))
        .bind(prefix)
        .execute(&self.pool)
        .await?;
        Ok(ended.rows_affected() > 0)
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    /// A database file of its own for one test, removed when dropped.
    struct TempFile(PathBuf);

    impl TempFile {
        fn new(name: &str) -> Self {
            let unique = format!(
                "wayline-accounts-{name}-{}-{}.db",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_or(0, |elapsed| elapsed.as_nanos())
            );
            Self(std::env::temp_dir().join(unique))
        }
    }

    impl Drop for TempFile {
        fn drop(&mut self) {
            for suffix in ["", "-wal", "-shm"] {
                let mut path = self.0.clone().into_os_string();
                path.push(suffix);
                let _ = std::fs::remove_file(PathBuf::from(path));
            }
        }
    }

    async fn schema_version(store: &SqliteStore) -> i64 {
        sqlx::query_scalar("PRAGMA user_version")
            .fetch_one(&store.pool)
            .await
            .expect("the schema version")
    }

    async fn raw(path: &Path) -> SqlitePool {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true);
        SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .expect("a raw connection")
    }

    #[test]
    fn steps_are_numbered_in_order_and_record_their_number() {
        for (index, migration) in MIGRATIONS.iter().enumerate() {
            assert_eq!(migration.version, i64::try_from(index).unwrap_or(-1) + 1);
            assert_eq!(
                migration.record,
                format!("PRAGMA user_version = {}", migration.version)
            );
        }
        assert_eq!(
            MIGRATIONS.last().map(|migration| migration.version),
            Some(SCHEMA_VERSION)
        );
    }

    #[tokio::test]
    async fn a_new_database_gets_the_latest_schema() {
        let store = SqliteStore::in_memory().await.expect("a store");
        assert_eq!(schema_version(&store).await, SCHEMA_VERSION);
    }

    #[tokio::test]
    async fn a_file_from_the_node_service_is_brought_up_to_date_and_kept() {
        let file = TempFile::new("node");
        let pool = raw(&file.0).await;
        for statement in MIGRATIONS[0].statements {
            sqlx::query(*statement)
                .execute(&pool)
                .await
                .expect("the old tables");
        }
        sqlx::query("INSERT INTO accounts (username, password, created_at) VALUES ('ada', 'x', 1)")
            .execute(&pool)
            .await
            .expect("an account");
        pool.close().await;

        let store = SqliteStore::open(&file.0).await.expect("opens");
        assert_eq!(schema_version(&store).await, SCHEMA_VERSION);
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM accounts")
            .fetch_one(&store.pool)
            .await
            .expect("a count");
        assert_eq!(count, 1);
        store.pool.close().await;

        // Opening it again changes nothing.
        let again = SqliteStore::open(&file.0).await.expect("opens again");
        assert_eq!(schema_version(&again).await, SCHEMA_VERSION);
        again.pool.close().await;
    }

    #[tokio::test]
    async fn pictures_follow_the_choice_and_the_openstreetmap_link() {
        let store = SqliteStore::in_memory().await.expect("a store");
        let id = store.create("ada", "hash", 1).await.expect("an account");
        let state = |store: &SqliteStore| {
            let store = store.clone();
            async move {
                let account = store.account(id).await.expect("read").expect("found");
                let image = store
                    .picture_image(id)
                    .await
                    .expect("read")
                    .map(|(image, _)| image);
                (account.picture, image)
            }
        };
        assert!(
            !store
                .set_picture(id, Picture::Osm, b"osm", 2)
                .await
                .expect("set")
        );
        assert_eq!(state(&store).await, (Picture::Letter, None));

        let first = OsmLink {
            id: 1,
            name: String::from("One"),
        };
        store.link_osm(id, &first, 2).await.expect("linked");
        assert!(
            store
                .set_picture(id, Picture::Osm, b"osm", 3)
                .await
                .expect("set")
        );
        assert_eq!(state(&store).await, (Picture::Osm, Some(b"osm".to_vec())));
        assert_eq!(
            store
                .account(id)
                .await
                .expect("read")
                .expect("found")
                .picture_at,
            Some(3)
        );

        // A link removed without clearing the choice, as the Node service does it.
        sqlx::query("DELETE FROM osm_links WHERE account_id = ?")
            .bind(id)
            .execute(&store.pool)
            .await
            .expect("unlinked");
        let second = OsmLink {
            id: 2,
            name: String::from("Two"),
        };
        store.link_osm(id, &second, 4).await.expect("linked again");
        assert_eq!(state(&store).await, (Picture::Letter, None));

        // An upload stays through unlinking and linking.
        assert!(
            store
                .set_picture(id, Picture::Upload, b"mine", 5)
                .await
                .expect("set")
        );
        store.unlink_osm(id).await.expect("unlinked");
        store.link_osm(id, &first, 6).await.expect("linked");
        assert_eq!(
            state(&store).await,
            (Picture::Upload, Some(b"mine".to_vec()))
        );

        // The OpenStreetMap picture goes with the link; the letter keeps no image.
        assert!(
            store
                .set_picture(id, Picture::Osm, b"osm", 7)
                .await
                .expect("set")
        );
        store.unlink_osm(id).await.expect("unlinked");
        assert_eq!(state(&store).await, (Picture::Letter, None));
        assert!(
            store
                .set_picture(id, Picture::Upload, b"mine", 8)
                .await
                .expect("set")
        );
        assert!(
            store
                .set_picture(id, Picture::Letter, b"", 9)
                .await
                .expect("set")
        );
        assert_eq!(state(&store).await, (Picture::Letter, None));

        // Deleting the account deletes its picture.
        assert!(
            store
                .set_picture(id, Picture::Upload, b"mine", 10)
                .await
                .expect("set")
        );
        store.delete(id).await.expect("deleted");
        let left: i64 = sqlx::query_scalar("SELECT count(*) FROM account_pictures")
            .fetch_one(&store.pool)
            .await
            .expect("a count");
        assert_eq!(left, 0);
    }

    #[tokio::test]
    async fn an_account_keeps_its_first_review_key_and_nobody_else_can_claim_it() {
        let store = SqliteStore::in_memory().await.expect("a store");
        let ada = store.create("ada", "hash", 1).await.expect("an account");
        let bo = store.create("bo", "hash", 1).await.expect("an account");
        assert!(store.review_keys(ada).await.expect("read").is_empty());

        assert!(
            store
                .add_review_key(ada, "pem-1", "jwk-1", 2)
                .await
                .expect("add")
        );
        // A second device's first review: the first key stays the one that signs.
        assert!(
            store
                .add_review_key(ada, "pem-2", "jwk-2", 3)
                .await
                .expect("add")
        );
        let keys = store.review_keys(ada).await.expect("read");
        assert_eq!(keys.len(), 1);
        assert_eq!(
            keys[0],
            StoredReviewKey {
                public_key: String::from("pem-1"),
                private_jwk: String::from("jwk-1"),
                current: true,
                added_at: 2,
            }
        );

        // Another account can't take a reviewer this one holds.
        assert!(
            !store
                .add_review_key(bo, "pem-1", "jwk-1", 4)
                .await
                .expect("add")
        );
        assert!(store.review_keys(bo).await.expect("read").is_empty());

        // Swapping keeps the old one, which can come back later.
        assert!(
            store
                .use_review_key(ada, "pem-3", "jwk-3", 6)
                .await
                .expect("use")
        );
        let keys = store.review_keys(ada).await.expect("read");
        let shown: Vec<(&str, bool)> = keys
            .iter()
            .map(|key| (key.public_key.as_str(), key.current))
            .collect();
        assert_eq!(shown, [("pem-3", true), ("pem-1", false)]);
        assert!(
            !store
                .use_review_key(bo, "pem-3", "jwk-3", 7)
                .await
                .expect("use")
        );
        assert!(
            store
                .use_review_key(ada, "pem-1", "jwk-1", 8)
                .await
                .expect("use")
        );
        assert_eq!(
            store.review_keys(ada).await.expect("read")[0].public_key,
            "pem-1"
        );
        store.retire_review_key(ada).await.expect("retired");
        assert!(
            store
                .review_keys(ada)
                .await
                .expect("read")
                .iter()
                .all(|key| !key.current)
        );

        // A picture shows with reviews only under the account's current key.
        let keys = |list: &[&str]| list.iter().map(|key| (*key).to_owned()).collect::<Vec<_>>();
        assert!(
            store
                .use_review_key(ada, "pem-1", "jwk-1", 9)
                .await
                .expect("use")
        );
        assert!(
            store
                .reviewer_pictures(&keys(&["pem-1"]))
                .await
                .expect("read")
                .is_empty()
        );
        assert!(
            store
                .set_picture(ada, Picture::Upload, b"png", 10)
                .await
                .expect("set")
        );
        assert_eq!(
            store
                .reviewer_pictures(&keys(&["pem-1", "pem-3", "other"]))
                .await
                .expect("read"),
            [(String::from("pem-1"), 10)]
        );
        assert_eq!(
            store.reviewer_picture("pem-1").await.expect("read"),
            Some((b"png".to_vec(), 10))
        );
        assert_eq!(store.reviewer_picture("pem-3").await.expect("read"), None);
        store.retire_review_key(ada).await.expect("retired");
        assert_eq!(store.reviewer_picture("pem-1").await.expect("read"), None);

        // Deleting the account deletes its keys.
        store.delete(ada).await.expect("deleted");
        assert!(store.review_keys(ada).await.expect("read").is_empty());
        assert!(
            store
                .add_review_key(bo, "pem-1", "jwk-1", 5)
                .await
                .expect("add")
        );
    }

    #[tokio::test]
    async fn a_file_from_a_newer_program_is_refused() {
        let file = TempFile::new("newer");
        let pool = raw(&file.0).await;
        sqlx::query("PRAGMA user_version = 999")
            .execute(&pool)
            .await
            .expect("a newer version");
        pool.close().await;

        let error = SqliteStore::open(&file.0)
            .await
            .expect_err("a newer file is refused");
        assert!(error.to_string().contains("newer wayline"), "{error}");
    }
}
