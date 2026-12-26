import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let corners: typeof import('../src/street-corners.ts');

before(async () => {
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom',
    logLevel: 'error', server: { middlewareMode: true, hmr: false } });
  corners = await server.ssrLoadModule('/src/street-corners.ts') as typeof corners;
});
after(() => server.close());

const street = (width: number, ...line: [number, number][]) => ({ line, width });

test('two streets that cross get a rounded corner in each quarter, outside both roadbeds', () => {
  const rings = corners.streetCorners([street(10, [-50, 0], [50, 0]), street(10, [0, -50], [0, 50])]).map(({ ring }) => ring);
  assert.equal(rings.length, 4);
  for (const ring of rings) {
    assert.deepEqual(ring[0], ring.at(-1));
    for (const [x, y] of ring) {
      // From the curbs out to the curve, tucked a little into the streets.
      assert.ok(Math.abs(x) > 4 && Math.abs(x) <= 10.01 && Math.abs(y) > 4 && Math.abs(y) <= 10.01, `${x},${y}`);
    }
  }
});

test('a street that ends on another gets two corners, a bend or a straight join none', () => {
  // The through street has no vertex where the side street meets it.
  assert.equal(corners.streetCorners([street(10, [-50, 0], [50, 0]), street(8, [0, 0], [0, 40])]).length, 2);
  assert.equal(corners.streetCorners([street(10, [-50, 0], [0, 0], [0, 50])]).length, 0);
  assert.equal(corners.streetCorners([street(10, [-50, 0], [0, 0]), street(10, [0, 0], [50, 0])]).length, 0);
});

test('the same street cut by two tiles counts once, and short stubs are left square', () => {
  const crossing = [street(10, [-50, 0], [5, 0]), street(10, [-5, 0], [50, 0]), street(10, [0, -50], [0, 50])];
  assert.equal(corners.streetCorners(crossing).length, 4);
  assert.equal(corners.streetCorners([street(10, [-50, 0], [50, 0]), street(8, [0, 0], [0, 6])]).length, 0);
});
