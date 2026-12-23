import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// Countries, provinces, states, cities and Indigenous lands are names only, and their boundary is found by the
// label's place and kind, or the place's own OSM id, never by its name. Nothing here depends on one city.
let server: ViteDevServer;
let admin: typeof import('../src/admin-areas.ts');
let areas: typeof import('../src/areas.ts');

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  admin = await server.ssrLoadModule('/src/admin-areas.ts') as typeof admin;
  areas = await server.ssrLoadModule('/src/areas.ts') as typeof areas;
});
after(() => server?.close());

const place = (kind: string, extra = {}) => ({ id: 'places:1', name: 'Anywhere', kind, point: [2.35, 48.86], ...extra }) as never;

test('country and region labels look up the boundary under them by kind, not by name', () => {
  const country = admin.boundaryLookup(place('country'))!;
  assert.equal(country.url.pathname, '/reverse');
  assert.equal(country.url.searchParams.get('zoom'), '3');
  assert.equal(country.url.searchParams.get('lat'), '48.86');
  assert.equal(country.url.searchParams.has('q'), false);
  assert.deepEqual(country.types, ['country']);
  assert.equal(admin.boundaryLookup(place('region'))!.url.searchParams.get('zoom'), '5');
  assert.equal(admin.boundaryLookup(place('locality'))!.url.searchParams.get('zoom'), '10');
  assert.equal(admin.boundaryLookup(place('cafe')), undefined);
});

test('a place that knows its OSM area is looked up by that id', () => {
  const lookup = admin.boundaryLookup(place('aboriginal_lands', { osm: 'relation/123' }))!;
  assert.equal(lookup.url.pathname, '/lookup');
  assert.equal(lookup.url.searchParams.get('osm_ids'), 'R123');
  assert.equal(admin.boundaryLookup(place('aboriginal_lands', { osm: 'node/5' })), undefined);
});

test('only the right kind of boundary becomes the selected area', () => {
  const square = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  const answer = (addresstype: string) => ({ features: [{
    bbox: [0, 0, 1, 1], geometry: square,
    properties: { osm_type: 'relation', osm_id: 42, addresstype, extratags: { wikidata: 'Q16' } },
  }] });
  const area = admin.boundaryArea(place('country'), ['country'], answer('country'))!;
  assert.equal(area.properties.osm, 'relation/42');
  assert.equal(area.properties.place.wikidata, 'Q16');
  assert.equal(area.properties.place.name, 'Anywhere');
  assert.equal(admin.boundaryArea(place('country'), ['country'], answer('state')), undefined);
  assert.equal(admin.boundaryArea(place('country'), ['country'], { features: [] }), undefined);
});

test('countries, provinces, states, cities and Indigenous lands are never pins', () => {
  for (const kind of ['country', 'region', 'state', 'province', 'locality', 'neighbourhood', 'aboriginal_lands']) {
    assert.equal(areas.isNameOnly(place(kind)), true, kind);
  }
  assert.equal(areas.isNameOnly(place('cafe')), false);
});

const square = (west: number, south: number, size: number) =>
  [[[west, south], [west + size, south], [west + size, south + size], [west, south + size], [west, south]]];
const areaAnswer = (id: string, name: string, coordinates: number[][][][]) => ({
  source: { id: 'test', name: 'Test' }, attribution: [], id, name, other_names: [], level: 8,
  lat: 0, lon: 0, parents: [], wikidata: 'Q42', outline: { type: 'MultiPolygon', coordinates },
});

/** Answers this site's server API from a table of paths, as the real server would. */
async function withServer<T>(answers: Record<string, unknown>, run: (asked: string[]) => Promise<T>) {
  const asked: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    asked.push(decodeURIComponent(url.pathname) + url.search);
    const body = answers[decodeURIComponent(url.pathname)];
    return body ? Response.json(body) : new Response('{}', { status: 404 });
  }) as typeof fetch;
  try {
    return await run(asked);
  } finally {
    globalThis.fetch = original;
  }
}

test('a point is inside an outline but not inside its holes', () => {
  const withHole = [[...square(0, 0, 10), ...square(4, 4, 2)]];
  assert.equal(admin.insideOutline([1, 1], withHole), true);
  assert.equal(admin.insideOutline([5, 5], withHole), false);
  assert.equal(admin.insideOutline([11, 1], withHole), false);
});

test('an area from the server becomes the selected area with its outline and bounds', () => {
  const area = admin.serverBoundaryArea(place('locality'), areaAnswer('osm:relation:7', 'Anywhere', [square(2, 48, 1), square(5, 40, 2)]) as never)!;
  assert.equal(area.properties.osm, 'relation/7');
  assert.equal(area.properties.place.osm, 'relation/7');
  assert.equal(area.properties.place.wikidata, 'Q42');
  assert.deepEqual(area.bbox, [2, 40, 7, 49]);
  assert.equal(area.geometry.type, 'MultiPolygon');
  assert.equal(admin.serverBoundaryArea(place('locality'), { ...areaAnswer('osm:relation:7', 'Anywhere', []), outline: null } as never), undefined);
});

test('a map label finds its area on the server by name, and a namesake elsewhere is skipped', async () => {
  const search = { source: {}, attribution: [], results: [
    { id: 'osm:relation:1', name: 'Anywhere', type: 'area', areas: [], found_in: 'index', lat: 0, lon: 0 },
    { id: 'osm:relation:2', name: 'Anywhere', type: 'area', areas: [], found_in: 'index', lat: 0, lon: 0 },
  ] };
  const answers = {
    '/api/wayline/v1/search': search,
    '/api/wayline/v1/areas/osm:relation:1': areaAnswer('osm:relation:1', 'Anywhere', [square(10, 10, 1)]),
    '/api/wayline/v1/areas/osm:relation:2': areaAnswer('osm:relation:2', 'Anywhere', [square(2, 48, 1)]),
  };
  const area = await withServer(answers, () => admin.serverAreaFor(place('locality'), 'http://localhost/'));
  assert.equal(area?.properties.osm, 'relation/2');
  const elsewhere = await withServer(answers, () => admin.serverAreaFor(place('locality', { point: [50, 50] }), 'http://localhost/'));
  assert.equal(elsewhere, undefined);
});

test('a place that knows its OSM area asks the server for that area, and a missing server gives nothing', async () => {
  const answers = { '/api/wayline/v1/areas/osm:relation:123': areaAnswer('osm:relation:123', 'Lands', [square(0, 0, 1)]) };
  const area = await withServer(answers, async (asked) => {
    const found = await admin.serverAreaFor(place('aboriginal_lands', { osm: 'relation/123' }), 'http://localhost/');
    assert.deepEqual(asked, ['/api/wayline/v1/areas/osm:relation:123']);
    return found;
  });
  assert.equal(area?.properties.osm, 'relation/123');
  assert.equal(await withServer({}, () => admin.serverAreaFor(place('country'), 'http://localhost/')), undefined);
  assert.equal(await withServer({}, () => admin.serverAreaFor(place('cafe'), 'http://localhost/')), undefined);
});

test('area boundaries are named in the visitor’s language, then English', () => {
  const lookup = admin.boundaryLookup(place('country'))!;
  assert.match(lookup.url.searchParams.get('accept-language')!, /^([a-z]{2,3},)?en$/);
});

test('a live description comes from Wikipedia in the visitor’s language, then English, then Wikidata', async () => {
  const original = globalThis.fetch;
  const asked: string[] = [];
  const pages: Record<string, string> = { 'https://fr.wikipedia.org/api/rest_v1/page/summary/Tour_Eiffel': 'Une tour.' };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    if (url.includes('wikidata.org')) {
      return Response.json({ entities: { Q243: {
        sitelinks: { frwiki: { title: 'Tour Eiffel' }, enwiki: { title: 'Eiffel Tower' } },
        descriptions: { en: { value: 'tower in Paris' } },
      } } });
    }
    return pages[url] ? Response.json({ extract: pages[url] }) : new Response('', { status: 404 });
  }) as typeof fetch;
  try {
    assert.deepEqual(await admin.liveOverview('Q243', 'fr'),
      { project: 'Wikipedia', url: 'https://fr.wikipedia.org/wiki/Tour_Eiffel', text: 'Une tour.' });
    const query = new URL(asked[0]).searchParams;
    assert.equal(query.get('languages'), 'fr|en');
    assert.equal(query.get('sitefilter'), 'frwiki|enwiki');
    delete pages['https://fr.wikipedia.org/api/rest_v1/page/summary/Tour_Eiffel'];
    pages['https://en.wikipedia.org/api/rest_v1/page/summary/Eiffel_Tower'] = 'A tower.';
    assert.equal((await admin.liveOverview('Q243', 'fr'))?.url, 'https://en.wikipedia.org/wiki/Eiffel_Tower');
    delete pages['https://en.wikipedia.org/api/rest_v1/page/summary/Eiffel_Tower'];
    assert.deepEqual(await admin.liveOverview('Q243', 'fr'),
      { project: 'Wikidata', url: 'https://www.wikidata.org/wiki/Q243', text: 'Tower in Paris.' });
    asked.length = 0;
    await admin.liveOverview('Q243', 'en');
    assert.equal(new URL(asked[0]).searchParams.get('sitefilter'), 'enwiki');
  } finally {
    globalThis.fetch = original;
  }
});
