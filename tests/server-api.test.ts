import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getJson, ServerProblem, ServerUnreachable, serverDocument, serverMeta, serverSearchSuggest } from '../src/server-api.ts';

const document = {
  id: 'maps.example.org',
  name: 'Example maps',
  operator: 'Example',
  contact: 'maps@example.org',
  kind: 'region',
  modules: [],
  api: ['v1'],
  access: { kind: 'public' },
  privacy: { follows_wayline_rules: true },
};

function answering(status: number, body: unknown, seen: string[] = [], init: RequestInit[] = []): typeof fetch {
  return async (input, options) => {
    seen.push(String(input));
    init.push(options ?? {});
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
}

test('reads meta from the server root without cookies', async () => {
  const seen: string[] = [];
  const init: RequestInit[] = [];
  const meta = { server_version: '0.1.0', api_versions: ['v1'], modules: [], release: null, limits: { requests_per_minute: 600, body_limit_bytes: 262144, request_timeout_ms: 10000 }, server: document };
  const answer = await serverMeta('https://maps.example.org/wayline', { fetch: answering(200, meta, seen, init) });
  assert.equal(seen[0], 'https://maps.example.org/wayline/api/wayline/v1/meta');
  assert.equal(init[0].credentials, 'omit');
  assert.equal(answer.server.id, 'maps.example.org');
});

test('reads the well-known server document', async () => {
  const seen: string[] = [];
  const answer = await serverDocument('https://campus.example.edu', { fetch: answering(200, document, seen) });
  assert.equal(seen[0], 'https://campus.example.edu/.well-known/wayline-server');
  assert.equal(answer.kind, 'region');
});

test('gets typing suggestions from the server with query, position and limit', async () => {
  const seen: string[] = [];
  const answer = await serverSearchSuggest('https://maps.example.org/wayline', {
    q: 'cafe', lat: '51.5', lon: '-0.1', limit: '5',
  }, { fetch: answering(200, { results: [], attribution: [] }, seen) });
  assert.equal(seen[0], 'https://maps.example.org/wayline/api/wayline/v1/search/suggest?q=cafe&lat=51.5&lon=-0.1&limit=5');
  assert.deepEqual(answer.results, []);
});

test('turns problem answers into ServerProblem', async () => {
  const problem = { type: '/api/wayline/v1/problems/rate-limited', title: 'Too many requests', status: 429 };
  await assert.rejects(getJson('https://maps.example.org/', '/api/wayline/v1/meta', { fetch: answering(429, problem) }), (error: unknown) => {
    assert.ok(error instanceof ServerProblem);
    assert.equal(error.slug, 'rate-limited');
    assert.equal(error.problem.status, 429);
    return true;
  });
});

test('reports a server that cannot be reached', async () => {
  const failing: typeof fetch = async () => {
    throw new TypeError('network down');
  };
  await assert.rejects(serverMeta('https://maps.example.org/', { fetch: failing }), ServerUnreachable);
  await assert.rejects(serverMeta('https://maps.example.org/', { fetch: answering(502, 'bad gateway') }), ServerUnreachable);
});

test('fills a path\'s parts, escaping them', async () => {
  const seen: string[] = [];
  await getJson('https://maps.example.org/', '/api/wayline/v1/places/{id}', { params: { id: 'osm:node:1' }, fetch: answering(200, {}, seen) });
  assert.equal(seen[0], 'https://maps.example.org/api/wayline/v1/places/osm%3Anode%3A1');
  await assert.rejects(getJson('https://maps.example.org/', '/api/wayline/v1/places/{id}', { fetch: answering(200, {}) }), TypeError);
});
