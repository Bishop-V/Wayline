# Wayline accounts

People can have a Wayline account on your server. An account signs in with a username and password, with an OpenStreetMap account, or with both.

## How people sign in

- **Username and password.** Anyone can create an account from **Sign in** at the top right of the map. Wayline has no email address for the account, so it can't reset a forgotten password; the dialog suggests linking OpenStreetMap as a way back in.
- **OpenStreetMap only.** **Sign in with OpenStreetMap** opens the OpenStreetMap sign-in that editing already uses. If that OpenStreetMap account isn't linked to a Wayline account yet, Wayline makes an OpenStreetMap-only account for it. The browser still gets its OpenStreetMap sign-in, so editing places works straight away.
- **Turning an OpenStreetMap-only account into a full one.** Signed in with OpenStreetMap alone, **Sign-in and security** in the account settings offers **Add username and password**. It stays the same account, and OpenStreetMap stays linked, so either way in works afterwards.
- **Linking OpenStreetMap to an account.** A username-and-password account can connect and disconnect OpenStreetMap under **Connected accounts** in the account settings. If that OpenStreetMap account already had an OpenStreetMap-only Wayline account, the two are merged. An OpenStreetMap account that is already linked to another full account is refused. An OpenStreetMap-only account can't unlink OpenStreetMap, because it would be left with no way in.

Once signed in, the account's picture takes the place of **Sign in** at the top right. It opens the account menu: the picture with a pencil to change it, the name, **Account settings** and **Sign out**.

**Account settings** opens a page that fills the window, with a list of sections. On a wide screen the open section sits beside the list; on a phone the list comes first. Each section has an address of its own, so it can be linked, and the browser's Back button steps out of it to the map:

| Section | Address | What it holds |
| --- | --- | --- |
| Profile | `#account=profile` | The name and picture |
| Connected accounts | `#account=connections` | OpenStreetMap (its details link to that person's profile on openstreetmap.org), Mangrove for reviews, and Wikimedia for photos where the site has a Wikimedia app |
| Sign-in and security | `#account=security` | The password, and deleting the account, which sits last and apart |

Every row says what it is, how it stands ("Connected as …") and has one button, which opens the rest. Signed out, these addresses ask the person to sign in first.

- **Pictures.** An account shows the first letter of its name on a colour until the person picks a picture under **Profile**: **Upload a picture** (PNG, JPEG, WebP or GIF, up to 5 MB), or **Use your OpenStreetMap picture**, which copies the picture on their linked OpenStreetMap profile at that moment. Either way the server keeps only its own copy: turned upright, cropped square, at most 256 pixels, saved as PNG, with nothing from the original file's metadata (camera, place, time). It is served only to the account's owner, and the browser loads it only from this server, until the person writes a review in Wayline (or brings a Mangrove reviewer in the settings), both of which say so first. From then on it shows with their reviews, through `/api/wayline/v1/reviewers/picture`, for the account's current reviewer only: reviews from a reviewer they stopped using show no picture. **Remove picture** goes back to the letter and deletes the copy, and so does disconnecting OpenStreetMap when the picture came from there. Deleting the account deletes it too.

- **Reviews.** Signed in, **Write a review** on a place's Reviews tab takes a star rating and optional text and posts it to Mangrove, publicly, under the account's username (or its OpenStreetMap name). The form says so before it's posted. The person's own reviews show **Edit** and **Delete**. Signed out, the button opens **Sign in**. A server without accounts keeps the link to write the review on Mangrove's site. **Mangrove** under **Connected accounts** has a link to the person's reviews on Mangrove, **Use a Mangrove key file** (or **Use another Mangrove key**) to bring a reviewer they already have, **Use your MapComplete reviewer** when the browser is signed in to the linked OpenStreetMap account (read from their OpenStreetMap preferences only when they press it), **Download your key**, and **Stop using this key**. Changing the reviewer keeps the old key with the account, so its reviews can still be edited or deleted, but they no longer count as the person's.

Under **Sign-in and security**, people can change their password (which signs out their other devices) or delete their account. Signing in to OpenStreetMap from a place page to edit it doesn't change which Wayline account is signed in or what it's linked to.

## How it works

Accounts are the Wayline server's `accounts` module ([wayline-accounts](../server/crates/wayline-accounts/README.md)). It answers `/api/account/*` for the web app and `/api/wayline/v1/account` for other apps, and keeps everything in one SQLite file, `.data/accounts.db` by default.

- **Passwords** are stored as scrypt hashes with a random salt.
- **Sessions** are a random id in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie that lasts 60 days and moves forward while it's used. The server stores only a SHA-256 hash of the id. The cookie has no `Path`, so the browser sends it only to `…/api/account/`, under whatever prefix the site lives at.
- **Phones and other apps** sign in with a device token instead of a cookie: they send a `device_name` with the sign-in (password or OpenStreetMap) to `/api/wayline/v1/account`, get a random token back once, and send it as `Authorization: Bearer` from then on. The server stores only a SHA-256 hash of it, with the device's name. It lasts a year and moves forward while it's used. `GET /api/wayline/v1/account/devices` lists the account's devices and `DELETE /api/wayline/v1/account/devices/{id}` signs one out at once; changing the password signs out every device but the one that changed it. A browser's cookie value isn't accepted as a token.
- **Synced saved places and lists** are encrypted on the device before they're sent. Each list and each saved place is one item, encrypted with AES-256-GCM and named with an id the device derives from the key, so the server can't tell which list or place an item is. `GET /api/wayline/v1/account/sync-key` gives a signed-in device the account's key, made the first time any device asks. `POST /api/wayline/v1/sync/changes` stores changes, each at the next point in the account's change log, and the newest change to an item wins; `GET /api/wayline/v1/sync/changes?since=` returns the items changed after a point, a removed item with no data. An account holds at most 20,000 items. The server keeps the key, so its operator could read the lists, as the [accounts design](backend/accounts-across-servers.md#who-holds-the-key) decides for the default; private sync with a passkey, where only the person's devices hold the key, is the setting still to come. In the web app, signing in starts syncing the Saved panel's lists, which then say they're on the person's signed-in devices instead of only on this device; signing out stops it and leaves the lists in the browser.
- **Requests from other sites** are refused: every change must be sent as JSON, which a form on another site can't do without a preflight that the service never answers.
- **Sign-in attempts** are limited per visitor address (30 in 15 minutes) and per username (10 failures in 15 minutes). New accounts are limited to 20 an hour per address.
- **OpenStreetMap sign-in** still starts in the browser with OAuth 2.0 and PKCE, using the client ID in `config/contributions.json`. `osm-login.html` hands the one-time code to the service, which finishes the sign-in with OpenStreetMap itself, reads the account's id and display name, and passes the OpenStreetMap token back to the browser for editing. The token isn't stored on the server. Because the server finishes the sign-in with Wayline's own client ID, a token issued to another app can't be used to sign in to Wayline.
- **Without the accounts module** (a server with it switched off, or `?osm=test`), the **Sign in** button stays hidden and OpenStreetMap sign-in finishes in the browser exactly as before.

What the database holds for each account: its number, username, password hash and creation time; its picture, if it has one (the server's small PNG copy, and whether it was uploaded or copied from OpenStreetMap); the id and display name of a linked OpenStreetMap account; its Mangrove review keys, if it has written a review; and hashed session ids with their expiry, plus the name of each device that signed in with a token, the sync key, and the encrypted synced items with their place in the change log. No email addresses, OpenStreetMap tokens or passwords.

A review key is the signing key behind a person's reviews on [Mangrove](https://mangrove.reviews/), where Wayline's reviews live: Mangrove groups reviews by it, so one key per account means one reviewer on every device. The browser makes it with the account's first review and signs every review itself; the server keeps it so the account's other signed-in browsers get the same one, and never signs with it. Only one account on a server can hold a key. Whoever runs the server can read the stored keys, and with a key could post reviews in that person's name, so the review settings say so. Deleting the account deletes its keys.

## Running it

Switch on the server's `accounts` module in `wayline.toml`; [its README](../server/crates/wayline-accounts/README.md) lists the settings. `npm run dev` and `npm run preview` send `/api/account/*` to the Wayline server at `WAYLINE_SERVER` (`http://127.0.0.1:8100` by default), so run `wayline serve` beside them to sign in while developing.

It opens an accounts file made by the older Node accounts service as it is, so existing passwords and sign-ins keep working. The limits are the same, counted by a keyed hash of the visitor's address that is kept only in memory.

Copying the OpenStreetMap picture needs the server to reach `api.openstreetmap.org` (and, for the picture itself, openstreetmap.org's picture storage or Gravatar).

With `osm_client_id` set to the same registered app as the web build, the server finishes OpenStreetMap sign-ins through its shared outbound HTTP client and creates or links the Wayline account. If it is empty, the browser still signs in for editing, but no Wayline account is created.
