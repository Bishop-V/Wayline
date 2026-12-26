//! [`SqliteStore`], the [`AccountStore`] that keeps accounts in one SQLite file.

use std::{path::Path, str::FromStr as _, time::Duration};

use sqlx::{
    Row as _, SqlitePool,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
};

use super::{
    AccountId, AccountStore, LinkOutcome, OsmLink, Picture, StoreResult, StoredAccount,
    StoredDevice, StoredReviewKey, StoredSession, StoredSyncItem, SyncStored, migrations::migrate,
};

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
    pub(super) pool: SqlitePool,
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
