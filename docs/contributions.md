# Place contributions

Place pages let people fix what Wayline shows. Every change goes to OpenStreetMap, so it reaches everyone who uses the map, not only Wayline.

## What people see

- **Last checked.** Each place shows when someone last reviewed its details and confirmed they're still right (`check_date`, `check_date:opening_hours` or `survey:date`), as "Last checked". This is a review date, not necessarily an in-person visit. Where no check is recorded, it shows when the place was last edited on OpenStreetMap.
- **Suggest an edit.** Opens a small dialog. People who are signed in to OpenStreetMap can edit the name, other names, opening hours, phone, website and step-free entry. Other names are rows of a kind and a name: Also known as (`alt_name`), Short name (`short_name`), Local nickname (`loc_name`), Official name (`official_name`) and Former name (`old_name`), with several names of one kind joined by semicolons. Place pages list `alt_name`, `short_name` and `loc_name` under About as "Also known as", and search matches them once the catalog is rebuilt. Opening hours use a day-by-day picker with "Open 24 hours", split hours and closing times after midnight, shown in the 12- or 24-hour clock from Wayline's settings. It writes OpenStreetMap's `opening_hours` format, keeps public holiday rules such as `PH off`, and leaves hours untouched unless they change. Hours too detailed for the picker open as text, and places with no hours show "Add opening hours" rather than every day as closed. Everyone can report a problem as a public OpenStreetMap Note. A link opens the full OpenStreetMap editor.
- **One quiet question.** At most one line at the bottom of a business's Overview, and only when something is missing or old:
  1. "Is it still open?" when the newest check or edit is more than `staleAfterDays` old (365 by default).
  2. "Can you get in without steps?" when `wheelchair` is missing.
  3. "Know when it's open?" when `opening_hours` is missing.

  Dismissing or answering hides questions for that place in that browser for good.

## Reporting a wrong turn

The flag beside a step in a route's details, **Report this turn**, opens a form for when the directions are wrong there, such as a left turn that isn't allowed. The person says what's wrong, sees the exact note under it as they type, and sends it. It becomes a public OpenStreetMap Note at the turn, for mappers to review. Once one of them fixes the map, routes change with the server's next map update.

- **What the note holds:** the place of the turn, the instruction Wayline gave, the travel mode and the person's own words. It never holds the route, its start, its destination or the time of the trip.
- **What can be reported:** turns of routes from the street router. The first and last steps have no flag, because a note there would give away the start or the destination.

### While travelling

Guidance has one large **Report this turn** button. One tap saves the turn for after the trip, with nothing to type: the closest one, ahead or behind, also when a new route has replaced the one it was on. A short message names it. "1 saved turn to report" then shows in the directions panel, and opens the saved turns to report or delete, one at a time.

Saved turns stay in that browser, up to 50 of them. Each holds the place, the instruction and the travel mode, with no time and nothing else about the trip. They don't sync with an account.

The form is in [report-turn.ts](../src/report-turn.ts) and the note's text and saved turns are in [turn-reports.ts](../src/turn-reports.ts). Without Notes (`notes: false`) there are no flags and no button.

## Adding a missing place

"Add a missing place" is in the menu and on a dropped pin's card. It is built for people who have never edited OpenStreetMap:

1. **Put the pin on it.** The pin stays in the middle of the map and the person moves the map under it, as in Every Door and Google Maps. "Use this spot" only works when the map is zoomed in close (zoom 17), so the pin lands on the right building.
2. **What is it?** A search box that understands everyday words ("coffee", "teeth", "haircut"), with common kinds of place listed before anything is typed. The list comes from iD's tagging schema, the presets that iD and Go Map!! use, cut down to points of interest by `scripts/build-place-types.mjs`. Nothing that's hard to find has to be forced into a type: "Can't find it? Describe it in a note" sends a Note instead.
3. **A few questions.** The name, up to five plain questions for that kind of place (cuisine, outdoor seating, wifi and so on, all starting at "Not sure"), and for places people visit: opening hours, phone, website and step-free entry. Raw tags are never typed. The person must tick "I've been here and seen it myself".
4. **Is it already on the map?** Wayline downloads what OpenStreetMap has within 60 m of the pin. Places of the same kind, or with a similar name, are listed; choosing one opens it instead of adding a second copy.
5. **Review.** A plain-language summary, the exact tags behind a "Show the OpenStreetMap tags" toggle, gentle name checks (all capitals, a name that is just the kind of place, a web address in the name) and an editable change description such as "Add cafe Moonbeam". Signed-in people save it as one new point in a changeset of its own; everyone else can send it as a public Note.

Each place is added by a person who reviews it one at a time, so these are not automated or mass edits under OpenStreetMap's [Automated Edits code of conduct](https://wiki.openstreetmap.org/wiki/Automated_Edits_code_of_conduct). Changesets carry `created_by=Wayline`, the person's comment and `source=survey`.

**Phone numbers.** People can type a number any normal way, like `(604) 873-7000`, `1 855 326 1314` or `030 1234567`. Every form that saves to OpenStreetMap (Suggest an edit, Add a missing place and the full editor, including its All tags text) saves it the way the [phone key](https://wiki.openstreetmap.org/wiki/Key:phone) asks for the country the place is in, found from its location with `@rapideditor/country-coder`: the full international number starting with `+` and the country code, grouped as that country writes it (`libphonenumber-js`). Hyphens separate the groups where the local OSM convention uses them, as in iD's phone formats: North America (`+1-604-873-7000`), Japan, Korea, Egypt and India. Elsewhere the groups are separated by spaces (`+33 1 23 45 67 89`, `+49 30 1234567`, `+39 06 6988 0000`). Several numbers are joined with `;`, extensions are written ` ext. 123` (`-123` in Germany and Austria, as DIN 5008 asks), and phonewords like `1-800-FLOWERS` are saved as their digits. The box shows the saved form as soon as the person leaves it. Numbers that can't be valid there, such as short numbers like `311` or a local number without its area code, are refused with a message rather than guessed; the full editor lists them under "Fix before saving". Numbers already on OpenStreetMap are left exactly as they are unless someone changes them. This covers `phone`, `contact:phone`, `fax`, `contact:fax`, `mobile` and `contact:mobile`; country-only keys such as `phone:FR` hold national numbers and are left alone.

**Describing a change.** The "Describe your change" box starts empty in every form that saves to OpenStreetMap (Suggest an edit, adding a place, moving a pin and the full editor), and saving waits until the person writes one in their own words. The examples in the empty box are only hints.

Adding places is on for the live map (`addPlaces: true`). Set it to `false` to hide it, or try changes on OpenStreetMap's test server first, as below.

## Moving a place's pin

"Fix where it is on the map" in a place's Suggest an edit dialog uses the same fixed pin. It starts on the place, with a marker left where the place is now, and the card says how far and which way the pin has moved. The confirm step says it in words ("Move Old Bean 31 m north-east"), asks the person to tick that they've seen where it is, and uploads the moved point in a changeset of its own, with the version that was loaded so a clash with someone else's edit is refused.

- Moves under 2 m change nothing.
- Moves over 50 m get a warning that it might be another branch or a place that moved.
- Moves over 500 m, places drawn as outlines (buildings and areas), and people who aren't signed in send a Note at the new spot instead.

Moving is on for the live map (`movePlaces: true`).

## Questions that fit the place

Suggest an edit also asks up to five plain questions that fit the kind of place, the same ones "Add a missing place" asks: a café gets cuisines, outdoor seating, wifi, delivery and dietary options, a bench gets backrest and material. Wayline finds the kind of place from its tags using iD's presets and starts each question from what OpenStreetMap already has. "Not sure" leaves a tag as it is, values that the question doesn't list (such as a rare cuisine) are kept, and only unticking a box removes something. The review lists the changes in words ("Cuisines: Coffee Shop → Coffee Shop, Sandwich"). Below the questions, "Add a detail" offers up to 15 other details that fit the kind of place, from the same presets (a restaurant gets air conditioning, reservations, high chairs and the like); picking one adds its question to the form, and details the place already has show as questions from the start so they can be changed. There is no free box for any tag. Places that serve food or drink also get a Menu field for a link to the menu (`website:menu`).

These questions are on for the live map (`placeQuestions: true`).

## The full map editor

The full editor is **off on the live map** for now (`fullEditor: false`): it can't save there yet, so its menu items are hidden and an `#edit` address just opens the map. Open Wayline with `?osm=test` to use it. Suggest an edit, the place questions, adding a place and moving a pin are not affected.

When it is on:

"Edit the map" in the menu, "Edit the map here" when right-clicking the map, or an address ending in `#edit` (or `#edit=zoom/lat/lon`) opens a full-screen editor for anything on OpenStreetMap, not only places. It is a lighter take on openstreetmap.org's iD editor, written for people who have never edited OpenStreetMap, and it works in any city.

- **Looking around.** The editor has its own map on top of a faded basemap. Roads, paths, buildings, parks and points are drawn from OpenStreetMap's live data, which loads for the part of the map in view once it is zoomed in close (zoom 16). Zoomed out past that, the editor draws none of it, only the basemap and a "Zoom in" prompt. Lines with no type of their own, usually part of an area's outline, are plain grey. To keep the map calm, a line's corners only show while it is hovered or selected, junctions and tagged corners (crossings, traffic signals) only show when zoomed in very close, and points grow as the map zooms in. A red W.I.P. label next to the editor's name says it is still being built. Nothing changes until something is selected. Saves are available only on the OpenStreetMap test server for now (`?osm=test`).
- **Changing what's there.** Clicking any point, line or area opens it in the side panel (the bottom of the screen on a phone), with its kind ("Tertiary Road", "Playground") and the fields that fit it in plain words: the name, then the questions iD asks for that kind, then an "Add more information…" list for the rest. Fields that depend on another tag, like Tunnel name, only show once it is there. Structure picks between bridge, tunnel, embankment, cutting and ford. "Change" picks another kind and keeps the name and other details. "All tags" shows OpenStreetMap's own `key=value` text for people who know it. The panel also says which routes a road is part of and links to the feature's history.
- **Moving and reshaping.** Selected points and corners can be dragged. Each line and area shows a small handle in the middle of each side; dragging it adds a corner there. Lines can be reversed, and split at a corner that's selected.
- **Adding.** Point, Line and Area in the top bar. Lines and areas are drawn one click at a time; a click on an existing road or corner joins to it, and the steps show over the map ("Click the next corner, or click the first corner to finish."). Enter, a double click, or a click on the last point finishes; Backspace takes back the last point; Escape stops. Then the person picks what it is from a search that understands everyday words.
- **Deleting.** Delete removes the selection, after which a message offers Undo.
- **Undo and redo.** Every step can be undone (Ctrl+Z, or Cmd+Z) and redone (Ctrl+Shift+Z or Ctrl+Y), also from the buttons in the top bar.
- **Nothing is lost.** Unsaved edits stay in the browser, so closing the editor or the tab keeps them; reopening offers them back with a way to throw them away.
- **Checking before saving.** Save lists the changes in words ("Added a sidewalk", "Changed Birch Road", "Reshaped 3rd Avenue"), with warnings and problems:
  - problems that stop the save: a new point with no kind, a line or area with too few corners, a line or area with no kind;
  - warnings: very small features, a new road that doesn't join any other road, roads that cross without sharing a point (unless one is a bridge or tunnel or on another layer), a name that is only the kind of thing, and deleting something with a name.

  Selecting a change or a warning shows it on the map. A suggested change description is filled in and can be edited; "I saw these in person" adds `source=survey`. On the test server, signed-in people save all of it in one changeset of their own, with `created_by=Wayline editor`.

If someone else changed the same feature in the meantime, OpenStreetMap refuses the save and the editor says so, keeping the edits. As with adding places, every save is one person's own reviewed edit, so these are not automated edits.

The kinds of feature and their fields come from iD's tagging schema: 1,661 kinds and 522 fields, built into `src/editor-presets.json` by `node scripts/build-editor-presets.mjs` after updating `@openstreetmap/id-tagging-schema`. They load only when the editor opens (about 120 KB compressed). The editor draws its own map, so it needs WebGL.

With `?osm=test` it is always on, whatever `fullEditor` says.

## Trying edits on the test server

Opening Wayline with `?osm=test` sends every OpenStreetMap request in that browser to the development server at `https://master.apis.dev.openstreetmap.org`, where edits are thrown away, and turns on the features still being tried there. A banner in the editor says so. `?osm=live` switches that browser back.

The test server has its own accounts and applications:

1. Create an account at `https://master.apis.dev.openstreetmap.org` (it is separate from openstreetmap.org).
2. Register an OAuth 2 application there exactly as in the steps below, with the same redirect URIs.
3. Put its client ID in `testClientId` in [config/contributions.json](../config/contributions.json), or set `VITE_OSM_TEST_CLIENT_ID`.

`addPlaces`, `movePlaces`, `placeQuestions` and `fullEditor` turn each feature on or off for everyone; rebuild after changing them.

## Where answers go

| Answer | Signed in | Not signed in |
| --- | --- | --- |
| Still open: yes | Sets `check_date` to today, after a confirm line | Thanks only, with an offer to sign in |
| Still open: no | Public Note under their name | Anonymous public Note |
| Step-free entry | Sets `wheelchair`, only if it is still empty | Anonymous public Note |
| Edit dialog | Shows the exact changes, then uploads them | Note form instead |

Closures always become Notes, never automatic deletions, so a local mapper decides what changed. Edits are reviewed by the person before upload, use a changeset of their own with `created_by=Wayline` and a comment, and are sent with the feature version that was loaded, so OpenStreetMap rejects the upload if someone changed the place in between. Wayline asks people to add what they know firsthand or what the place itself publishes, such as its own website or signs, and never to copy from other maps or directories such as Google Maps, whose data OpenStreetMap can't use.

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
6. Copy the **Client ID** into `clientId` in [config/contributions.json](../config/contributions.json), or set `VITE_OSM_CLIENT_ID` when building. Where `wayline` serves the web app, put it in the server's settings as `osm_client_id` instead, with no build: see [Register your apps](../server/RUNNING.md#register-your-apps). The client ID is public; never put a client secret in the app.
7. Rebuild with `npm run build`, unless the ID is in the server's settings. "Sign in with OpenStreetMap" appears once the client ID is set.

To test against OpenStreetMap's development server, register an application at `https://master.apis.dev.openstreetmap.org` and set `osmWebsite` and `osmApi` to that address (or `VITE_OSM_WEBSITE` and `VITE_OSM_API`).

## Settings

[config/contributions.json](../config/contributions.json):

- `enabled`: turns all contribution features on or off.
- `notes`: allows Notes, including anonymous ones from people who are not signed in.
- `osmWebsite`, `osmApi`: the OpenStreetMap server to use.
- `clientId`: the OAuth 2 client ID. Empty keeps sign-in hidden.
- `staleAfterDays`: when to ask whether a place is still open.
- `addPlaces`: shows "Add a missing place" on the live map. On.
- `movePlaces`: shows "Fix where it is on the map" on the live map. On.
- `placeQuestions`: adds questions that fit the kind of place to Suggest an edit. On.
- `fullEditor`: shows "Edit the map" in the menu and on right-click, which opens the full map editor. Off: saving is available only on the test server for now.
- `testWebsite`, `testApi`, `testClientId`: the test server used with `?osm=test`.

## Data

`npm run data:prepare -- --pois` rebuilds the place catalog with `checkDate` and `lastEdited` for each place. Until the catalog is rebuilt, places have no dates, so no "last checked" line or "still open" question appears for them; the other questions still do.

Sign-in tokens stay in the browser's local storage and are sent only to the OpenStreetMap server. Signing out revokes the token.

Code: [OpenStreetMap API and sign-in](../src/osm-api.ts), [place page contributions](../src/contribute.ts), [adding a place](../src/place-editor.ts), [kinds of place](../src/place-types.ts), [the full map editor](../src/editor/editor.ts) with its [data and undo](../src/editor/osm-graph.ts), [edit steps](../src/editor/actions.ts), [map](../src/editor/editor-map.ts), [checks](../src/editor/validate.ts) and [upload](../src/editor/osm-change.ts), [sign-in return page](../osm-login.html).
