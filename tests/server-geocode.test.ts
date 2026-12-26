// Name search on the server: stops from /transit/stops, everything else from /search, and MOTIS only where the
// server has no search index or no timetables.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

async function load({ modules = ['search', 'transit'], covered = true } = {}) {
  const win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage']) globals[key] = (win as unknown as Record<string, unknown>)[key];
  const server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
  const motis = await server.ssrLoadModule('/src/motis.ts') as typeof import('../src/motis.ts');
  const asked: string[] = [];
  globalThis.fetch = (async (input: URL | string) => {
    const { pathname } = new URL(String(input));
    asked.push(pathname.replace('/api/wayline/v1', ''));
    if (pathname.endsWith('/meta')) return json({ modules });
    if (pathname.endsWith('/reverse')) return json({ covered });
    if (pathname.endsWith('/transit/stops')) {
      return json({ stops: [{ id: 'f_1', name: 'Harbour Steps', location: [5.32, 60.39], modes: ['light-rail'], areas: ['Bergen'] }] });
    }
    if (pathname.endsWith('/search')) return json({ results: [{ id: 'osm:node:5', name: '3 Harbour Street', lat: 60.4, lon: 5.3, type: 'address', found_in: 'index', areas: [] }] });
    return json([{ id: 'm_1', name: 'From MOTIS', lat: 60, lon: 5, type: 'STOP' }]);
  }) as typeof fetch;
  return { motis, asked, server };
}

test('a server with a search index and timetables answers, and MOTIS is not asked', async () => {
  const { motis, asked, server } = await load();
  try {
    const [stop, ...rest] = await motis.geocode('harbour', [5.3, 60.4]);
    assert.deepEqual([stop.name, stop.kind, stop.stopIds, stop.area, rest.length], ['Harbour Steps', 'station', ['f_1'], 'Bergen', 0]);
    const found = await motis.geocodeTrip('harbour', [5.3, 60.4]);
    assert.deepEqual(found.map(({ name }) => name), ['Harbour Steps', '3 Harbour Street']);
    assert.equal(found[1].address, '3 Harbour Street');
    assert.deepEqual(asked, ['/meta', '/reverse', '/transit/stops', '/transit/stops', '/search']);
  } finally {
    await server.close();
  }
});

test('without a search index or timetables, MOTIS is asked as before', async () => {
  for (const has of [{ covered: false }, { modules: ['search'] }]) {
    const { motis, asked, server } = await load(has);
    try {
      assert.deepEqual((await motis.geocode('harbour', [5.3, 60.4])).map(({ name }) => name), ['From MOTIS']);
      assert.deepEqual((await motis.geocodeTrip('harbour', [5.3, 60.4])).map(({ name }) => name), ['From MOTIS']);
      assert.ok(!asked.includes('/transit/stops'));
    } finally {
      await server.close();
    }
  }
});
