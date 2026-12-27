import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let dedupeAndStitch: typeof import('../src/line-stitch.ts').dedupeAndStitch;
let addBendCollars: typeof import('../src/line-stitch.ts').addBendCollars;

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
  });
  ({ dedupeAndStitch, addBendCollars } = await server.ssrLoadModule('/src/line-stitch.ts') as typeof import('../src/line-stitch.ts'));
});
after(() => server.close());

test('overlapping tile-buffer fragments collapse into one continuous line', () => {
  const result = dedupeAndStitch([
    [[0, 0], [20, 0]],
    [[12, 0.2], [40, 0]],
  ]);
  assert.equal(result.length, 1);
  const ends = [result[0][0], result[0].at(-1)!].sort((a, b) => a[0] - b[0]);
  assert.deepEqual(ends, [[0, 0], [40, 0]]);
});

test('contiguous split ways merge into a single polyline', () => {
  const result = dedupeAndStitch([
    [[0, 0], [15, 0]],
    [[15, 0], [30, 0]],
  ]);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0], [[0, 0], [30, 0]]);
});

test('parallel distinct sidewalks stay separate', () => {
  const result = dedupeAndStitch([
    [[0, 0], [40, 0]],
    [[0, 12], [40, 12]],
  ]);
  assert.equal(result.length, 2);
});

test('crossing perpendicular lines are neither dropped nor merged', () => {
  const result = dedupeAndStitch([
    [[-20, 0], [20, 0]],
    [[0, -20], [0, 20]],
  ]);
  assert.equal(result.length, 2);
});

test('addBendCollars flanks bends with short straight collars and leaves straight lines unchanged', () => {
  const bent = addBendCollars([[0, 0], [30, 0], [30, 30]], 0.6);
  assert.equal(bent.length, 5);
  assert.deepEqual(bent[0], [0, 0]);
  assert.ok(Math.hypot(bent[1][0] - 29.4, bent[1][1]) < 1e-9);
  assert.deepEqual(bent[2], [30, 0]);
  assert.ok(Math.hypot(bent[3][0] - 30, bent[3][1] - 0.6) < 1e-9);
  assert.deepEqual(bent[4], [30, 30]);

  const straight = addBendCollars([[0, 0], [15, 0], [30, 0]], 0.6);
  assert.deepEqual(straight, [[0, 0], [15, 0], [30, 0]]);
});
