//! Request and response types for the v1 account endpoints.
//!
//! Types that carry account names, passwords, sign-in codes, verifiers or tokens implement
//! [`fmt::Debug`] without showing those values, so they can't accidentally land in logs.

use std::fmt;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

/// A linked OpenStreetMap account.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AccountOsm {
    /// The OpenStreetMap user id.
    pub id: i64,
    /// The OpenStreetMap display name.
    pub name: String,
}

impl fmt::Debug for AccountOsm {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AccountOsm").finish_non_exhaustive()
    }
}

/// A Wayline account as returned by the v1 API.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct Account {
    /// The account's id.
    pub id: i64,
    /// The username, or `null` for an OpenStreetMap-only account.
    pub username: Option<String>,
    /// Whether the account has a password set.
    pub has_password: bool,
    /// The linked OpenStreetMap account, if any.
    pub osm: Option<AccountOsm>,
    /// When the account was created, in UTC ISO 8601.
    pub created_at: String,
    /// `osm` when the account shows a copy of its OpenStreetMap picture, otherwise `letter`.
    /// Kept for older clients: an uploaded picture shows here as `letter`, so read
    /// `picture_source` instead.
    #[serde(default)]
    pub picture: AccountPicture,
    /// Which picture the account shows: its letter, a copy of its OpenStreetMap picture, or one
    /// it uploaded. Only the account's owner sees it.
    #[serde(default)]
    pub picture_source: PictureSource,
    /// When the stored picture last changed, in milliseconds since 1970, to tell a new picture
    /// from a cached one. Absent for the letter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture_version: Option<i64>,
}

/// The letter, or the linked OpenStreetMap profile's picture: what can be chosen with
/// `PUT /account/picture`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AccountPicture {
    /// The first letter of the account's name, drawn by the app.
    #[default]
    Letter,
    /// A copy of the picture on the linked OpenStreetMap profile, made when it was chosen.
    Osm,
}

/// Which picture an account shows. A picture other than the letter is kept on the server as
/// its own small PNG copy, with no metadata, and served only to the account's owner.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PictureSource {
    /// The first letter of the account's name, drawn by the app.
    #[default]
    Letter,
    /// A copy of the picture on the linked OpenStreetMap profile, made when it was chosen.
    Osm,
    /// A picture the owner uploaded.
    Upload,
}

/// Request body for choosing the account's picture. Uploads go to `PUT /account/picture/image`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SetPictureRequest {
    /// `letter`, or `osm` to copy the linked OpenStreetMap profile's picture now. `osm` needs
    /// a linked OpenStreetMap account.
    pub picture: AccountPicture,
}

/// A Mangrove review key as a JSON Web Key: an ECDSA P-256 private key, in the form
/// Mangrove's own library reads and writes.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ReviewJwk {
    /// Always `EC`.
    pub kty: String,
    /// Always `P-256`.
    pub crv: String,
    /// The public key's x coordinate, base64url.
    pub x: String,
    /// The public key's y coordinate, base64url.
    pub y: String,
    /// The private key, base64url. Anyone who has it can sign reviews as this reviewer.
    pub d: String,
    /// `Mangrove private key`, the marker Mangrove's library looks for. Optional when sending.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<String>,
}

impl fmt::Debug for ReviewJwk {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ReviewJwk")
            .field("x", &self.x)
            .field("y", &self.y)
            .field("d", &"[hidden]")
            .finish_non_exhaustive()
    }
}

/// One of an account's Mangrove review keys.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ReviewKey {
    /// The key itself, for the account's own devices to sign reviews with.
    pub key: ReviewJwk,
    /// The public key as Mangrove names the reviewer: PEM on one line, the `kid` of every
    /// review it signs.
    pub public_key: String,
    /// When the account got it, as an RFC 3339 time in UTC.
    pub added_at: String,
}

/// The signed-in account's Mangrove review keys. Only the account's own signed-in devices get
/// them; the server keeps them but never signs with them.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
pub struct ReviewKeys {
    /// The key that signs the account's new reviews. Absent until the account has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current: Option<ReviewKey>,
    /// Keys the account used before, kept so their reviews can still be edited or deleted.
    #[serde(default)]
    pub old: Vec<ReviewKey>,
}

/// Request body for giving the account its first review key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AddReviewKeyRequest {
    /// A key the device just made. If the account already has one, it keeps it and the answer
    /// carries that one instead.
    pub key: ReviewJwk,
}

/// Request body for asking which reviewers show a picture with their reviews.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ReviewerPicturesRequest {
    /// Reviewers' public keys, as reviews name them (`kid`), at most 50.
    pub kids: Vec<String>,
}

/// A reviewer whose reviews show a picture: a Wayline account on this server, writing with its
/// current review key or with a key linked to the same Mangrove identity.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ReviewerPicture {
    /// The reviewer's public key.
    pub kid: String,
    /// When the picture last changed, in milliseconds since 1970, to tell a new picture from a
    /// cached one.
    pub version: i64,
}

/// Which of the reviewers asked about show a picture with their reviews.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, ToSchema)]
pub struct ReviewerPictures {
    /// The reviewers that do; the others show none.
    pub pictures: Vec<ReviewerPicture>,
    /// Those of the reviewers asked about that are the signed-in account by way of a Mangrove
    /// identity linked to its current review key. Left out when there are none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub own: Vec<String>,
}

impl fmt::Debug for Account {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Account")
            .field("has_password", &self.has_password)
            .finish_non_exhaustive()
    }
}

/// The current signed-in account, or `null` when signed out.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AccountState {
    /// The signed-in account, or `null`.
    pub account: Option<Account>,
    /// After a sign-in that gave a `device_name`: the device's token, shown only this once. Send
    /// it as `Authorization: Bearer` on later requests. The server keeps only its hash.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_token: Option<String>,
}

impl AccountState {
    /// The account, with no device token.
    #[must_use]
    pub fn of(account: Option<Account>) -> Self {
        Self {
            account,
            device_token: None,
        }
    }
}

impl fmt::Debug for AccountState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AccountState")
            .field("account", &self.account)
            .field("has_device_token", &self.device_token.is_some())
            .finish()
    }
}

/// A phone or other device signed in to the account with its own token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AccountDevice {
    /// The device's id, for signing it out.
    pub id: String,
    /// The name the device gave when it signed in.
    pub name: String,
    /// When it signed in (RFC 3339, UTC).
    pub signed_in_at: String,
    /// When its token stops working unless it is used before then (RFC 3339, UTC).
    pub expires_at: String,
    /// Whether this request came from that device.
    pub current: bool,
}

/// The devices signed in to the account with their own tokens, newest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct AccountDevices {
    /// Every device signed in with a token.
    pub devices: Vec<AccountDevice>,
}

/// Request body for creating a username-and-password account.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct RegisterAccountRequest {
    /// The chosen username (3 to 32 letters, numbers, dots, dashes or underscores).
    pub username: String,
    /// The chosen password.
    pub password: String,
}

impl fmt::Debug for RegisterAccountRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RegisterAccountRequest")
            .finish_non_exhaustive()
    }
}

/// Request body for signing in with a username and password.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SignInRequest {
    /// The account username.
    pub username: String,
    /// The account password.
    pub password: String,
    /// For an app: the device's name (1 to 64 characters), to sign in with a device token
    /// instead of a cookie. The answer carries the token once, as `device_token`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
}

impl fmt::Debug for SignInRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SignInRequest").finish_non_exhaustive()
    }
}

/// Request body for adding a username and password to an OpenStreetMap-only account.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SetCredentialsRequest {
    /// The chosen username.
    pub username: String,
    /// The chosen password.
    pub password: String,
}

impl fmt::Debug for SetCredentialsRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SetCredentialsRequest")
            .finish_non_exhaustive()
    }
}

/// Request body for changing the account password.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct ChangePasswordRequest {
    /// The current password.
    pub current: String,
    /// The new password.
    pub password: String,
}

impl fmt::Debug for ChangePasswordRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ChangePasswordRequest")
            .finish_non_exhaustive()
    }
}

/// Optional request body for deleting the signed-in account.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct DeleteAccountRequest {
    /// The current password, required for accounts that have a password.
    #[serde(default)]
    pub password: Option<String>,
}

impl fmt::Debug for DeleteAccountRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DeleteAccountRequest")
            .finish_non_exhaustive()
    }
}

/// Request body for finishing an OpenStreetMap PKCE sign-in or linking an OpenStreetMap account.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct OsmSignInRequest {
    /// The OpenStreetMap API base URL used for the sign-in.
    pub server: String,
    /// The one-time authorization code returned by OpenStreetMap.
    pub code: String,
    /// The PKCE code verifier generated by the client.
    pub verifier: String,
    /// The redirect URI registered for this site's sign-in page.
    pub redirect_uri: String,
    /// When true and already signed in, link the OpenStreetMap account to the current account.
    #[serde(default)]
    pub link: bool,
    /// For an app: the device's name (1 to 64 characters), to sign in with a device token
    /// instead of a cookie. The answer carries the token once, as `device_token`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_name: Option<String>,
}

impl fmt::Debug for OsmSignInRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OsmSignInRequest")
            .field("link", &self.link)
            .finish_non_exhaustive()
    }
}

/// Response body after finishing an OpenStreetMap sign-in or link.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct OsmSignInResponse {
    /// The OpenStreetMap access token, returned to the browser for editing and never stored.
    pub token: String,
    /// The OpenStreetMap user who signed in.
    pub user: AccountOsm,
    /// The signed-in Wayline account, if any.
    pub account: Option<Account>,
    /// Why linking was refused, when the sign-in succeeded but linking did not.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_error: Option<String>,
    /// After a sign-in that gave a `device_name`: the device's token, shown only this once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_token: Option<String>,
}

impl fmt::Debug for OsmSignInResponse {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OsmSignInResponse")
            .field("has_link_error", &self.link_error.is_some())
            .finish_non_exhaustive()
    }
}

/// Who holds the key that a person's synced saved places and lists are encrypted with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SyncKeyHolder {
    /// The home server keeps the key and hands it to the person's signed-in devices, so a new
    /// device gets the lists back after sign-in. The server's operator could read them.
    Server,
}

/// The key a signed-in device encrypts and decrypts synced saved places and lists with.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SyncKey {
    /// 32 random bytes, base64url without padding: an AES-256-GCM key.
    pub key: String,
    /// Who holds the key.
    pub holder: SyncKeyHolder,
}

impl fmt::Debug for SyncKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SyncKey")
            .field("holder", &self.holder)
            .finish_non_exhaustive()
    }
}

/// One change a device sends: an item, encrypted on the device, or its removal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SyncChangeInput {
    /// The item's id, chosen by the device: 1 to 64 letters, digits, `-` or `_`. Devices derive it
    /// from the key, so the server can't tell which list or place it is.
    pub item: String,
    /// The item, encrypted on the device, as base64url without padding; `null` removes it.
    #[serde(default)]
    pub data: Option<String>,
}

/// Changes a device sends, applied in order. The newest change to an item wins.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SyncChangesRequest {
    /// The changes, at most 500.
    pub changes: Vec<SyncChangeInput>,
}

/// One item as the server last received it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SyncChange {
    /// The item's id.
    pub item: String,
    /// Where this change sits in the account's change log.
    pub seq: i64,
    /// The item, encrypted on the device, or `null` when it was removed.
    pub data: Option<String>,
}

/// The account's items changed since a point in its change log, oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SyncChanges {
    /// The changes after `since`, each item once, at its newest.
    pub changes: Vec<SyncChange>,
    /// The newest point in the change log that this answer covers; pass it as `since` next time.
    pub latest: i64,
    /// Whether more changes follow; ask again with `since` set to `latest`.
    pub more: bool,
}

/// A passkey that unlocks private sync: the sync key, encrypted with a secret only that passkey can give.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SyncPasskey {
    /// The passkey's credential id, base64url without padding.
    pub credential_id: String,
    /// The sync key, encrypted on the device with the passkey's PRF output, base64url without padding.
    /// The server can't open it.
    pub wrapped: String,
}

/// Whether private sync is on, and the passkeys that unlock it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SyncPrivacy {
    /// True when only the person's devices hold the sync key.
    pub private: bool,
    /// The passkeys that unlock the key; empty when private sync is off.
    pub passkeys: Vec<SyncPasskey>,
}

/// Turns private sync off: the device hands the sync key back to the server.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct SyncKeyReturn {
    /// The sync key the account's devices use now, base64url without padding.
    pub key: String,
}

impl fmt::Debug for SyncKeyReturn {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SyncKeyReturn").finish_non_exhaustive()
    }
}
