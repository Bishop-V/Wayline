import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let geometry: typeof import('../src/editor/geometry.ts');
before(async () => {
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true } });
  geometry = await server.ssrLoadModule('/src/editor/geometry.ts') as typeof geometry;
});
after(async () => { await server?.close(); });

const columns = (box: [number, number, number, number]) =>
  [...new Set(geometry.tilesCovering(box, 4).map(([x]) => x))].sort((a, b) => a - b);

test('the editor loads the tiles on both sides of the 180th meridian, and none past it', () => {
  // At zoom 4 there are 16 columns, 0 to 15; 180° is the east edge of column 15.
  assert.deepEqual(columns([170, -20, 180, -10]), [15]);
  // Fiji, across the meridian, given west > east and given past 180.
  assert.deepEqual(columns([175, -20, -175, -15]), [0, 15]);
  assert.deepEqual(columns([175, -20, 185, -15]), [0, 15]);
  assert.deepEqual(columns([-185, -20, -175, -15]), [0, 15]);
  // An ordinary box is unchanged.
  assert.deepEqual(columns([-114.2, 51, -113.9, 51.2]), [2]);
  assert.ok(geometry.tilesCovering([-114.2, 51, -113.9, 51.2], 4).every(([x, y]) => x >= 0 && x < 16 && y >= 0 && y < 16));
});
