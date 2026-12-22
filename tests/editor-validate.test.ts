import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let validate: typeof import('../src/editor/validate.ts');
before(async () => {
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true } });
  validate = await server.ssrLoadModule('/src/editor/validate.ts') as typeof validate;
});
after(async () => { await server?.close(); });

test('roads at the same level must join where they cross, whatever tags say so', () => {
  const road = { highway: 'residential' };
  assert.equal(validate.sameLevel(road, road), true);
  // No layer means layer 0.
  assert.equal(validate.sameLevel({ ...road, layer: '0' }, road), true);
  assert.equal(validate.sameLevel({ ...road, bridge: 'no' }, { ...road, tunnel: 'no' }), true);
  // A bridge, a tunnel or another layer passes over or under.
  assert.equal(validate.sameLevel({ ...road, bridge: 'yes', layer: '1' }, road), false);
  assert.equal(validate.sameLevel({ ...road, tunnel: 'yes' }, road), false);
  assert.equal(validate.sameLevel({ ...road, layer: '-1' }, road), false);
});
