const endpoint = 'https://api.met.no/weatherapi/locationforecast/2.0/compact';
const cache = new Map();

export function weatherForecast(server) {
  server.middlewares.use(async (request, response, next) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname !== '/api/weather' || request.method !== 'GET') { next(); return; }
    const coordinate = (key, max) => {
      const text = url.searchParams.get(key);
      const value = text?.trim() ? Number(text) : NaN;
      return Math.abs(value) <= max ? (Math.round(value * 20) / 20).toFixed(2) : undefined;
    };
    const lat = coordinate('lat', 90);
    const lon = coordinate('lon', 180);
    if (lat === undefined || lon === undefined) { response.writeHead(400).end(); return; }
    const key = new URLSearchParams({ lat, lon }).toString();
    let forecast = cache.get(key);
    if (!forecast || forecast.expires <= Date.now()) {
      forecast = { expires: Infinity, data: undefined };
      const entry = forecast;
      entry.data = fetch(endpoint + '?' + key, {
        headers: { 'User-Agent': 'Wayline/1.0 https://github.com/Bishop-V/Wayline', Accept: 'application/json' },
        signal: AbortSignal.timeout(6500),
      }).then(async (result) => {
        if (!result.ok) throw new Error('Weather unavailable');
        const body = await result.text();
        const expires = Date.parse(result.headers.get('expires') ?? '');
        entry.expires = Math.max(Date.now() + 60_000, Number.isFinite(expires) ? expires : Date.now() + 10_800_000);
        return body;
      });
      cache.set(key, entry);
      if (cache.size > 100) cache.delete(cache.keys().next().value);
    }
    try {
      const body = await forecast.data;
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.setHeader('Cache-Control', 'public, max-age=' + Math.max(0, Math.floor((forecast.expires - Date.now()) / 1000)));
      response.end(body);
    } catch {
      if (cache.get(key) === forecast) cache.delete(key);
      response.writeHead(503).end();
    }
  });
}
