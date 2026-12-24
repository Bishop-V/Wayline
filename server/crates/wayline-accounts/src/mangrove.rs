//! Mangrove identities: which of the reviewers on a place are the same person as an account
//! here.
//!
//! A person can link several review keys to one Mangrove identity (a DID). A reviewer is one of
//! this server's accounts when Mangrove says the account's current key and the reviewer's key
//! are bound to the same identity. The server asks Mangrove itself and never takes a browser's
//! word for it. Answers are kept for ten minutes, so an unlinked key stops counting.

use std::{collections::HashMap, sync::Arc, time::Duration};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::future::join_all;
use serde_json::Value;
use wayline_kit::{Cache, FAILURE_MEMORY, Upstream, UpstreamError};

use crate::review_key::{multikey, multikey_of_point};

/// How long an answer from Mangrove is used.
const FRESH_FOR: Duration = Duration::from_secs(10 * 60);
/// Longest a visitor's request waits for Mangrove. What has been answered by then is kept, so a
/// later request gets further.
const PATIENCE: Duration = Duration::from_secs(3);
const CACHE_ENTRIES: usize = 4096;

/// Mangrove, as the module asks it about identities.
#[derive(Debug)]
pub struct MangroveIdentities {
    upstream: Upstream,
    url: String,
    identity_of: Cache<String, Option<Arc<str>>, UpstreamError>,
    listed_by: Cache<String, Arc<Vec<String>>, UpstreamError>,
}

impl MangroveIdentities {
    /// Asks the Mangrove API at `url`.
    pub fn new(upstream: Upstream, url: &str) -> Self {
        Self {
            upstream,
            url: url.trim_end_matches('/').to_owned(),
            identity_of: Cache::new(CACHE_ENTRIES).remember_failures(FAILURE_MEMORY),
            listed_by: Cache::new(CACHE_ENTRIES).remember_failures(FAILURE_MEMORY),
        }
    }

    /// For each of `reviewers` that shares a Mangrove identity with one of `accounts`, that
    /// account's value. Both are public keys as reviews name them. Empty when Mangrove can't be
    /// asked in time.
    pub(crate) async fn matching<T: Clone>(
        &self,
        reviewers: &[String],
        accounts: &[(String, T)],
    ) -> HashMap<String, T> {
        if reviewers.is_empty() || accounts.is_empty() {
            return HashMap::new();
        }
        tokio::time::timeout(PATIENCE, self.matches(reviewers, accounts))
            .await
            .unwrap_or_default()
    }

    async fn matches<T: Clone>(
        &self,
        reviewers: &[String],
        accounts: &[(String, T)],
    ) -> HashMap<String, T> {
        let identities = join_all(reviewers.iter().map(|key| self.identity(key))).await;
        let listed_keys: Vec<(&str, String)> = accounts
            .iter()
            .filter_map(|(key, _)| Some((key.as_str(), multikey(key)?)))
            .collect();
        let mut account_of: HashMap<Arc<str>, Option<T>> = HashMap::new();
        let mut found = HashMap::new();
        for (reviewer, identity) in reviewers.iter().zip(identities) {
            let Some(identity) = identity else {
                continue;
            };
            if !account_of.contains_key(&identity) {
                let account = self.account_of(&identity, &listed_keys, accounts).await;
                account_of.insert(Arc::clone(&identity), account);
            }
            if let Some(Some(value)) = account_of.get(&identity) {
                found.insert(reviewer.clone(), value.clone());
            }
        }
        found
    }

    /// The first account whose key belongs to the identity. The identity's document names
    /// candidates; anyone can write any key into their own document, so only a key Mangrove says
    /// is bound to the identity, which takes a signature from that key, counts.
    async fn account_of<T: Clone>(
        &self,
        identity: &str,
        listed_keys: &[(&str, String)],
        accounts: &[(String, T)],
    ) -> Option<T> {
        let listed = self.listed(identity).await?;
        for (key, listed_as) in listed_keys {
            if listed.contains(listed_as) && self.identity(key).await.as_deref() == Some(identity) {
                return accounts
                    .iter()
                    .find(|(account, _)| account == key)
                    .map(|(_, value)| value.clone());
            }
        }
        None
    }

    /// The identity a review key is bound to.
    async fn identity(&self, public_key: &str) -> Option<Arc<str>> {
        // Only a real key is sent on to Mangrove.
        multikey(public_key)?;
        self.identity_of
            .get_or_fetch(public_key.to_owned(), || async {
                let answer = self.get("issuer", public_key).await?;
                Ok((answer["did"].as_str().map(Arc::from), FRESH_FOR))
            })
            .await
            .ok()?
            .0
    }

    /// The keys an identity's document lists, as Multikeys.
    async fn listed(&self, identity: &str) -> Option<Arc<Vec<String>>> {
        self.listed_by
            .get_or_fetch(identity.to_owned(), || async {
                let answer = self.get("identity", identity).await?;
                let keys = answer["document"]["verificationMethod"]
                    .as_array()
                    .map(|methods| methods.iter().filter_map(listed_key).collect())
                    .unwrap_or_default();
                Ok((Arc::new(keys), FRESH_FOR))
            })
            .await
            .ok()
            .map(|(keys, _)| keys)
    }

    async fn get(&self, path: &str, name: &str) -> Result<Value, UpstreamError> {
        let name = url::form_urlencoded::byte_serialize(name.as_bytes())
            .collect::<String>()
            .replace('+', "%20");
        self.upstream
            .get(&format!("{}/{path}/{name}", self.url))
            .send()
            .await?
            .ok()?
            .json()
    }
}

/// A verification method of a DID document as a Multikey, if it is one of the two forms
/// Mangrove reads.
fn listed_key(method: &Value) -> Option<String> {
    if let Some(key) = method["publicKeyMultibase"].as_str() {
        return Some(key.to_owned());
    }
    let jwk = &method["publicKeyJwk"];
    if jwk["crv"].as_str() != Some("P-256") {
        return None;
    }
    let part = |name: &str| URL_SAFE_NO_PAD.decode(jwk[name].as_str()?).ok();
    multikey_of_point(&part("x")?, &part("y")?)
}
