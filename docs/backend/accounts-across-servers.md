# Accounts across Wayline servers

How a person's account works when there are many Wayline servers: who they are, where they sign in, how other servers know them, and where their saved places live. [Building the federated system](federation.md) left this open; this page fills it in. What people see on today's single server is in [Accounts](../accounts.md).

**Status: proposed, December 2026.** The parts marked **Decided** are settled in this proposal. The parts marked **Proposed** are the suggested answer and wait for review. [Open questions](#open-questions) lists what still needs a choice.

## Contents

- [In short](#in-short)
- [The Wayline address](#the-wayline-address)
- [Home servers](#home-servers)
- [Signing in to other servers](#signing-in-to-other-servers)
- [Saved places and lists](#saved-places-and-lists)
- [Reviews](#reviews)
- [The fediverse](#the-fediverse)
- [How it fits what's built](#how-it-fits-whats-built)
- [Build order](#build-order)
- [Options weighed](#options-weighed)
- [Open questions](#open-questions)

## In short

- **A person is a Wayline address**, like `sam@maps.example.org`: a name and the domain of their home server, the same shape as an email, Matrix or Mastodon address. **Decided.**
- **Only home servers hold accounts.** People sign in there with a password or OpenStreetMap. **Decided.** Signing in with a fediverse account is a possible idea, not a planned step.
- **Other servers never hold accounts.** A server that needs a sign-in checks a short-lived signed pass from the person's home server. Public servers need nothing. **Decided** in outline; the pass format is **Proposed**.
- **Saved places belong to the person's list, not to the servers the places came from.** The list lives on the device, with a private synced copy on the home server. Other servers never see it. With the default key, the home server's operator could read it; private sync closes that. **Decided.**
- **Private from other servers and the public by default.** Saved places, lists and history are never public and never reach other servers unless the person shares them. With the default key, the home server's operator can read them; private sync keeps them from the operator too. **Decided.**
- **The home server holds the key for synced lists by default**, so a new device just works after sign-in. People can turn on private sync, where only their devices can read the list. **Decided.**
- **One Mangrove reviewer per account.** Wayline makes one review key for each account and keeps it with the synced data, so every device writes reviews as the same reviewer. The reviewer name is the name set in account settings, or the username. People can link a Mangrove key they already have. **Decided.**
- **Servers stay light.** A home server is today's accounts module plus a few small endpoints. A server that only checks passes needs no database for it. **Decided.**

## The Wayline address

**Decided.** An address has two parts: a username, then `@`, then the domain of the home server. The username follows today's rules: 3 to 32 plain letters (a to z), numbers, dots, dashes or underscores, starting with a letter or number, compared in lower case and unique on that server. Every one of those characters is allowed as-is in a WebFinger `acct:` address, so today's usernames need no change. The domain is the server's id from its [server document](federation.md#what-a-server-tells-others), which is normally its own domain.

### Finding the home server

Apps find the home server from the part after the `@`, with [WebFinger](https://www.rfc-editor.org/rfc/rfc7033) (RFC 7033), as Mastodon does:

```
GET https://maps.example.org/.well-known/webfinger?resource=acct:sam@maps.example.org
```

The answer is a small JSON document that names the account and links to:

- the home server's [server document](federation.md#what-a-server-tells-others) at `/.well-known/wayline-server`, and
- the sign-in issuer, with OpenID Connect's standard link type (`http://openid.net/specs/connect/1.0/issuer`), so the sign-in steps below can be found without anything Wayline-specific.

WebFinger answers only for accounts that exist and gives nothing else about them: no display name, no OpenStreetMap link, no saved places. That lets anyone check whether a username exists on a server, as with email and Mastodon. This is accepted, because the address is meant to be shared, and the answer is rate limited per visitor like sign-in attempts so nobody can list a server's accounts quickly. Each account can turn its WebFinger answer off in the Account dialog, and an operator can turn WebFinger off for the whole server; sign-in then needs the full address typed in, which it does anyway.

### What the person types

- **Nothing, usually.** The app remembers the address after the first sign-in, so later sign-ins and other servers use it without asking.
- **On a new device**, when nothing is remembered, the app asks one question: "What's your Wayline address?" Then it sends the person to their home server to sign in.
- **With OpenStreetMap**, a new device could skip even that question, if [open question 2](#open-questions) is answered yes. After the first sign-in, the app keeps the home address in the person's OpenStreetMap user preferences (under a key such as `wayline:home`), which only that person's own OpenStreetMap sign-in can read. On a new device, "Sign in with OpenStreetMap" reads it and goes to the right home server. Writing preferences needs the `write_prefs` permission, which the app doesn't ask for today ([open question](#open-questions)).

### Existing accounts

The accounts on a server today become addresses with no change: a username `sam` on `maps.example.org` is `sam@maps.example.org`. Accounts that only have OpenStreetMap have no username yet, so they need one before they have an address ([open question](#open-questions)).

## Home servers

**Decided.** A home server is any Wayline server with the `accounts` module switched on. It is the only kind of server that stores accounts, passwords, sessions and synced lists. Everything else stays as it is: a campus overlay or a transit agency's server doesn't run accounts.

Ways to sign in at a home server:

| Way | Status |
| --- | --- |
| Username and password | Built, as today |
| OpenStreetMap | Built in the Node service; the Rust module finishes it once the server has its shared outbound connection |
| A fediverse account (Mastodon and others) | Not planned; a possible idea (see [the fediverse](#the-fediverse)) |

A home server keeps every rule [Accounts](../accounts.md) already describes: no email addresses, passwords as scrypt hashes, sessions stored only as hashes, the same sign-in limits, and no OpenStreetMap tokens kept on the server. Native apps get device tokens, as [the API](api.md#authentication) already plans.

## Signing in to other servers

**Decided:** other servers only check a pass from the home server. **Proposed:** the pass follows OpenID Connect, so standard libraries and tools work with it.

A server whose document says `access: sign-in` (a campus's private floor plans, for example) needs to know who someone is, but has no accounts of its own. The steps:

1. The app, or the server's own page, asks the person's home server for a pass to that server. On the web this is a redirect to the home server; native apps ask with their device token, so there is no browser step.
2. The first time, the home server asks the person: "Let `campus.example.edu` know you're `sam@maps.example.org`?" After a yes, later passes for that server need no question.
3. The home server signs a pass: an OpenID Connect ID token naming the address, the server it is for (`aud`), and an expiry of a few minutes.
4. The other server checks the pass, then gives the person its own session cookie or token, as it decides. The checks:
   - **The issuer belongs to the address.** The server looks up the address with WebFinger itself and accepts the pass only if its issuer (`iss`) is the issuer that lookup names. Without this, any home server could sign a pass for someone else's address.
   - **The signature** matches a key in that issuer's published key set.
   - **The pass is for this server** (`aud` is its own client id) and not expired.
   - **The pass answers this sign-in.** On the web, the `state` and `nonce` the server sent with the redirect come back unchanged, so a pass can't be replayed into another sign-in.

   Checking servers cache each issuer's key set for as long as its `Cache-Control` says, at most a day, and fetch it again when a pass names a key they don't have, so a home server can rotate its key without passes failing.

What keeps this light:

- **No registration between servers.** A server's client id is the address of its own server document, as in OAuth's [client ID metadata documents](https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/), so a home server needs no list of servers it knows. That document lists the server's redirect addresses, and the home server sends a pass only to a redirect address that matches one of them exactly, so nobody else can catch it.
- **Safe fetching.** Home servers fetch client documents, and checking servers fetch WebFinger answers and key sets, through the shared outbound client with the same guards: HTTPS only, no private or local network addresses, and limits on size and time.
- **The checking side needs no accounts.** Checking a pass is a signature check and two comparisons. It lives in `wayline-kit`, shared by every module, so a server that only checks passes doesn't switch on `accounts`.
- **Who may come in** is a setting on the checking server: anyone with a valid pass, addresses on listed home servers (`*@staff.example.edu`), or listed addresses.
- **Passes are short-lived** because they can't be revoked once issued. They are a different thing from the home server's own sessions and device tokens, which stay revocable at once as [the API](api.md#authentication) says. A person who signs out everywhere, or revokes a server, gets no new passes. The session the other server gave in exchange outlives the pass and ends by that server's own rules, so someone removed at their home server, or from the server's allowed list, can keep access there until that session expires. So servers with `access: sign-in` keep those sessions to a day at most and then ask for a new pass (**Proposed** as a rule `wayline check` enforces).
- **Public servers need nothing.** Most servers (search, routing, transit, live data) never ask who anyone is.

## Saved places and lists

**Decided:** saved places belong to the person's list, the list lives on the device with a private synced copy on the home server, and it is private from other servers and the public by default.

### What an entry holds

A saved place is the person's own record, not a pointer that breaks when a server goes away:

| Field | What it holds |
| --- | --- |
| `place` | The place's id: an OpenStreetMap id where there is one, otherwise the source server's own id (`campus.example.edu:room-101`) |
| `source` | The server the place came from, as in every answer's [`source`](api.md#rules-every-endpoint-follows) |
| `name`, `location` | A copy of the name and position when it was saved, so the list still shows it when the source server is offline or gone |
| `note`, `lists`, `saved_at` | The person's own note, the lists it is on, and when it was saved |

Opening a saved place asks its source server for fresh details. If that server can't answer, the app shows the saved copy and says it may be out of date.

### Where it lives

- **On the device first.** Saving, listing and showing saved places on the map work with no account and no network.
- **A private copy on the home server**, through the `/sync/changes` endpoints in [the API](api.md#endpoints), so a new device gets the lists back. Recents and history sync only if the person turns that on, as the API already says.
- **Never on other servers.** A campus or region server sees a request for one place's details, the same as anyone browsing, and never learns that the place is saved.

### What the web app keeps today

The web app already keeps lists on the device, in browser storage under `wayline:saved-lists` ([saved-lists.ts](../../src/saved-lists.ts)), so sync only has to carry what is there. Each list has an `id`, a `name`, a `description`, an `icon` (one of Wayline's drawn icons or one emoji), a `color`, whether it is `shown` on the map, and its `entries` in the person's own order. Each entry holds the place as it was saved (id, name, position, kind and any OpenStreetMap reference), `savedAt`, and an optional `note`. The four starter lists carry a `starter` name so a new device can match them up rather than make a second Favourites.

For the home server to keep a private copy, the accounts module needs per-account storage for these lists and their order, carried as encrypted changes through `/sync/changes`, with the list's order and the entries' order surviving a merge between two devices. Built: signed in on a server with accounts, the web app sends each list and each saved place as its own encrypted item, carrying its position, so two devices that edited different places both keep their edits and the order survives. A change a device made since its last sync wins over the server's; otherwise the newest change wins. A list removed on one device takes its places with it. Signed out, or on a server without accounts, the lists stay in the one browser, and the Saved panel says which.

### Who holds the key

**Decided:** the home server holds the key by default, and private sync with a passkey is a setting people can turn on. The sync PIN and split key are kept below as the alternatives weighed. The sync format is the same either way: changes are encrypted on the device before they leave it, as [decentralising](decentralising.md#7-people-keep-their-own-data-encrypted) recommends before sync is built. What differs is who holds the key.

| Option | How it works | Signing in on a new device | If something is lost |
| --- | --- | --- | --- |
| **Home server holds the key** (the default) | The home server keeps each account's key and hands it to the person's signed-in devices | Sign in, and the lists are there | Nothing extra to lose. The home server's operator could read the lists, as with most services today |
| **Private sync with a passkey** (a setting people turn on) | The key comes from the person's passkey (WebAuthn's PRF extension), so the home server only ever stores encrypted changes | Sign in with the same passkey, which passkey managers already sync between devices | Lose every passkey and every signed-in device, and the lists are gone |
| Sync PIN (not chosen) | The key is made from a PIN or phrase the person picks | Sign in, then type the PIN | A forgotten PIN loses the lists. A short PIN is easy to guess for anyone holding the encrypted copy, so it would need to be long |
| Split key (not chosen) | Half the key on the home server, half on the device or in a recovery code | Sign in, then use another device or the recovery code | Lose both the devices and the code, and the lists are gone |

The home server holding the key, with private sync as a switch, keeps the first sign-in as seamless as possible while leaving a fully private path. Because the format doesn't change, moving between options later is re-encrypting with a new key, not a migration.

As built, private sync keeps a random key rather than using the passkey's secret as the key itself: each passkey's PRF secret encrypts a copy of the key, which the home server stores but can't open. That lets a second passkey, such as one in another passkey manager, unlock the same lists, and lets turning private sync off hand the same key back without sending the lists again ([accounts](../accounts.md)).

## Reviews

**Decided:** one Mangrove reviewer per account, the same on every device. Reviews stay on [Mangrove](https://mangrove.reviews/), public and signed, as they are today; the account only decides which key signs them.

### The review key

A Mangrove reviewer is a signing key: an ECDSA P-256 key pair, kept as a JSON Web Key. Every review is signed with it, and Mangrove groups reviews by its public key, so the same key means the same reviewer.

- **Wayline makes the key** the first time the person writes a review while signed in, with WebCrypto on the device, the same way Mangrove's own library does.
- **It is kept with the synced data** on the home server, encrypted like the saved places. With the default key, the home server's operator could read it, and anyone holding the key can sign reviews as the person, so the operator could post reviews in their name. With private sync, only the person's devices can read it. The review settings say this, as they do for the public name.
- **Each device signs on the device.** A new device gets the key with the rest of the synced data after sign-in, signs reviews itself and sends them straight to Mangrove, as the web app does today. The home server stores the key but never signs with it.
- **Without an account**, the app keeps a key on the device, as Mangrove's other apps do. Signing in for the first time offers to keep that key for the account, so reviews already written stay with the person. If the account already has a review key, for example when a second device wrote reviews before signing in, the account's key stays the one that signs new reviews, and the device's key is kept with the account as an old key, so its reviews can still be edited or deleted.

### The reviewer name

Mangrove has no accounts, so the name shown with a review travels inside each review as its `nickname`.

- **The default is the username**, the name part of the Wayline address, without the server.
- **A name set in account settings replaces it.** That is a new, optional field on the account; a person who sets nothing keeps the username.
- **A change of name applies to new reviews.** Reviews already sent keep the name they were sent with, because each one is signed as written.

The reviewer name is public, like the review. The settings field says so.

### Linking an existing Mangrove reviewer

People who already review on Mangrove keep that history by linking it in account settings. Mangrove reviewers come in three kinds, so there are three ways in:

- **A key file.** A reviewer key saved as JSON in Mangrove's format: a P-256 private key in JWK form, marked `"metadata": "Mangrove private key"`, the file MapComplete imports. The person picks the file, Wayline checks it is that kind of key, and it becomes the account's review key.
- **A MapComplete reviewer.** MapComplete keeps its review key in the person's OpenStreetMap preferences, under `mangroveidentity`, which Wayline can already read with the `read_prefs` permission it asks for. When an account linked to OpenStreetMap has one, account settings offers to use it, and uses it only if the person says yes.
- **A Mangrove identity.** People who log in to Mangrove's signer, with OpenStreetMap, Bluesky or a passkey, have a Mangrove identity whose keys the signer keeps and never hands out. Wayline keeps its own key and adds it to that identity: the person approves it on the signer's account page, and Wayline signs Mangrove's identity claim. Mangrove then counts reviews from both keys as one reviewer. **Built** in the web app ([mangrove-link.ts](../../src/mangrove-link.ts)): the signer's page takes the key in its address (`#add_key=`), but only sends people back to apps registered with it, so the person pastes their identity once, and no server has to register. The server stores nothing about the link; the web app asks Mangrove which identity the key belongs to.

With a key file or a MapComplete key, every device writes as that reviewer from then on, and Mangrove shows old and new reviews together. Reviews written with Wayline's own key before the link stay under that key, so Wayline keeps the old key with the account and the person can still edit or delete them.

Account settings can also **export the key** as a file in the same format, so the person can take their reviewer to another Mangrove app or another home server.

### Changing the reviewer

**Decided:** an account has no Mangrove reviewer until its first review, which makes one, and the person can change it at any time in account settings: to a key file, to their MapComplete reviewer, or back to none, so that the next review makes a new one.

- **Before a change** the settings say what happens and offer to download the current key first.
- **After a change** the old reviewer's reviews stay on Mangrove, signed as they were, with the name they were written with. They no longer count as this person's: anyone else sees them as an ordinary Mangrove review, with its name linking to that reviewer's page on Mangrove and nothing that leads to the Wayline account.
- **The old key is kept privately** with the account, so the person can still edit or delete those reviews from Wayline. Nobody else can see that it was theirs.
- **One account per key.** Only one account on a server can hold a key, current or old, and bringing one means sending its private half, which proves the person holds it.

In the web app today, every reviewer's name links to their page on Mangrove. When reviews by Wayline accounts show the account's picture, only the account's current key counts.

A key is a secret, so Wayline only takes one from a file the person picks or from their own OpenStreetMap preferences after they agree, never from a form field or a link.

## The fediverse

**Decided:** optional, and later. An `activitypub` module could be switched on at a home server. The account's address then doubles as a fediverse identity (WebFinger is already there), so public things the person chooses to share, such as a review or a public list, could be posted to their followers. Saved places and lists stay private and are never posted unless the person shares them.

**Not planned:** signing in to a Wayline home server with an existing fediverse account is a possible idea, not part of the roadmap. If it were ever built, it would work like OpenStreetMap sign-in: the home server would finish an OAuth sign-in with the person's fediverse server and link it to a Wayline account.

## How it fits what's built

- **The Rust `accounts` module** ([wayline-accounts](../../server/crates/wayline-accounts/README.md)) already holds usernames, passwords, OpenStreetMap links and sessions in the same SQLite file as the Node service. The address needs no new column: it is the username and the server's id. New pieces are tables for device tokens and sync changes, the WebFinger endpoint, and the OpenID Connect endpoints for passes (discovery, authorization, token and key set). They stay in SQL that PostgreSQL also accepts.
- **The signing key** for passes is the server key that `wayline key` makes for [signed server documents](federation.md#build-order), so a home server has one key to look after.
- **The Node accounts service** keeps running on the live site, unchanged, until the Rust module finishes OpenStreetMap sign-ins. Addresses, passes and sync come only in the Rust module.
- **The server document** keeps `access` as it is. A home server would add one field saying it holds accounts and where its issuer is; adding a field doesn't break v1.
- **CORS** already plans a separate origin list for endpoints that need a sign-in; the pass endpoints use it.

## Build order

| Step | What | Where in the port |
| --- | --- | --- |
| 1 | OpenStreetMap sign-in in the Rust module, the v1 account endpoints and device tokens; the Node service stops | Phases 1 and 6 |
| 2 | Addresses: the WebFinger endpoint, the address shown in the Account dialog, and usernames for OpenStreetMap-only accounts | After step 1 |
| 3 | Saved places and lists on the device, with the entry format above | Web app, any time |
| 4 | Encrypted sync on the home server, with the key held by the home server and private passkey sync as a setting | Phase 6 |
| 5 | Passes for other servers: issuing on home servers, checking in `wayline-kit`, and the sign-in step for private overlays | With the first server that needs a sign-in |
| 6 | The review key in the synced data, the reviewer name setting, linking an existing Mangrove reviewer, and key export | With step 4 |
| 7 | The `activitypub` module (fediverse sign-in is not planned) | Later |

## Options weighed

| Option | Why not chosen, or why chosen |
| --- | --- |
| **A Wayline address with WebFinger** (chosen) | Familiar from email and Mastodon, private by default, needs no central directory, and fits a small server: one more endpoint on the accounts module |
| One account on Wayline's own server, used everywhere | Simple, but every community server would depend on one operator, which is what federation is meant to avoid |
| A separate account on every server | No design needed, but people would sign up again at each campus or city server, which is far from seamless |
| AT Protocol (Bluesky) | Records are public by default, which rules it out for saved places, and its identities rely on a central directory. Running a personal data server is also heavier than a Wayline server should be |
| Solid | Personal data stores fit the idea, but the servers and the protocol are heavy for small hosts, and few people already have one |
| Nostr | Identities are keys the person must keep safe, events are public by default and private data needs extra encryption, and relays add another service to run |
| Device-to-device sync only | Very private, but a new device can only get the lists from an old one that is still around, and nothing lets other servers know who someone is |
| remoteStorage | Covers storing the lists, but not signing in to other servers, and few people have a remoteStorage provider |

## Open questions

1. **Names for OpenStreetMap-only accounts.** Proposed: ask for a username the first time the person opens the Account dialog after addresses arrive, suggested from their OpenStreetMap display name.
2. **Remembering the address in OpenStreetMap.** It saves typing the address once on a new device, but means asking every person for OpenStreetMap's `write_prefs` permission as well as today's `read_prefs`, `write_api` and `write_notes`. Proposed: leave it out by default, since typing the address once already works, and add it only if people ask.
3. **Moving to another home server.** Not designed yet. A likely shape: export the account and lists, import them on the new server, and have the old server's WebFinger answer point to the new address for a while.
4. **Who a sign-in-only server lets in by default.** Proposed: nobody until its operator lists home servers or addresses, so a private overlay is never open by mistake.
5. **Which app a review names.** Mangrove's library adds the web address of the page that wrote a review as its `client_id`, so each review would show which home server the person uses. Proposed: send one shared Wayline address as the `client_id` from every server, so reviews show they came from Wayline without naming the server.
6. **Reviews posted to the fediverse.** When the `activitypub` module comes, whether a review shared to followers is posted as the person or as their home server is still to be decided.
