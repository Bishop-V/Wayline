import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { Castle, Dice3, LandPlot, PawPrint, Store, Tent, TreePine } from 'lucide';
import { placeRecord } from '../scripts/prepare-places.mjs';

// Casinos, golf courses, zoos, event centres, campgrounds, trailheads and historic places each get the sign
// and colour family Google Maps gives them, drawn in Wayline's own icons and colours.
let server: ViteDevServer;
let symbols: typeof import('../src/poi-symbols.ts');
let places: typeof import('../src/places.ts');

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  symbols = await server.ssrLoadModule('/src/poi-symbols.ts') as typeof symbols;
  places = await server.ssrLoadModule('/src/places.ts') as typeof places;
});
after(() => server?.close());

const point = (tags: Record<string, string>) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates: [-79.38, 43.65] },
  properties: { '@type': 'node', '@id': 1, name: 'Somewhere', ...tags },
});

test('each kind has its own sign', () => {
  assert.equal(symbols.poiSymbol('casino').glyph, Dice3);
  assert.equal(symbols.poiSymbol('golf_course').glyph, LandPlot);
  assert.equal(symbols.poiSymbol('zoo').glyph, PawPrint);
  assert.equal(symbols.poiSymbol('camp_site').glyph, Tent);
  assert.equal(symbols.poiSymbol('nature_reserve').glyph, TreePine);
  for (const kind of ['monument', 'memorial', 'castle', 'ruins', 'ship', 'historic']) {
    assert.equal(symbols.poiSymbol(kind).glyph, Castle, kind);
  }
  const venue = symbols.poiSymbol('events_venue').glyph;
  for (const kind of ['exhibition_centre', 'conference_centre', 'stadium']) assert.equal(symbols.poiSymbol(kind).glyph, venue, kind);
  assert.notEqual(venue, Store);
  assert.notEqual(symbols.poiSymbol('trailhead').glyph, Store);
});

test('colour families follow Google Maps: purple for casinos, venues and history, green for the outdoors', () => {
  const purple = symbols.poiSymbol('casino').color;
  for (const kind of ['events_venue', 'stadium', 'monument', 'historic', 'museum', 'gallery', 'arts_centre', 'theatre']) {
    assert.equal(symbols.poiSymbol(kind).color, purple, kind);
  }
  const green = symbols.poiSymbol('park').color;
  for (const kind of ['golf_course', 'zoo', 'camp_site', 'trailhead', 'nature_reserve']) {
    assert.equal(symbols.poiSymbol(kind).color, green, kind);
  }
  assert.notEqual(purple, green);
});

test('the place catalog reads trailheads and historic places in any city', () => {
  assert.equal(placeRecord(point({ highway: 'trailhead' }))?.kind, 'trailhead');
  assert.equal(placeRecord(point({ historic: 'ship' }))?.kind, 'ship');
  assert.equal(placeRecord(point({ historic: 'monument' }))?.kind, 'monument');
  assert.equal(placeRecord(point({ historic: 'house' }))?.kind, 'historic');
  assert.equal(placeRecord(point({ historic: 'ship', tourism: 'museum' }))?.kind, 'museum');
  assert.equal(placeRecord(point({ highway: 'residential' })), undefined);
  assert.equal(places.kindLabel({ kind: 'historic' }), 'Historical landmark');
  assert.equal(places.kindLabel({ kind: 'trailhead' }), 'Trailhead');
});
