# Place photos: Wikimedia Commons and Panoramax

Place pages have a **Photos** section on the Overview tab. It shows:

- Photos from the offline photo index built by `npm run data:prepare -- --photos`.
- Newer Commons photos of places linked to Wikidata, looked up when the place opens: the Wikidata image (P18), the place's Commons category (P373), and files whose structured data says they depict the place (P180). Photos this browser uploaded appear straight away.
- Street-level pictures from the [Panoramax](https://panoramax.fr/) federation taken within about 30 m and facing the place, with the photographer and licence, linking to the Panoramax viewer. Wayline only reads Panoramax; it does not run an instance or upload to one.
- An **Add photo** button, which works in one of two ways:
  - **On Commons' own upload page**, where the site has no Wikimedia app. This is how every site starts. See [Without a Wikimedia app](#without-a-wikimedia-app).
  - **In Wayline**, once a Wikimedia sign-in app is configured. Contributors sign in with their own Wikimedia account and upload their own photo to Commons under CC BY-SA 4.0.

All lookups are anonymous, send no cookies or referrer, and run only when the Overview is on screen. Set `livePhotos` to `false` or remove `panoramax.api` in [`config/contribute.json`](../config/contribute.json) to turn them off.

## Without a Wikimedia app

While neither the server's `wikimedia_client_id` nor `wikimedia.clientId` is set, **Add photo** says that the photo is uploaded on Wikimedia Commons and shows on the place once Commons and Wikidata link it, then opens Commons' [Upload Wizard](https://commons.wikimedia.org/wiki/Special:UploadWizard) in a new tab. The contributor signs in, chooses the photo and its licence there. Wayline takes no part in the upload.

The link fills in what Commons [takes from a link](https://commons.wikimedia.org/wiki/Commons:Upload_Wizard/Fields_prefilling):

| Field | Value |
| --- | --- |
| `caption` | The place's name |
| `description` | The name and address, and a link to the place's Wikidata item when it has one |
| `categories` | The place's Commons category, when Wikidata has one |

Commons also takes `lat` and `lon`, but reads them as where the camera stood. Wayline only knows where the place is, so it leaves them out.

## What an upload from Wayline contains

- The file, uploaded with the contributor's account through the Commons Action API (`action=upload`), with the summary "Photo of *place*, uploaded with Wayline".
- A file page with `{{Information}}` (description, date taken, `{{own}}`, the contributor as author), `{{Object location}}` at the place's coordinates, a link to the place's Wikidata item, `{{self|cc-by-sa-4.0}}`, and the categories the contributor chose. The place's Commons category is suggested when Wikidata has one. The page links to no other website: Commons can ask a new account to solve a CAPTCHA before it saves a page that adds one, and an upload from Wayline has no way to show it.
- When the place has a Wikidata item, a caption and a "depicts" (P180) statement, so other tools can find the photo. If that step fails the upload still stands.

The dialog explains the Commons rules before sign-in: own photos only, the licence is public and permanent, people, artwork and screens shouldn't be the subject, and location data in the file is published.

## How sign-in works

Wayline uses OAuth 2.0 with PKCE as a **non-confidential client**, so there is no client secret anywhere. The browser goes to Meta-Wiki to approve Wayline, comes back to the site with a one-time code, and swaps it for an access token. The swap goes through this site's Wayline server at `/api/wayline/v1/oauth/wikimedia/token` (see the [context module](../server/crates/wayline-context/README.md)), or the older `/api/wikimedia/oauth2/access_token` route in the [Caddyfile](../config/Caddyfile) and `vite.config.mjs` where that server isn't running yet, only so the browser does not depend on cross-origin access to Wikimedia's token endpoint; the server stores nothing. Uploads then go straight from the browser to Commons, using the Action API's `crossorigin` parameter.

Tokens last four hours and live in the tab's session storage. Wikimedia does not currently issue working refresh tokens to non-confidential clients ([T323855](https://phabricator.wikimedia.org/T323855)), so contributors sign in again after that.

## Registering the sign-in app (owner step)

This needs the maintainer's own Wikimedia account and is done once per site address.

1. Sign in at meta.wikimedia.org and open **Special:OAuthConsumerRegistration/propose/oauth2** (Meta-Wiki → Special pages → OAuth consumer registration → Propose an OAuth 2.0 client).
2. Fill in the form:
   - **Application name:** `Wayline`
   - **Consumer version:** `1.0`
   - **Application description:** for example "Wayline is an open-source map (https://github.com/Bishop-V/Wayline). Place pages let people upload their own photos of a place to Wikimedia Commons with their own account. Wayline stores no user data; the upload goes directly from the browser to Commons."
   - **This consumer is for use only by *you*:** leave unticked.
   - **OAuth "callback" URL:** the site's address exactly, with the trailing slash: `https://phobos-station.uk/wayline/`. OAuth 2 callbacks must match exactly, so a different host or path needs its own registration (or set `redirectUri` to the registered one).
   - **Client is confidential:** **untick**. Wayline runs in the browser and cannot keep a secret.
   - **Allowed OAuth2 grant types:** tick **Authorization code** only.
   - **Applicable project:** `commonswiki`.
   - **Types of grants being requested:** "Request authorization for specific permissions", then tick **Basic rights**, **Upload new files**, and **Edit existing pages** (the last one adds the caption and "depicts" statement to the new file).
   - **Allowed IP ranges:** leave the defaults.
   - Read and accept the developer agreement.
3. Submit. Copy the **client application key** (client ID). Wikimedia also shows a secret; Wayline does not use it.
4. Put the client ID in the Wayline server's settings as `wikimedia_client_id` under `[modules.context]`. The server finishes sign-ins only for that app, and gives the web app it serves the same ID. Where something else serves the web app's files, also put the ID in `config/contribute.json` under `wikimedia.clientId`, or build with `VITE_WIKIMEDIA_CLIENT_ID=<client id> npm run build`.
5. Deploy the build and the updated Caddyfile, then reload Caddy.

Until an OAuth administrator approves the app, only the account that registered it can sign in. That is enough to test the whole flow. Approval usually takes a few days; the [OAuth app guidelines](https://meta.wikimedia.org/wiki/OAuth_app_guidelines) explain what reviewers check, and non-confidential OAuth 2 clients are an accepted case for browser apps.

## Testing

1. Open a place, choose **Add photo**, and sign in with the registering account.
2. Upload a small photo you took, with a clear file name and at least one category.
3. Check the new file page on Commons: description, date, location, licence, categories, caption, and "depicts" when the place has a Wikidata item.
4. Back in Wayline, the photo appears in the place's Photos strip.

If a step fails, the dialog shows Wikimedia's message. A "permission denied" error usually means the account cannot upload to Commons yet.
