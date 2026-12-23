import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// A place outside the server's area isn't worth asking it about; one inside it, or an area it never named, is.
type ServerArea = typeof import('../src/server-area.ts');
let server: ViteDevServer;
const instance = (name: string) => server.ssrLoadModule('/src/server-area.ts?' + name) as Promise<ServerArea>;

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  (globalThis as { location?: unknown }).location ??= new URL('http://localhost/');
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
  });
});
after(() => server?.close());

const box = (west: number, south: number, east: number, north: number) =>
  [[west, south], [east, south], [east, north], [west, north], [west, south]];
const answering = (body: unknown, asked: string[], status = 200) => (async (input: string | URL | Request) => {
  asked.push(String(input));
  return Response.json(body, { status });
}) as typeof fetch;

test('only places in the area the server names are asked about, and it is asked for its area once', async () => {
  const { serverHolds } = await instance('named');
  const asked: string[] = [];
  // Greater Wellington, without a square in the middle of it.
  const coverage = { type: 'MultiPolygon', coordinates: [[box(174.6, -41.5, 175.4, -40.9), box(175, -41.2, 175.1, -41.1)]] };
  const send = answering({ server: { coverage } }, asked);
  assert.deepEqual(await Promise.all([
    serverHolds([174.78, -41.29], send), serverHolds([172.63, -43.53], send), serverHolds([175.05, -41.15], send), serverHolds(undefined, send),
  ]), [true, false, false, true]);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /\/api\/wayline\/v1\/meta$/);
});

test('an area of its own for places wins over the whole server\'s', async () => {
  const { serverHolds } = await instance('module');
  const area = (...corners: [number, number, number, number]) => ({ type: 'MultiPolygon', coordinates: [[box(...corners)]] });
  const send = answering({ server: { coverage: area(-10, 40, 20, 60), module_coverage: { places: area(2, 48, 3, 49) } } }, []);
  assert.equal(await serverHolds([2.35, 48.86], send), true);
  assert.equal(await serverHolds([13.4, 52.5], send), false);
});

test('a server that names no area, or can\'t say, is asked about every place', async () => {
  assert.equal(await (await instance('unnamed')).serverHolds([13.4, 52.5], answering({ server: {} }, [])), true);
  assert.equal(await (await instance('missing')).serverHolds([13.4, 52.5], answering({}, [], 404)), true);
});
