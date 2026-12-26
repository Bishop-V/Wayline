//! Where accounts and sessions are kept: the [`AccountStore`] trait and its SQLite store.
//!
//! The SQLite store uses the Node accounts service's tables as they are, so its file works
//! unchanged. Its queries stay within SQL that PostgreSQL also accepts (no `COLLATE NOCASE`
//! in queries, no SQLite date functions, times as whole milliseconds), so a PostgreSQL store
//! for a bigger server is a second implementation of the trait, not a rewrite.

use std::future::Future;

mod migrations;
mod sqlite;
#[cfg(test)]
mod tests;

pub use sqlite::SqliteStore;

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
