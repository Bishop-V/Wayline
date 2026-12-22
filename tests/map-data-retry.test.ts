import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// A dropped connection or a server error is asked again on the next use; a file the site doesn't have is asked once.
let server: ViteDevServer;
let areas: typeof import('../src/areas.ts');
let mapCells: typeof import('../src/map-cells.ts');
const realFetch = globalThis.fetch;

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  areas = await server.ssrLoadModule('/src/areas.ts') as typeof areas;
  mapCells = await server.ssrLoadModule('/src/map-cells.ts') as typeof mapCells;
});
after(async () => {
  globalThis.fetch = realFetch;
  await server?.close();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const area = { type: 'Feature', bbox: [0, 0, 1, 1], geometry: { type: 'Polygon', coordinates: [] }, properties: { osm: 'relation/1', place: { id: 'places:1', name: 'Middle', kind: 'suburb', point: [0.5, 0.5] } } };

/** Answers each request with the next of `answers`, and counts the requests by file name. */
function answering(answers: (() => Response | Promise<Response>)[]) {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input).split('/').at(-1)!);
    const next = answers.shift();
    if (!next) throw new Error('asked once too often: ' + String(input));
    return next();
  }) as typeof fetch;
  return asked;
}

test('areas are asked for again after a dropped connection, and kept once they arrive', async () => {
  const asked = answering([() => Promise.reject(new TypeError('network')), () => json({ type: 'FeatureCollection', features: [area] })]);
  assert.deepEqual(await areas.loadAreas(), []);
  assert.equal((await areas.loadAreas()).length, 1);
  assert.equal((await areas.loadAreas()).length, 1);
  assert.deepEqual(asked, ['areas.geojson', 'areas.geojson']);
});

test('map overlay cells are asked for again after a server error, and a missing file only once', async () => {
  const asked = answering([
    () => json({}, 503),
    () => json({}, 404),
    () => json({ size: 1, cells: ['0_0'] }),
    () => json({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [0.5, 0.5] }, properties: {} }] }),
  ]);
  const load = mapCells.cellLoader({ directory: 'overlay', regionalFile: 'overlay.geojson', maxCells: 9, firstPointCells: false });
  // The grid fails with a server error, and the regional file isn't there.
  assert.deepEqual(await load([0.1, 0.1, 0.9, 0.9]), { key: 'regional', features: [] });
  // The next use asks for the grid again and loads its cell.
  const found = await load([0.1, 0.1, 0.9, 0.9]);
  assert.equal(found.key, '0_0');
  assert.equal(found.features.length, 1);
  assert.deepEqual(asked, ['cells.json', 'overlay.geojson', 'cells.json', '0_0.json']);

  const missing = answering([() => json({}, 404), () => json({}, 404)]);
  const absent = mapCells.cellLoader({ directory: 'none', regionalFile: 'none.geojson', maxCells: 9, firstPointCells: false });
  await absent([0, 0, 1, 1]);
  await absent([0, 0, 1, 1]);
  assert.deepEqual(missing, ['cells.json', 'none.geojson']);
});
