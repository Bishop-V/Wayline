# Wayline accounts

People can have a Wayline account on your server. An account signs in with a username and password, with an OpenStreetMap account, or with both.

## How people sign in

- **Username and password.** Anyone can create an account in **Menu → Account**. Wayline has no email address for the account, so it can't reset a forgotten password; the dialog suggests linking OpenStreetMap as a way back in.
- **OpenStreetMap only.** **Sign in with OpenStreetMap** opens the OpenStreetMap sign-in that editing already uses. If that OpenStreetMap account isn't linked to a Wayline account yet, Wayline makes an OpenStreetMap-only account for it. The browser still gets its OpenStreetMap sign-in, so editing places works straight away.
- **Turning an OpenStreetMap-only account into a full one.** Signed in with OpenStreetMap alone, the Account dialog offers **Add username and password**. It stays the same account, and OpenStreetMap stays linked, so either way in works afterwards.
- **Linking OpenStreetMap to an account.** A username-and-password account can link and unlink OpenStreetMap. If that OpenStreetMap account already had an OpenStreetMap-only Wayline account, the two are merged. An OpenStreetMap account that is already linked to another full account is refused. An OpenStreetMap-only account can't unlink OpenStreetMap, because it would be left with no way in.

People can also change their password (which signs out their other devices), sign out, and delete their account. Signing in to OpenStreetMap from a place page to edit it doesn't change which Wayline account is signed in or what it's linked to.

## How it works

The accounts service is [scripts/accounts.mjs](../scripts/accounts.mjs). It answers `/api/account/*` and keeps everything in one SQLite file, `.data/accounts.db` by default, using Node's built-in `node:sqlite`, so it needs no extra packages.

- **Passwords** are stored as scrypt hashes with a random salt.
- **Sessions** are a random id in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie that lasts 60 days and moves forward while it's used. The server stores only a SHA-256 hash of the id. The cookie has no `Path`, so the browser sends it only to `…/api/account/`, under whatever prefix the site lives at.
- **Requests from other sites** are refused: every change must be sent as JSON, which a form on another site can't do without a preflight that the service never answers.
- **Sign-in attempts** are limited per visitor address (30 in 15 minutes) and per username (10 failures in 15 minutes). New accounts are limited to 20 an hour per address.
- **OpenStreetMap sign-in** still starts in the browser with OAuth 2.0 and PKCE, using the client ID in `config/contributions.json`. `osm-login.html` hands the one-time code to the service, which finishes the sign-in with OpenStreetMap itself, reads the account's id and display name, and passes the OpenStreetMap token back to the browser for editing. The token isn't stored on the server. Because the server finishes the sign-in with Wayline's own client ID, a token issued to another app can't be used to sign in to Wayline.
- **Without the service** (an older server, or `?osm=test`), the Account entry stays hidden and OpenStreetMap sign-in finishes in the browser exactly as before.

What the database holds for each account: its number, username, password hash and creation time; the id and display name of a linked OpenStreetMap account; and hashed session ids with their expiry. No email addresses, OpenStreetMap tokens or passwords.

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

The Rust server has an `accounts` module ([wayline-accounts](../server/crates/wayline-accounts/README.md)) that does the same work on the same file: it opens an existing `.data/accounts.db` as it is, existing passwords and sign-ins keep working, and it answers `/api/account/*` with the same answers, so the web app can't tell the two apart. The limits are the same, counted by a keyed hash of the visitor's address that is kept only in memory.

The Rust module can't finish an OpenStreetMap sign-in yet: it still uses its browser-only adapter until the server has its shared outbound connection. The browser sign-in works for editing but doesn't make a Wayline account. On live sites, `scripts/accounts.mjs` still finishes OpenStreetMap sign-ins for Wayline accounts, so keep the Node service running for now. Moving over, with the steps for [moving a server](migration.md), comes with OpenStreetMap sign-in in the module.
