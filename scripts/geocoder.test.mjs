import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createGeocoder, geocodeQuery, geocoderSettings } from './geocoder.mjs';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test('only the search words, a rounded position, a zoom and a limit go upstream', () => {
  const params = geocodeQuery(new URLSearchParams({ q: '  Harbour   Front ', lat: '49.28567', lon: '-123.11159', zoom: '14.6', limit: '50', key: 'x' }));
  assert.equal(params.toString(), 'q=Harbour+Front&lang=en&lat=49.3&lon=-123.1&zoom=15&limit=10');
  assert.equal(geocodeQuery(new URLSearchParams({ q: 'Riverton', lat: '95', lon: '0' })).toString(), 'q=Riverton&lang=en&limit=8');
  assert.equal(geocodeQuery(new URLSearchParams({ q: ' ' })), undefined);
  assert.equal(geocodeQuery(new URLSearchParams({ q: 'x'.repeat(201) })), undefined);
});

test('the public server is spaced out unless the operator says otherwise, and can be turned off', () => {
  assert.equal(geocoderSettings({}).intervalMs, 1000);
  assert.equal(geocoderSettings({ WAYLINE_GEOCODER: 'http://127.0.0.1:2322/api/' }).intervalMs, 0);
  assert.equal(geocoderSettings({ WAYLINE_GEOCODER_INTERVAL_MS: '250' }).intervalMs, 250);
  assert.equal(geocoderSettings({ WAYLINE_GEOCODER: 'off' }), undefined);
});

function call(handler, url) {
  return new Promise((resolve, reject) => {
    const response = {
      statusCode: 200, headers: {},
      setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
      writeHead(status) { this.statusCode = status; return this; },
      end(body) { resolve({ status: this.statusCode, headers: this.headers, body }); },
    };
    handler({ url, method: 'GET' }, response).catch(reject);
  });
}

test('answers are cached and requests carry Wayline’s own user agent, not the visitor’s headers', async () => {
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), headers: init.headers });
    return new Response('{"features":[]}', { headers: { 'content-type': 'application/json' } });
  };
  const handler = createGeocoder({ endpoint: 'https://geocoder.invalid/api/', intervalMs: 0 });
  const first = await call(handler, '/api/geocode?q=Riverton&lat=10.04&lon=20.04');
  const second = await call(handler, '/api/geocode?q=Riverton&lat=10.01&lon=20.01');
  assert.equal(first.status, 200);
  assert.equal(second.body, '{"features":[]}');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://geocoder.invalid/api/?q=Riverton&lang=en&lat=10.0&lon=20.0&limit=8');
  assert.match(requests[0].headers['User-Agent'], /^Wayline\//);
  assert.equal(Object.keys(requests[0].headers).some((name) => /cookie|forwarded|referer/i.test(name)), false);
});

test('requests to a shared geocoder are spaced out, and a failure is not cached', async () => {
  const times = [];
  let fail = true;
  globalThis.fetch = async () => {
    times.push(Date.now());
    if (fail) { fail = false; return new Response('busy', { status: 503 }); }
    return new Response('{"features":[]}', { headers: { 'content-type': 'application/json' } });
  };
  const handler = createGeocoder({ endpoint: 'https://geocoder.invalid/api/', intervalMs: 120 });
  assert.equal((await call(handler, '/api/geocode?q=one')).status, 503);
  assert.equal((await call(handler, '/api/geocode?q=one')).status, 200);
  assert.equal(times.length, 2);
  assert.ok(times[1] - times[0] >= 110, 'the second request waited its turn');
  assert.equal((await call(handler, '/api/geocode')).status, 400);
});
