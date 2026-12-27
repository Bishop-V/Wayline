import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { Building2, Store } from 'lucide';
import { placeRecord } from '../scripts/prepare-places.mjs';

// A named bridge is a place of its own: it reads "Bridge" and gets a bridge pin, in any city.
let server: ViteDevServer;
let symbols: typeof import('../src/poi-symbols.ts');
let details: typeof import('../src/osm-details.ts');
let places: typeof import('../src/places.ts');
let pinLabels: typeof import('../src/pin-labels.ts');

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  symbols = await server.ssrLoadModule('/src/poi-symbols.ts') as typeof symbols;
  details = await server.ssrLoadModule('/src/osm-details.ts') as typeof details;
  places = await server.ssrLoadModule('/src/places.ts') as typeof places;
  pinLabels = await server.ssrLoadModule('/src/pin-labels.ts') as typeof pinLabels;
});
after(() => server?.close());

const area = (tags: Record<string, string>) => ({
  type: 'Feature',
  geometry: { type: 'Polygon', coordinates: [[[-123.1, 49.27], [-123.099, 49.27], [-123.099, 49.271], [-123.1, 49.271], [-123.1, 49.27]]] },
  properties: { '@type': 'way', '@id': 1, ...tags },
});

test('named bridges in the place catalog are bridges, however OpenStreetMap tags them', () => {
  assert.equal(placeRecord(area({ name: 'Burrard Bridge', man_made: 'bridge' }))?.kind, 'bridge');
  assert.equal(placeRecord(area({ name: 'Peace Bridge', man_made: 'bridge', building: 'bridge' }))?.kind, 'bridge');
  assert.equal(placeRecord(area({ name: 'Skyway', building: 'bridge' }))?.kind, 'bridge');
  assert.equal(placeRecord(area({ name: 'Bridge Cafe', amenity: 'cafe', building: 'bridge' }))?.kind, 'cafe');
  assert.equal(placeRecord(area({ name: 'Office tower', building: 'yes' }))?.kind, 'building');
  assert.equal(placeRecord(area({ man_made: 'bridge' })), undefined);
});

test('place pages outside the catalog read bridges from live OpenStreetMap tags too', () => {
  assert.equal(details.placeFieldsFromTags({ name: 'Peace Bridge', man_made: 'bridge' }).kind, 'bridge');
  assert.equal(details.placeFieldsFromTags({ name: 'Skyway', building: 'bridge' }).kind, 'bridge');
  assert.equal(details.placeFieldsFromTags({ name: 'Bridge Cafe', amenity: 'cafe', building: 'bridge' }).kind, undefined);
  assert.equal(details.placeFieldsFromTags({ name: 'Tower', building: 'yes' }).kind, undefined);
});

test('a bridge reads Bridge and has a grey bridge pin of its own', () => {
  assert.equal(places.kindLabel({ kind: 'bridge' }), 'Bridge');
  const bridge = symbols.poiSymbol('bridge');
  assert.notEqual(bridge.glyph, Store);
  assert.notEqual(bridge.glyph, Building2);
  assert.equal(bridge.color, symbols.poiSymbol('building').color);
  assert.equal(pinLabels.placeDetail({ kind: 'bridge', name: 'Peace Bridge' }), undefined);
  assert.equal(pinLabels.placeDetail({ kind: 'bridge', name: 'Lions Gate' }), undefined);
});

test('a well-known bridge shows earlier than an ordinary one', () => {
  const plain = { id: 'osm:way/1', name: 'Footbridge', kind: 'bridge', point: [0, 0] } as never;
  const landmark = { id: 'osm:way/2', name: 'Peace Bridge', kind: 'bridge', point: [0, 0], wikidata: 'Q1' } as never;
  assert.ok(symbols.poiMinZoom(landmark) < symbols.poiMinZoom(plain));
  assert.ok(symbols.poiMinZoom(plain) <= 16);
});
