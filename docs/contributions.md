# Place contributions

Place pages let people fix what Wayline shows. Every change goes to OpenStreetMap, so it reaches everyone who uses the map, not only Wayline.

## What people see

- **Last checked.** Each place shows when someone last confirmed it in person (`check_date`, `check_date:opening_hours` or `survey:date`). Where no check is recorded, it shows when the place was last edited on OpenStreetMap.
- **Suggest an edit.** Opens a small dialog. People who are signed in to OpenStreetMap can edit the name, opening hours, phone, website and step-free entry. Opening hours use a day-by-day picker with "Open 24 hours", split hours and closing times after midnight, shown in the 12- or 24-hour clock from Wayline's settings. It writes OpenStreetMap's `opening_hours` format, keeps public holiday rules such as `PH off`, and leaves hours untouched unless they change. Hours too detailed for the picker open as text. Everyone can report a problem as a public OpenStreetMap Note. A link opens the full OpenStreetMap editor.
- **One quiet question.** At most one line at the bottom of a business's Overview, and only when something is missing or old:
  1. "Is it still open?" when the newest check or edit is more than `staleAfterDays` old (365 by default).
  2. "Can you get in without steps?" when `wheelchair` is missing.
  3. "Know when it's open?" when `opening_hours` is missing.

  Dismissing or answering hides questions for that place in that browser for good.

## Where answers go

| Answer | Signed in | Not signed in |
| --- | --- | --- |
| Still open: yes | Sets `check_date` to today, after a confirm line | Thanks only, with an offer to sign in |
| Still open: no | Public Note under their name | Anonymous public Note |
| Step-free entry | Sets `wheelchair`, only if it is still empty | Anonymous public Note |
| Edit dialog | Shows the exact changes, then uploads them | Note form instead |

Closures always become Notes, never automatic deletions, so a local mapper decides what changed. Edits are reviewed by the person before upload, use a changeset of their own with `created_by=Wayline` and a comment, add `source=survey` when they tick that they checked in person, and are sent with the feature version that was loaded, so OpenStreetMap rejects the upload if someone changed the place in between. Wayline asks people to add only what they have seen in person and never to copy from other maps or websites.

## Setting up OpenStreetMap sign-in

Notes and "last checked" work without any setup. Editing needs an OAuth 2 application registered with OpenStreetMap by the person who runs the server:

1. Sign in at openstreetmap.org and open **My Account → OAuth 2 applications → Register new application** (`https://www.openstreetmap.org/oauth2/applications/new`).
2. Name: `Wayline` (or your server's name).
3. Redirect URIs, one per line. Each must be the exact address of `osm-login.html` next to Wayline's `index.html`:
   - `https://phobos-station.uk/wayline/osm-login.html`
   - `http://127.0.0.1:5173/osm-login.html` for `npm run dev`
   - `http://127.0.0.1:4173/osm-login.html` for `npm run preview`
4. Leave **Confidential application** unticked. Wayline runs in the browser and uses PKCE, so there is no client secret.
5. Permissions: **Read user preferences** (`read_prefs`), **Modify the map** (`write_api`) and **Modify notes** (`write_notes`).
6. Copy the **Client ID** into `clientId` in [config/contributions.json](../config/contributions.json), or set `VITE_OSM_CLIENT_ID` when building. The client ID is public; never put a client secret in the app.
7. Rebuild with `npm run build`. "Sign in with OpenStreetMap" appears once the client ID is set.

To test against OpenStreetMap's development server, register an application at `https://master.apis.dev.openstreetmap.org` and set `osmWebsite` and `osmApi` to that address (or `VITE_OSM_WEBSITE` and `VITE_OSM_API`).

## Settings

[config/contributions.json](../config/contributions.json):

- `enabled`: turns all contribution features on or off.
- `notes`: allows Notes, including anonymous ones from people who are not signed in.
- `osmWebsite`, `osmApi`: the OpenStreetMap server to use.
- `clientId`: the OAuth 2 client ID. Empty keeps sign-in hidden.
- `staleAfterDays`: when to ask whether a place is still open.

## Data

`npm run data:prepare -- --pois` rebuilds the place catalog with `checkDate` and `lastEdited` for each place. Until the catalog is rebuilt, places have no dates, so no "last checked" line or "still open" question appears for them; the other questions still do.

Sign-in tokens stay in the browser's local storage and are sent only to the OpenStreetMap server. Signing out revokes the token.

Code: [OpenStreetMap API and sign-in](../src/osm-api.ts), [place page contributions](../src/contribute.ts), [sign-in return page](../osm-login.html).
