# Wayline accounts

People can have a Wayline account on your server. An account signs in with a username and password, with an OpenStreetMap account, or with both.

## How people sign in

- **Username and password.** Anyone can create an account from **Sign in** at the top right of the map. Wayline has no email address for the account, so it can't reset a forgotten password; the dialog suggests linking OpenStreetMap as a way back in.
- **OpenStreetMap only.** **Sign in with OpenStreetMap** opens the OpenStreetMap sign-in that editing already uses. If that OpenStreetMap account isn't linked to a Wayline account yet, Wayline makes an OpenStreetMap-only account for it. The browser still gets its OpenStreetMap sign-in, so editing places works straight away.
- **Turning an OpenStreetMap-only account into a full one.** Signed in with OpenStreetMap alone, the Account dialog offers **Add username and password**. It stays the same account, and OpenStreetMap stays linked, so either way in works afterwards.
- **Linking OpenStreetMap to an account.** A username-and-password account can link and unlink OpenStreetMap. If that OpenStreetMap account already had an OpenStreetMap-only Wayline account, the two are merged. An OpenStreetMap account that is already linked to another full account is refused. An OpenStreetMap-only account can't unlink OpenStreetMap, because it would be left with no way in.

Once signed in, the account's picture takes the place of **Sign in** at the top right. It opens the account menu: the picture with a pencil to change it, the name, **Manage your account** and **Sign out**. **Manage your account** opens the account settings: the picture, the linked OpenStreetMap account (with the OpenStreetMap logo, its name linking to that person's profile on openstreetmap.org), the password, and deleting the account.

- **Pictures.** An account shows the first letter of its name on a colour until the person picks a picture in the account settings: **Upload a picture** (PNG, JPEG, WebP or GIF, up to 5 MB), or **Use your OpenStreetMap picture**, which copies the picture on their linked OpenStreetMap profile at that moment. Either way the server keeps only its own copy: turned upright, cropped square, at most 256 pixels, saved as PNG, with nothing from the original file's metadata (camera, place, time). It is served only to the account's owner, and the browser loads it only from this server, until the person writes a review in Wayline (or brings a Mangrove reviewer in the settings), both of which say so first. From then on it shows with their reviews, through `/api/wayline/v1/reviewers/picture`, for the account's current reviewer only: reviews from a reviewer they stopped using show no picture. **Remove picture** goes back to the letter and deletes the copy, and so does unlinking OpenStreetMap when the picture came from there. Deleting the account deletes it too.

- **Reviews.** Signed in, **Write a review** on a place's Reviews tab takes a star rating and optional text and posts it to Mangrove, publicly, under the account's username (or its OpenStreetMap name). The form says so before it's posted. The person's own reviews show **Edit** and **Delete**. Signed out, the button opens **Sign in**. A server without accounts keeps the link to write the review on Mangrove's site. The account settings have a **Reviews** section: a link to the person's reviews on Mangrove, **Use a Mangrove key file** (or **Use another Mangrove key**) to bring a reviewer they already have, **Use your MapComplete reviewer** when the browser is signed in to the linked OpenStreetMap account (read from their OpenStreetMap preferences only when they press it), **Download your key**, and **Stop using this key**. Changing the reviewer keeps the old key with the account, so its reviews can still be edited or deleted, but they no longer count as the person's.

People can also change their password (which signs out their other devices), sign out, and delete their account. Signing in to OpenStreetMap from a place page to edit it doesn't change which Wayline account is signed in or what it's linked to.

## How it works

The accounts service is [scripts/accounts.mjs](../scripts/accounts.mjs). It answers `/api/account/*` and keeps everything in one SQLite file, `.data/accounts.db` by default, using Node's built-in `node:sqlite`, so it needs no extra packages.

- **Passwords** are stored as scrypt hashes with a random salt.
- **Sessions** are a random id in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie that lasts 60 days and moves forward while it's used. The server stores only a SHA-256 hash of the id. The cookie has no `Path`, so the browser sends it only to `…/api/account/`, under whatever prefix the site lives at.
- **Requests from other sites** are refused: every change must be sent as JSON, which a form on another site can't do without a preflight that the service never answers.
- **Sign-in attempts** are limited per visitor address (30 in 15 minutes) and per username (10 failures in 15 minutes). New accounts are limited to 20 an hour per address.
- **OpenStreetMap sign-in** still starts in the browser with OAuth 2.0 and PKCE, using the client ID in `config/contributions.json`. `osm-login.html` hands the one-time code to the service, which finishes the sign-in with OpenStreetMap itself, reads the account's id and display name, and passes the OpenStreetMap token back to the browser for editing. The token isn't stored on the server. Because the server finishes the sign-in with Wayline's own client ID, a token issued to another app can't be used to sign in to Wayline.
- **Without the service** (an older server, or `?osm=test`), the **Sign in** button stays hidden and OpenStreetMap sign-in finishes in the browser exactly as before.

What the database holds for each account: its number, username, password hash and creation time; its picture, if it has one (the server's small PNG copy, and whether it was uploaded or copied from OpenStreetMap); the id and display name of a linked OpenStreetMap account; its Mangrove review keys, if it has written a review; and hashed session ids with their expiry. No email addresses, OpenStreetMap tokens or passwords.

A review key is the signing key behind a person's reviews on [Mangrove](https://mangrove.reviews/), where Wayline's reviews live: Mangrove groups reviews by it, so one key per account means one reviewer on every device. The browser makes it with the account's first review and signs every review itself; the server keeps it so the account's other signed-in browsers get the same one, and never signs with it. Only one account on a server can hold a key. Whoever runs the server can read the stored keys, and with a key could post reviews in that person's name, so the review settings say so. Deleting the account deletes its keys.

## Running it

`npm run dev` and `npm start` include the service, using `.data/accounts.db`. On a server that serves `dist` with Caddy, run it beside MOTIS:

```sh
npm run accounts
```

It listens on `127.0.0.1:8099` and needs **Node.js 22.13 or newer**. The [Caddyfile](../config/Caddyfile) forwards `/api/account/*` to it and keeps the visitor's address from a public web server in front (`trusted_proxies`), so the sign-in limits count each visitor separately.

| Setting | Default | What it does |
| --- | --- | --- |
| `WAYLINE_ACCOUNTS_DB` | `.data/accounts.db` | Where the SQLite file lives. Back it up with the rest of `.data`. |
| `WAYLINE_ACCOUNTS_PORT` | `8099` | The port on `127.0.0.1`. |
| `WAYLINE_INSECURE_COOKIES` | unset | Set to `1` only for a site served over plain `http` on an address other than `localhost`. |
| `VITE_OSM_CLIENT_ID`, `VITE_OSM_WEBSITE`, `VITE_OSM_API` | from `config/contributions.json` | The same OpenStreetMap settings the app is built with. |

No new OpenStreetMap registration is needed: the service uses the app already registered for editing, with the same redirect address.

Node prints a one-line `ExperimentalWarning` about SQLite when the service starts. It's expected.

## In the Rust server

The Rust server has an `accounts` module ([wayline-accounts](../server/crates/wayline-accounts/README.md)) that does the same work on the same file: it opens an existing `.data/accounts.db` as it is, existing passwords and sign-ins keep working, and it answers both the web app's `/api/account/*` paths and the versioned `/api/wayline/v1/account` endpoints. The limits are the same, counted by a keyed hash of the visitor's address that is kept only in memory.

Review keys need the Rust server too: the Node service doesn't answer `/api/account/review-key`. Pictures need the Rust server: the Node service doesn't answer `/api/account/picture`, so there every account shows its letter and the settings show no picture choice. Copying the OpenStreetMap picture needs the server to reach `api.openstreetmap.org` (and, for the picture itself, openstreetmap.org's picture storage or Gravatar).

With `osm_client_id` set to the same registered app as the web build, the Rust server finishes OpenStreetMap sign-ins through its shared outbound HTTP client and creates or links the Wayline account. If it is empty, the browser still signs in for editing, but no Wayline account is created. See the [server migration steps](migration.md#accounts-in-the-rust-server) before switching `/api/account/*` from Node.
