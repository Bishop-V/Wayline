// The address at a dropped point: from the server's /reverse, with MOTIS only where the server has no search data.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let motis: typeof import('../src/motis.ts');
let asked: string[] = [];
let reverse: () => Response;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': status === 200 ? 'application/json' : 'application/problem+json' } });
const found = (name: string, estimated = false) => ({ covered: true, address: { distance_m: 12, name, estimated } });

before(async () => {
  const win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage']) globals[key] = (win as unknown as Record<string, unknown>)[key];
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'silent' });
  motis = await server.ssrLoadModule('/src/motis.ts') as typeof motis;
  globalThis.fetch = (async (input: URL | string) => {
    const url = new URL(String(input));
    asked.push(url.pathname);
    if (url.pathname.endsWith('/reverse')) return reverse();
    return json([{ name: 'x', houseNumber: '7', street: 'Fallback Road', lat: 52.0001, lon: 13 }]);
  }) as typeof fetch;
});
after(async () => { await server.close(); });
beforeEach(() => { asked = []; });

const look = () => motis.nearbyAddress([13, 52], new AbortController().signal);

test('a server with search data answers, and MOTIS is not asked', async () => {
  reverse = () => json(found('12 Main Street'));
  assert.equal(await look(), '12 Main Street');
  reverse = () => json(found('14 Main Street', true));
  assert.equal(await look(), 'Near 14 Main Street');
  reverse = () => json({ covered: true });
  assert.equal(await look(), undefined);
  assert.deepEqual(asked, Array(3).fill('/api/wayline/v1/reverse'));
});

test('without search data or the search module, MOTIS is asked as before', async () => {
  for (const answer of [() => json({ covered: false }), () => json({ type: 'about:blank', title: 'Not found', status: 404 }, 404)]) {
    reverse = answer;
    assert.equal(await look(), '7 Fallback Road');
  }
  assert.equal(asked.filter((path) => path === '/api/v1/reverse-geocode').length, 2);
});
