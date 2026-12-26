//! The accounts database's history: the steps that bring a file up to the current schema.

use sqlx::SqlitePool;

/// One step in the accounts database's history: the statements that bring a file from the
/// previous version to `version`, and the statement that records it.
pub(super) struct Migration {
    pub(super) version: i64,
    pub(super) statements: &'static [&'static str],
    /// `PRAGMA user_version = <version>`. SQLite can't bind a pragma's value, so each step
    /// spells its own; a test checks it matches `version`.
    pub(super) record: &'static str,
}

/// Every step, oldest first. Add a new step at the end for each change, and never edit one
/// that has been released: servers that already ran it won't run it again. Steps only add where
/// they can (new tables, new columns), so the previous release can still read the file.
pub(super) const MIGRATIONS: &[Migration] = &[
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
pub(super) const SCHEMA_VERSION: i64 = 7;

/// Brings the database up to [`SCHEMA_VERSION`], in one transaction that holds the write lock
/// from the start, so two servers starting at once take turns. Refuses a file made by a newer
/// program rather than writing to tables it doesn't know.
pub(super) async fn migrate(pool: &SqlitePool) -> anyhow::Result<()> {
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
