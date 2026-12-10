import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTransitGateway, transitSettings } from './transit-gateway.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const trip = { duration: 600, startTime: '2026-12-10T20:00:00Z', endTime: '2026-12-10T20:10:00Z', legs: [] };

function fakeFetch({ local, transitous }) {
  const calls = [];
  const fetch = async (url, init) => {
    const remote = url.startsWith('https://transitous.test');
    calls.push({ remote, url, agent: init.headers['User-Agent'] });
    const answer = remote ? transitous : local;
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer() : json(answer);
  };
  return { fetch, calls };
}

function settings(env = {}) {
  return transitSettings({ TRANSITOUS_ORIGIN: 'https://transitous.test', WAYLINE_TRANSIT: 'hybrid', ...env });
}

async function call(gateway, query, address = '203.0.113.5') {
  const headers = new Map();
  const response = {
    statusCode: 0, body: '',
    setHeader: (name, value) => headers.set(name.toLowerCase(), value),
    end(body) { this.body = body; },
  };
  await gateway({ method: 'GET', url: '/api/v6/plan?' + query, headers: {}, socket: { remoteAddress: address } }, response);
  return { status: response.statusCode, source: headers.get('x-wayline-transit-source'), body: response.body };
}

const transit = 'fromPlace=1,2&toPlace=3,4&transitModes=TRANSIT&directModes=';

test('hybrid keeps trips the local server can plan', async () => {
  const { fetch, calls } = fakeFetch({ local: { itineraries: [trip], direct: [] }, transitous: { itineraries: [trip] } });
  const result = await call(createTransitGateway(settings(), fetch), transit);
  assert.equal(result.source, 'local');
  assert.equal(calls.filter((c) => c.remote).length, 0);
});

test('hybrid asks Transitous when the local server finds nothing, and caches it', async () => {
  const { fetch, calls } = fakeFetch({ local: { itineraries: [], direct: [] }, transitous: { itineraries: [trip], direct: [] } });
  const gateway = createTransitGateway(settings({ WAYLINE_CONTACT: 'mailto:maps@example.org' }), fetch);
  const first = await call(gateway, transit);
  const second = await call(gateway, transit);
  assert.equal(first.source, 'transitous');
  assert.equal(second.source, 'transitous');
  const remote = calls.filter((c) => c.remote);
  assert.equal(remote.length, 1);
  assert.match(remote[0].agent, /^Wayline\/\S+ \(\+mailto:maps@example\.org\)$/);
});

test('street routes never go to Transitous', async () => {
  const { fetch, calls } = fakeFetch({ local: { itineraries: [], direct: [trip] }, transitous: { itineraries: [trip] } });
  const result = await call(createTransitGateway(settings({ WAYLINE_TRANSIT: 'transitous' }), fetch),
    'fromPlace=1,2&toPlace=3,4&transitModes=&directModes=WALK');
  assert.equal(result.source, 'local');
  assert.equal(calls.filter((c) => c.remote).length, 0);
});

test('local mode never contacts Transitous', async () => {
  const { fetch, calls } = fakeFetch({ local: { itineraries: [], direct: [] }, transitous: { itineraries: [trip] } });
  const result = await call(createTransitGateway(settings({ WAYLINE_TRANSIT: 'local' }), fetch), transit);
  assert.equal(result.status, 200);
  assert.equal(calls.filter((c) => c.remote).length, 0);
});

test('the daily limit falls back to the local answer and then refuses', async () => {
  const { fetch, calls } = fakeFetch({ local: new Error('offline'), transitous: { itineraries: [trip] } });
  const gateway = createTransitGateway(settings({ TRANSITOUS_DAILY_LIMIT: '2' }), fetch);
  assert.equal((await call(gateway, transit + '&time=2026-12-10T20:00:00Z')).status, 200);
  assert.equal((await call(gateway, transit + '&time=2026-12-10T21:00:00Z')).status, 200);
  const refused = await call(gateway, transit + '&time=2026-12-10T22:00:00Z');
  assert.equal(refused.status, 429);
  assert.match(JSON.parse(refused.body).error, /daily limit/);
  assert.equal(calls.filter((c) => c.remote).length, 2);
});

test('each client has its own hourly limit', async () => {
  const { fetch } = fakeFetch({ local: { itineraries: [], direct: [] }, transitous: { itineraries: [trip] } });
  const gateway = createTransitGateway(settings({ TRANSITOUS_CLIENT_LIMIT: '1' }), fetch);
  assert.equal((await call(gateway, transit + '&time=a', '198.51.100.1')).source, 'transitous');
  const limited = await call(gateway, transit + '&time=b', '198.51.100.1');
  assert.equal(limited.status, 429);
  assert.match(JSON.parse(limited.body).error, /Too many/);
  assert.equal((await call(gateway, transit + '&time=b', '198.51.100.2')).source, 'transitous');
});

test('a Transitous failure returns the local answer', async () => {
  const { fetch } = fakeFetch({ local: { itineraries: [], direct: [] }, transitous: () => json({}, 500) });
  const result = await call(createTransitGateway(settings(), fetch), transit);
  assert.equal(result.status, 200);
  assert.equal(result.source, 'local');
});

test('transit stays local unless a source is chosen', () => {
  assert.equal(transitSettings({}).source, 'local');
});

test('an unknown source setting is rejected', () => {
  assert.throws(() => transitSettings({ WAYLINE_TRANSIT: 'google' }), /WAYLINE_TRANSIT/);
});
