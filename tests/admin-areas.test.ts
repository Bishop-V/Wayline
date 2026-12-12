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
