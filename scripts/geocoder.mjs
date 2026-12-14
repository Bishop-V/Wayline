// /api/geocode: finds places by name anywhere, for searches beyond the configured region's own place index.
// It forwards to a Photon-compatible geocoder (https://github.com/komoot/photon). The default is Photon's public
// server, which asks for a reasonable number of requests, so this endpoint sends at most one request a second,
// caches answers, rounds the map position it passes on, and never forwards the visitor's address or headers.
// Set WAYLINE_GEOCODER to a self-hosted Photon's /api/ address (and WAYLINE_GEOCODER_INTERVAL_MS=0 if it can take
// more), or to "off" to turn the endpoint off.

const publicPhoton = 'https://photon.komoot.io/api/';
const userAgent = 'Wayline/1.0 https://github.com/Bishop-V/Wayline';
const cacheLimit = 500;
const cacheMs = 6 * 3_600_000;
const maxWaiting = 4;

export function geocoderSettings(env = process.env) {
  const configured = env.WAYLINE_GEOCODER?.trim();
  if (configured === 'off') return undefined;
  const endpoint = configured || publicPhoton;
  const interval = Number(env.WAYLINE_GEOCODER_INTERVAL_MS);
  return {
    endpoint,
    // Photon's public server is shared by everyone, so space requests out unless the operator says otherwise.
    intervalMs: Number.isFinite(interval) && interval >= 0 ? interval : endpoint === publicPhoton ? 1000 : 0,
  };
}

/** The upstream query for a request, or undefined when the request isn't a valid search. Exported for tests. */
export function geocodeQuery(searchParams) {
  const q = searchParams.get('q')?.replace(/\s+/g, ' ').trim();
  if (!q || q.length > 200) return;
  const params = new URLSearchParams({ q, lang: 'en' });
  const number = (key, max) => {
    const text = searchParams.get(key);
    const value = text?.trim() ? Number(text) : NaN;
    return Number.isFinite(value) && Math.abs(value) <= max ? value : undefined;
  };
  const lat = number('lat', 90);
  const lon = number('lon', 180);
  // A tenth of a degree (about 11 km) is plenty to prefer nearby places, and keeps the visitor's exact view private.
  if (lat !== undefined && lon !== undefined) {
    params.set('lat', lat.toFixed(1));
    params.set('lon', lon.toFixed(1));
    const zoom = number('zoom', 22);
    if (zoom !== undefined) params.set('zoom', String(Math.max(0, Math.min(18, Math.round(zoom)))));
  }
  const limit = number('limit', 50);
  params.set('limit', String(limit === undefined ? 8 : Math.max(1, Math.min(10, Math.round(limit)))));
  return params;
}

export function createGeocoder(settings = geocoderSettings()) {
  const cache = new Map();
  let next = 0;
  let waiting = 0;

  async function slot() {
    if (!settings.intervalMs) return;
    if (waiting >= maxWaiting) throw Object.assign(new Error('Busy'), { status: 429 });
    waiting += 1;
    try {
      const wait = Math.max(0, next - Date.now());
      next = Math.max(Date.now(), next) + settings.intervalMs;
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    } finally {
      waiting -= 1;
    }
  }

  function lookup(params) {
    const key = params.toString();
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) {
      cache.delete(key);
      cache.set(key, cached);
      return cached.body;
    }
    const entry = { expires: Infinity, body: undefined };
    entry.body = slot().then(() => fetch(settings.endpoint + '?' + key, {
      headers: { 'User-Agent': userAgent, Accept: 'application/json' },
      signal: AbortSignal.timeout(6500),
    })).then(async (result) => {
      if (!result.ok || !result.headers.get('content-type')?.includes('json')) {
        throw Object.assign(new Error('Geocoder unavailable'), { status: result.status === 429 ? 429 : 503 });
      }
      const body = await result.text();
      entry.expires = Date.now() + cacheMs;
      return body;
    }).catch((error) => {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    });
    cache.set(key, entry);
    if (cache.size > cacheLimit) cache.delete(cache.keys().next().value);
    return entry.body;
  }

  return async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const params = geocodeQuery(url.searchParams);
    if (!params) { response.writeHead(400).end(); return; }
    try {
      const body = await lookup(params);
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.setHeader('Cache-Control', 'public, max-age=3600');
      response.end(body);
    } catch (error) {
      response.writeHead(error?.status === 429 ? 429 : 503, { 'Cache-Control': 'no-store' }).end();
    }
  };
}

/** Vite dev and preview middleware for /api/geocode. */
export function geocoderRoute(server) {
  const settings = geocoderSettings();
  const handler = settings && createGeocoder(settings);
  server.middlewares.use((request, response, next) => {
    const path = request.url?.split('?')[0];
    if (path !== '/api/geocode' || request.method !== 'GET') { next(); return; }
    if (!handler) { response.writeHead(404).end(); return; }
    handler(request, response).catch(next);
  });
}
