// Sends transit trip plans to the local MOTIS server, to Transitous, or to both.
// Street-only plans always stay on the local MOTIS server.
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const sources = ['local', 'hybrid', 'transitous'];
const hour = 60 * 60_000;

export function transitSettings(env = process.env) {
  const source = (env.WAYLINE_TRANSIT || 'local').trim().toLowerCase();
  if (!sources.includes(source)) throw new Error('WAYLINE_TRANSIT must be one of: ' + sources.join(', ') + '.');
  const number = (value, fallback) => {
    const parsed = Number(value ?? fallback);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  };
  const contact = env.WAYLINE_CONTACT || 'https://github.com/Bishop-V/Wayline';
  return {
    source,
    motis: (env.MOTIS_ORIGIN || 'http://127.0.0.1:8097').replace(/\/$/, ''),
    transitous: (env.TRANSITOUS_ORIGIN || 'https://api.transitous.org').replace(/\/$/, ''),
    // Transitous asks to be contacted before going above 720 trip plans a day.
    dailyLimit: number(env.TRANSITOUS_DAILY_LIMIT, 700),
    clientLimit: number(env.TRANSITOUS_CLIENT_LIMIT, 30),
    userAgent: `Wayline/${env.WAYLINE_VERSION || 'dev'} (+${contact})`,
  };
}

function isTransitPlan(params) {
  return Boolean(params.get('transitModes')) && !params.get('directModes');
}

function cacheKey(params) {
  const sorted = new URLSearchParams([...params].sort(([a], [b]) => a.localeCompare(b)));
  // "Leave now" trips share a result for one minute.
  if (!params.has('time')) sorted.set('minute', String(Math.floor(Date.now() / 60_000)));
  return sorted.toString();
}

export function clientAddress(request) {
  const remote = request.socket?.remoteAddress ?? '';
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  const forwarded = request.headers['x-forwarded-for'];
  if (loopback && typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
  return remote;
}

export function createTransitGateway(settings = transitSettings(), fetchImpl = globalThis.fetch) {
  const cache = new Map();
  const clients = new Map();
  let day = '';
  let used = 0;
  let inFlight = 0;

  async function upstream(origin, params, headers, timeout) {
    const response = await fetchImpl(origin + '/api/v6/plan?' + params.toString(), {
      headers: { Accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(timeout),
    });
    const body = await response.text();
    const json = response.headers.get('content-type')?.includes('application/json');
    return { status: response.status, body, json };
  }

  const local = (params) => upstream(settings.motis, params, {}, 20_000);

  function budget(address) {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) {
      day = today;
      used = 0;
    }
    if (used >= settings.dailyLimit) return 'Transitous trip planning has reached its daily limit on this server.';
    const now = Date.now();
    const client = clients.get(address);
    if (!client || now - client.start >= hour) clients.set(address, { start: now, count: 0 });
    else if (client.count >= settings.clientLimit) return 'Too many transit trip requests. Try again later.';
    if (inFlight >= 4) return 'Transit trip planning is busy. Try again in a moment.';
  }

  async function transitous(params, address) {
    const key = cacheKey(params);
    const cached = cache.get(key);
    if (cached && cached.expires > Date.now()) return cached.result;
    const refusal = budget(address);
    if (refusal) return { status: 429, body: JSON.stringify({ error: refusal }), json: true, refused: true };
    used++;
    clients.get(address).count++;
    inFlight++;
    const result = upstream(settings.transitous, params, { 'User-Agent': settings.userAgent }, 20_000)
      .finally(() => { inFlight--; });
    const ttl = params.has('time') ? 10 * 60_000 : 60_000;
    cache.set(key, { expires: Date.now() + ttl, result });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    result.then((value) => { if (value.status !== 200) cache.delete(key); }, () => cache.delete(key));
    return result;
  }

  const hasTrips = (result) => {
    if (result?.status !== 200 || !result.json) return false;
    try {
      return JSON.parse(result.body).itineraries?.length > 0;
    } catch {
      return false;
    }
  };

  async function plan(params, address) {
    let nearby;
    let remote;
    if (settings.source !== 'transitous') {
      nearby = await local(params).catch(() => undefined);
      if (hasTrips(nearby) || (settings.source === 'local' && nearby)) return { ...nearby, from: 'local' };
    }
    if (settings.source !== 'local') remote = await transitous(params, address).catch(() => undefined);
    if (remote?.status === 200 && remote.json) return { ...remote, from: 'transitous' };
    // Prefer the local answer, even an empty one, when Transitous can't help.
    if (nearby?.status === 200 && nearby.json && !remote?.refused) return { ...nearby, from: 'local' };
    if (remote) return { ...remote, from: 'transitous' };
    if (nearby) return { ...nearby, from: 'local' };
    return { status: 503, body: JSON.stringify({ error: 'Transit trip planning is unavailable.' }), json: true, from: 'local' };
  }

  return async function transitGateway(request, response, next) {
    const url = new URL(request.url ?? '/', 'http://wayline.invalid');
    if (request.method !== 'GET' || !url.pathname.endsWith('/api/v6/plan')) {
      next?.();
      if (!next) { response.statusCode = 404; response.end(); }
      return;
    }
    const params = url.searchParams;
    const result = isTransitPlan(params) ? await plan(params, clientAddress(request))
      : { ...await local(params).catch(() => ({ status: 503, body: '{}', json: true })), from: 'local' };
    response.statusCode = result.status;
    response.setHeader('Content-Type', result.json ? 'application/json' : 'text/plain');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Wayline-Transit-Source', result.from);
    response.end(result.body);
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const settings = transitSettings();
  const port = Number(process.env.TRANSIT_GATEWAY_PORT || 8098);
  const gateway = createTransitGateway(settings);
  createServer((request, response) => {
    gateway(request, response).catch(() => {
      if (!response.headersSent) response.statusCode = 502;
      response.end();
    });
  }).listen(port, '127.0.0.1', () => {
    console.log(`Transit gateway (${settings.source}) on http://127.0.0.1:${port}`);
  });
}
