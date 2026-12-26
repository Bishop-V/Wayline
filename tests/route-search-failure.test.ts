import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Place } from '../src/places.ts';

let server: ViteDevServer;
let win: Window;
let routeSearch: typeof import('../src/route-search.ts');
const realFetch = globalThis.fetch;

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  (globalThis as Record<string, unknown>).document = win.document;
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  routeSearch = await server.ssrLoadModule('/src/route-search.ts') as typeof routeSearch;
  globalThis.fetch = async () => { throw new TypeError('offline'); };
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
  await win.happyDOM.close();
});

const points: [number, number][] = [[-123.12, 49.28], [-123.10, 49.28], [-123.08, 49.28]];

test('search along the route fails, instead of finding nothing, when the place search did not answer', async () => {
  await assert.rejects(routeSearch.searchAlongRoute({ query: 'fuel', points }));
});

test('places already on the map are still found when the place search did not answer', async () => {
  const pump = { id: 'pump', name: 'Corner Fuel', kind: 'fuel', point: [-123.10, 49.2801], source: 'map' } as unknown as Place;
  const found = await routeSearch.searchAlongRoute({ query: 'fuel', points, extraPlaces: [pump] });
  assert.deepEqual(found.map((match) => match.place.id), ['pump']);
});
