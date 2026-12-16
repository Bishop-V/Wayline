//! Where accounts and sessions are kept: the [`AccountStore`] trait and its SQLite store.
//!
//! The SQLite store uses the Node accounts service's tables as they are, so its file works
//! unchanged. Its queries stay within SQL that PostgreSQL also accepts (no `COLLATE NOCASE`
//! in queries, no SQLite date functions, times as whole milliseconds), so a PostgreSQL store
//! for a bigger server is a second implementation of the trait, not a rewrite.

use std::{future::Future, path::Path, str::FromStr as _, time::Duration};

use sqlx::{
    Row as _, SqlitePool,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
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
}

/// An OpenStreetMap account linked to a Wayline account.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OsmLink {
    /// The OpenStreetMap user id.
    pub id: i64,
    /// The OpenStreetMap display name, refreshed at each sign-in.
    pub name: String,
}

/// One signed-in browser, found by the SHA-256 of its cookie.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StoredSession {
    /// The account it is signed in to.
    pub account_id: AccountId,
    /// When it stops working, in milliseconds since 1970 (UTC).
    pub expires_at: i64,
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
    /// Removes an account's OpenStreetMap link.
    fn unlink_osm(&self, id: AccountId) -> impl Future<Output = StoreResult<()>> + Send;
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
}

/// The tables, as the Node accounts service made them. `CREATE … IF NOT EXISTS` leaves an
/// existing file alone.
const SCHEMA: [&str; 4] = [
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
];

/// One account with its OpenStreetMap link, chosen by `$clause`. A macro, so
/// every query stays a fixed string that sqlx accepts without auditing.
macro_rules! account_where {
    ($clause:literal) => {
        concat!(
            "SELECT a.id, a.username, a.password, a.created_at, l.osm_id, l.osm_name
    FROM accounts a LEFT JOIN osm_links l ON l.account_id = a.id WHERE ",
            $clause
        )
    };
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
        for statement in SCHEMA {
            sqlx::query(statement).execute(&pool).await?;
        }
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
    Ok(StoredAccount {
        id: row.try_get("id")?,
        username: row.try_get("username")?,
        password: row.try_get("password")?,
        created_at: row.try_get("created_at")?,
        osm: osm_id.map(|id| OsmLink {
            id,
            name: osm_name.unwrap_or_default(),
        }),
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
        sqlx::query("DELETE FROM osm_links WHERE account_id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    async fn session(&self, hash: &str) -> StoreResult<Option<StoredSession>> {
        let row = sqlx::query("SELECT account_id, expires_at FROM sessions WHERE id = ?")
            .bind(hash)
            .fetch_optional(&self.pool)
            .await?;
        Ok(row
            .map(|row| -> Result<StoredSession, sqlx::Error> {
                Ok(StoredSession {
                    account_id: row.try_get("account_id")?,
                    expires_at: row.try_get("expires_at")?,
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
}
