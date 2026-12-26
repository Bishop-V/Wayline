# wayline-accounts

Wayline accounts: a username and password, an OpenStreetMap sign-in, or both on one account, with web sessions kept in an HttpOnly cookie. Layer 2: depends on `wayline-kit` only. What people see is in [accounts](../../../docs/accounts.md).

The module moved the Node accounts service (once `scripts/accounts.mjs`, now removed) as it was. It uses the same SQLite file, password hashes, cookie, limits and words, so an existing file works unchanged and the web app can't tell the two apart. It finishes OpenStreetMap sign-ins through the shared outbound HTTP client when `osm_client_id` is set. Both the v1 account endpoints and the legacy `/api/account/*` routes are served; device tokens and `/sync` wait for phase 6.

## Endpoints

Mounted under `/api/wayline/v1` through `Module::routes`:

| Path | What it does |
| --- | --- |
| `GET /account` | The signed-in account, or `null` |
| `POST /account` | A new account with a username and password |
| `PATCH /account` | Gives an OpenStreetMap-only account a username and password |
| `DELETE /account` | Deletes the account (password in JSON body if set; empty body allowed for OpenStreetMap-only accounts) |
| `POST /account/sessions` | Sign in with a username and password |
| `DELETE /account/sessions/current` | Sign out of the current browser session |
| `POST /account/password` | A new password; signs out the account's other browsers |
| `POST /account/osm` | Finishes an OpenStreetMap sign-in, or links OpenStreetMap to the signed-in account when the body says `"link": true` |
| `DELETE /account/osm` | Unlinks OpenStreetMap from an account that has a password |
| `PUT /account/picture` | Chooses the account's picture: `letter`, or `osm` to copy the linked OpenStreetMap profile's picture now |
| `GET /account/picture/image` | The account's own picture (PNG), to its owner only |
| `PUT /account/picture/image` | Uploads a picture: PNG, JPEG, WebP or GIF, up to 5 MB, sent as the body with its picture type |
| `GET /account/review-key` | The account's Mangrove review keys: the one that signs new reviews, and older ones kept so their reviews can still be edited or deleted |
| `POST /account/review-key` | Gives the account its first review key; an account that already has one keeps it, and the answer carries that one |
| `PUT /account/review-key` | Makes a key the person brings the one that signs new reviews, keeping the old one |
| `DELETE /account/review-key` | Stops the current key signing new reviews, keeping it |
| `POST /reviewers/pictures` | Which of the reviewers asked about (by public key) are accounts here showing a picture with their reviews: by their current review key, or a key Mangrove binds to the same identity. Signed in, also which are the account's own that way |
| `GET /reviewers/picture?kid=` | That picture, publicly, for an account's current review key or one linked to it on Mangrove |

Answers are JSON (`snake_case`) with `Cache-Control: no-store`. Errors are RFC 9457 problems (`application/problem+json`). Cookies use the configured `cookie_path`, `HttpOnly`, `SameSite=Lax`, and `Secure` when `secure_cookies = true`. Mutating requests reject cross-site `Sec-Fetch-Site` headers and require `application/json` (except `DELETE /account` with an empty body, and a picture upload, which is sent with its picture type). An account's `picture_source` says which picture it shows: `letter`, `osm` or `upload`. Its older `picture` field stays `letter` or `osm`, so an uploaded picture shows there as `letter`.

The server also mounts `Accounts::legacy_routes` at the web app's old paths, through `wayline-server/src/legacy.rs`:

| Path | What it does |
| --- | --- |
| `GET /api/account/me` | The signed-in account, or `null` |
| `POST /api/account/register` | A new account with a username and password |
| `POST /api/account/sign-in`, `POST /api/account/sign-out` | Sign in with a username and password, or sign out |
| `POST /api/account/osm` | Finishes an OpenStreetMap sign-in, or links OpenStreetMap to the signed-in account when the body says `"link": true` |
| `POST /api/account/osm/unlink` | Unlinks OpenStreetMap from an account that has a password |
| `POST /api/account/credentials` | Gives an OpenStreetMap-only account a username and password |
| `POST /api/account/password` | A new password; signs out the account's other browsers |
| `POST /api/account/delete` | Deletes the account |
| `POST /api/account/picture` | Chooses the account's picture, `letter` or `osm` |
| `POST /api/account/picture/upload` | Uploads a picture, sent as the body with its picture type |
| `GET /api/account/review-key` | The account's Mangrove review keys |
| `POST /api/account/review-key` | Gives the account its first review key |
| `POST /api/account/review-key/use` | Makes a key the person brings the one that signs new reviews |
| `POST /api/account/review-key/retire` | Stops the current key signing new reviews |
| `GET /api/account/picture/image` | The account's own picture (PNG), to its owner only |

Answers are JSON with `Cache-Control: no-store` and `X-Wayline-Accounts: 1`, which the web app looks for. Refusals carry `{"error": "words to show"}`, not a problem body. Every `POST` must be sent as `application/json` and not from another site.

## Where things are

- `lib.rs`: the `Accounts` module
- `config.rs`: the `[modules.accounts]` section
- `service.rs`: what each request does, with the Node service's rules and words
- `v1.rs`: the `/api/wayline/v1/account` routes, OpenAPI annotations and session cookie
- `web.rs`: the `/api/account/*` routes, cookie and JSON-only rule
- `store.rs`: the `AccountStore` trait and the records it keeps; `store/sqlite.rs` is `SqliteStore` and `store/migrations.rs` the schema steps
- `password.rs`: scrypt hashes in the Node service's format
- `attempts.rs`: sign-in and sign-up limits
- `osm.rs`: the `OsmServer` trait and its shared-HTTP adapter for OpenStreetMap sign-ins
- `time.rs`: times as JavaScript writes them

## Storage

`SqliteStore` uses the Node service's tables as they are (`accounts`, `osm_links`, `sessions`), with times in milliseconds since 1970. Version 2 adds `accounts.picture`: `NULL` for the account's letter, `osm` or `upload`. Version 3 adds `account_pictures`, one PNG per account that has a picture, deleted with the account. `picture.rs` makes that PNG from whatever came in: decoded within size limits, turned upright, cropped square, at most 256 pixels, written anew, so no metadata survives. The OpenStreetMap picture is copied through the shared HTTP client from the public profile, following redirects only to openstreetmap.org, its picture storage or Gravatar, over HTTPS. It is set in one transaction that checks for the link, so an unlink from another browser can't leave it behind, and linking or unlinking OpenStreetMap drops it. The letter keeps no image. Version 4 adds `review_keys`: each Mangrove review key with the account that holds it (one account per key), whether it signs new reviews (at most one per account), and when it was added, deleted with the account. `review_key.rs` takes a key only if its private and public halves match, with `ring`, since holding the private half is what lets an account claim a reviewer. The file's schema version is SQLite's `user_version`: at start the store applies, in one transaction, each step in `MIGRATIONS` the file hasn't had, and refuses a file made by a newer program. A change to the tables is a new step at the end of that list, never an edit to a released one, and goes in the server's [changelog](../../CHANGELOG.md). Its queries use only SQL that PostgreSQL also accepts, so a PostgreSQL store for a bigger server is another `AccountStore`, not a rewrite. Usernames are compared in lower case. Sessions are stored only as the SHA-256 of the cookie.

## Limits

The same limits as the Node service: 30 failed sign-ins per visitor and 10 per username every 15 minutes, and 20 new accounts per visitor every hour.

- An attempt is counted before the slow password check, and given back if the check never ran or the request succeeded, so guesses sent all at once can't get past the limit.
- IPv6 visitors are counted by their /64 network, since one home or phone usually holds a whole /64.
- The username limit means someone can keep a username's owner from signing in for 15 minutes by guessing wrong ten times. The Node service works the same way; it trades that for slowing down guessing aimed at one account from many addresses.
- Counts live in memory and start again when the server restarts or once a day.

## Depends on

`wayline-kit`, `wayline-model`, axum, utoipa, sqlx (SQLite), scrypt, sha2, subtle, getrandom, base64, futures-util, image (PNG, JPEG, WebP and GIF only), url, serde_json and tokio.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `database` | `.data/accounts.db` | The SQLite file. The Node service's file works as it is. In the container, point it at a mounted folder. |
| `osm_website` | `https://www.openstreetmap.org` | Where OpenStreetMap sign-ins happen |
| `osm_api` | `https://api.openstreetmap.org` | The OpenStreetMap API that says who signed in. Sign-ins on any other OpenStreetMap server are left to the browser. |
| `osm_client_id` | empty | This site's registered OpenStreetMap app. Empty leaves OpenStreetMap sign-in to the browser. |
| `mangrove_url` | `https://api.mangrove.reviews` | Asked which reviewers are linked to an account's review key, sending it public review keys. Empty asks nothing. Calls share the `http` limits' values |
| `cookie_path` | `/` | The public path the site is served under. The sign-in cookie is limited to it; use `/wayline/` when the site is served under that path. |
| `secure_cookies` | `true` | Sends the cookie only over HTTPS. Browsers keep such cookies on `http://localhost` too, so turn it off only for plain HTTP elsewhere. |
| `http` | shared defaults | Timeout, concurrency, circuit-breaker and response-size limits for OpenStreetMap calls, and for Mangrove ones on their own. |

## Tests

`cargo test -p wayline-accounts`. `src/osm.rs` tests the shared-HTTP adapter against a local fake OpenStreetMap service. `tests/web.rs` holds the Node service's own tests, run through `/api/account/*`, and opens a file the Node service made (`tests/fixtures`, described in its README).

## Common changes

- A new way to store accounts: implement `AccountStore`, and pass it to `Service::new`.
- A change to what a request does: change it in `service.rs`, keep the words the web app shows, and add a case to `tests/web.rs`.
