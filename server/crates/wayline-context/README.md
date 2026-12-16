# wayline-context

The `context` module: what the map shows around a place that isn't map data. Layer 2: it depends on `wayline-model` and `wayline-kit` only.

## Endpoints

| Endpoint | What it does | Provider |
| --- | --- | --- |
| `GET /api/wayline/v1/weather?lat=&lon=` | The next hour's forecast: temperature and a symbol code such as `partlycloudy_day` | [MET Norway](https://api.met.no/) Locationforecast |
| `GET /api/wayline/v1/air-quality?lat=&lon=` | The current European and US air quality index at up to 64 positions, given as comma-separated lists | [Open-Meteo](https://open-meteo.com/en/docs/air-quality-api) Air Quality API |
| `POST /api/wayline/v1/oauth/wikimedia/token` | Trades a Wikimedia sign-in code (OAuth 2.0 with PKCE) for an access token, for photo uploads to Commons | Wikimedia |

Every answer names this server as its `source` and credits its `provider` with the provider's licence, which apps show beside the data.

## Privacy

- Positions are rounded to a grid of 0.05 degrees (about 5 km) before a provider sees them, and answers are for the grid point. Nearby visitors share a cached answer, so a provider can't follow one person.
- The providers get Wayline's `User-Agent` and nothing of the visitor's: no address, cookies, referrer or browser.
- The token endpoint answers only for this site's own Wikimedia app (`wikimedia_client_id`), so nobody can use the server to finish a sign-in for another app. Without that setting the endpoint is off and answers 404.
- The token endpoint passes on only the OAuth fields, answers with only the token fields, sets no cookies and is never cached. Its form is never logged.

## Caching

- **Weather:** until the time in the provider's `Expires` header, at least a minute and at most six hours (an hour when it gives none).
- **Air quality:** 15 minutes per grid point. A request asks the provider once, for all its grid points that aren't cached.
- Each cache holds at most `cache_entries` grid points; expired entries go first, then those closest to expiring.

Answers carry a `Cache-Control` max-age to match, so Caddy and browsers can cache them too.

## Settings

`[modules.context]`, with the defaults in [`config/wayline.example.toml`](../../config/wayline.example.toml): the three provider addresses (to point at a mirror), `wikimedia_client_id` (the client id the web app is built with), `cache_entries`, and the usual `[modules.context.http]` limits, which apply to each provider separately.

## Where things are

- `lib.rs`: the module, its settings and its part of the OpenAPI description
- `weather.rs`, `air.rs`, `wikimedia.rs`: one endpoint each, with the provider's answer format
- `grid.rs`: rounding positions, and reading coordinates from a query
- `cache.rs`: the in-memory cache
- `tests/`: every endpoint against a fake provider answering with recorded answers from `tests/fixtures/`

## Depends on

`wayline-model`, `wayline-kit`, axum, serde, httpdate (to read `Expires`) and utoipa.
