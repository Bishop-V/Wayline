import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getJson,
  postJson,
  serverReviewerPictures,
  ServerProblem,
  ServerUnreachable,
  serverDocument,
  serverIsochrones,
  serverMeta,
  serverNavigationRoutes,
  serverSearchSuggest,
  thisSite,
  useSavedAnswers,
} from '../src/server-api.ts';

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

test('sends the sign-in cookie only when asked, and only to the same site', async () => {
  const init: RequestInit[] = [];
  const fetch = answering(200, { pictures: [], own: [] }, [], init);
  await serverReviewerPictures('https://maps.example.org/', ['one'], { fetch });
  await serverReviewerPictures('https://maps.example.org/', ['one'], { fetch, session: true });
  assert.deepEqual(init.map((request) => request.credentials), ['omit', 'same-origin']);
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

test('posts JSON for navigation routes and isochrones without cookies', async () => {
  const seen: string[] = [];
  const init: RequestInit[] = [];
  const routeAnswer = {
    code: 'Ok',
    source: { server: 'maps.example.org', name: 'Example maps' },
    providers: [],
    routes: [{ distance: 1200, duration: 180, legs: [] }],
    waypoints: [],
  };
  const answer = await serverNavigationRoutes(
    'https://maps.example.org/wayline',
    { mode: 'walk', stops: [[-9.14, 38.72], [-9.13, 38.73]], units: 'metric' },
    { fetch: answering(200, routeAnswer, seen, init) },
  );
  assert.equal(seen[0], 'https://maps.example.org/wayline/api/wayline/v1/routes/navigation');
  assert.equal(init[0].method, 'POST');
  assert.equal(init[0].credentials, 'omit');
  assert.equal(init[0].cache, 'no-store');
  assert.equal(answer.code, 'Ok');
  assert.deepEqual(JSON.parse(String(init[0].body)), {
    mode: 'walk',
    stops: [[-9.14, 38.72], [-9.13, 38.73]],
    units: 'metric',
  });

  const isoAnswer = {
    type: 'FeatureCollection',
    source: { server: 'maps.example.org', name: 'Example maps' },
    providers: [],
    features: [],
  };
  const iso = await serverIsochrones(
    'https://maps.example.org/',
    { mode: 'drive', center: [36.82, -1.29], minutes: [15] },
    { fetch: answering(200, isoAnswer, seen, init) },
  );
  assert.equal(seen[1], 'https://maps.example.org/api/wayline/v1/isochrones');
  assert.equal(iso.type, 'FeatureCollection');
});

test('turns outside-coverage and no-route POST errors into ServerProblem', async () => {
  for (const [slug, status] of [['outside-coverage', 422], ['no-route', 422]] as const) {
    const problem = { type: `/api/wayline/v1/problems/${slug}`, title: slug, status };
    await assert.rejects(
      postJson(
        'https://maps.example.org/',
        '/api/wayline/v1/routes/navigation',
        { mode: 'drive', stops: [[0, 0], [1, 1]] },
        { fetch: answering(status, problem) },
      ),
      (error: unknown) => {
        assert.ok(error instanceof ServerProblem);
        assert.equal(error.slug, slug);
        assert.equal(error.problem.status, status);
        return true;
      },
    );
  }
});

test('what is saved on the device answers only when this site can’t be reached', async () => {
  const unreachable: typeof fetch = async () => { throw new TypeError('Failed to fetch'); };
  const asked: unknown[] = [];
  useSavedAnswers(async (question) => { asked.push(question); return question.query?.q === 'cafe' ? { results: ['saved'] } : undefined; });
  const found = await serverSearchSuggest(thisSite(), { q: 'cafe' }, { fetch: unreachable });
  assert.deepEqual(found, { results: ['saved'] });
  assert.deepEqual(asked, [{ path: '/api/wayline/v1/search/suggest', params: undefined, query: { q: 'cafe' } }]);
  await assert.rejects(serverSearchSuggest(thisSite(), { q: 'park' }, { fetch: unreachable }), ServerUnreachable, 'nothing saved, so the failure stands');
  await assert.rejects(serverSearchSuggest('https://other.example/', { q: 'cafe' }, { fetch: unreachable }), ServerUnreachable, 'another server is another matter');
  const refused = answering(404, { type: 'x', title: 'Not found', status: 404 });
  await assert.rejects(serverSearchSuggest(thisSite(), { q: 'cafe' }, { fetch: refused }), ServerProblem, 'an answer is an answer');
  assert.equal(asked.length, 2);
});
