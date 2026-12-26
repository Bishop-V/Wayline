import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let browseHoursLabel: typeof import('../src/browse-hours.ts')['browseHoursLabel'];
let originalFetch: typeof globalThis.fetch;

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  globals.document = win.document;
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  ({ browseHoursLabel } = await server.ssrLoadModule('/src/browse-hours.ts') as typeof import('../src/browse-hours.ts'));
  originalFetch = globalThis.fetch;
});

after(async () => {
  globalThis.fetch = originalFetch;
  await server.close();
  await win.happyDOM.close();
});

function answer(status: number, body: unknown, seen: string[]): typeof fetch {
  return async (input) => {
    // The server's area, which it's asked for once per page.
    if (String(input).endsWith('/meta')) return Response.json({ server: {} });
    seen.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
}

const place = { id: 'cafe', osm: 'node/42', point: [-123.1, 49.25] as [number, number] };
const now = new Date('2026-12-18T17:30:00Z');

test('a browse row shows the server status when its hours are too complex', async () => {
  const seen: string[] = [];
  globalThis.fetch = answer(200, {
    id: 'osm:node:42',
    open: { status: 'open', changes_at: '2026-12-18T17:00:00-07:00' },
  }, seen);

  const label = await browseHoursLabel('Mo-Su 09:00-17:00; PH off', place, 0, now);

  assert.equal(label?.textContent, 'Open · Closes 5 p.m.');
  assert.equal(label?.dataset.hoursZone, 'America/Vancouver');
  assert.ok(label?.dataset.serverOpeningStatus);
  assert.equal(seen.length, 1);
});

test('readable hours do not ask the server', async () => {
  const seen: string[] = [];
  globalThis.fetch = answer(500, {}, seen);

  const label = await browseHoursLabel('Mo-Su 09:00-17:00', place, 0, now);

  assert.ok(label);
  assert.equal(label.dataset.hoursZone, 'America/Vancouver');
  assert.equal(seen.length, 0);
});

test('a browse row shows no extra status when the server does not have the place', async () => {
  const seen: string[] = [];
  globalThis.fetch = answer(404, { status: 404 }, seen);

  assert.equal(await browseHoursLabel('Mo-Su 09:00-17:00; PH off', place, 0, now), undefined);
  assert.equal(seen.length, 1);
});

test('only the first 10 rows can ask the server', async () => {
  const seen: string[] = [];
  globalThis.fetch = answer(200, {}, seen);

  assert.equal(await browseHoursLabel('Mo-Su 09:00-17:00; PH off', place, 10, now), undefined);
  assert.equal(seen.length, 0);
});

test('24/7 rows do not ask the server', async () => {
  const seen: string[] = [];
  globalThis.fetch = answer(500, {}, seen);

  assert.equal((await browseHoursLabel('24/7', place, 0, now))?.textContent, 'Open 24 hours');
  assert.equal(seen.length, 0);
});
