import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

type Position = [number, number];
let server: ViteDevServer;
let curbSidewalks: typeof import('../src/curb-sidewalks.ts').curbSidewalks;

before(async () => {
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom',
    logLevel: 'error', server: { middlewareMode: true, hmr: false } });
  ({ curbSidewalks } = await server.ssrLoadModule('/src/curb-sidewalks.ts') as typeof import('../src/curb-sidewalks.ts'));
});
after(() => server.close());

const street = (width: number, ...line: Position[]) => ({ line, width });
const eastward = street(10, [-50, 0], [50, 0]);

test('a sidewalk moves to the curb of the street beside it, from either side', () => {
  // The curb is at 5, so a 4 m sidewalk against it runs along 7.
  for (const mapped of [7.5, 10, 12.9, 5.5]) {
    const line = curbSidewalks([eastward], 4).line([[-40, mapped], [40, mapped]]);
    assert.ok(line.every(([, y]) => Math.abs(y - 7) < 1e-9), `${mapped}`);
    assert.deepEqual([line[0][0], line.at(-1)![0]], [-40, 40]);
  }
  assert.ok(curbSidewalks([eastward], 4).line([[-40, -10], [40, -10]]).every(([, y]) => Math.abs(y + 7) < 1e-9));
});

test('one across a lawn stays where it is, and a wider spot along the curb does not', () => {
  const { line } = curbSidewalks([eastward], 4);
  assert.ok(line([[-40, 15], [40, 15]]).every(([, y]) => y === 15));
  assert.ok(line([[-40, 10], [0, 15], [40, 10]]).every(([, y]) => Math.abs(y - 7) < 1e-9));
});

test('round a street corner it curves from one curb to the other, without a jump', () => {
  const streets = [eastward, street(8, [0, -50], [0, 50])];
  for (const bend of [[[10, 10]], [[14, 9.5], [11, 11], [9, 14]]] as Position[][]) {
    const line = curbSidewalks(streets, 4).line([[40, 9.5], ...bend, [9, 40]]);
    assert.deepEqual(line[0].map(Math.round), [40, 7]);
    assert.deepEqual(line.at(-1)!.map(Math.round), [6, 40]);
    // On the curve it may tuck under the streets' rounded corner, but not out past it.
    for (const [x, y] of line) assert.ok(x > 5 && y > 6, `${x},${y}`);
    // No jump: each step is short, and none turns back by more than the tuck.
    line.slice(1).forEach(([x, y], i) => {
      assert.ok(Math.hypot(x - line[i][0], y - line[i][1]) < 12 && x <= line[i][0] + 0.5 && y >= line[i][1] - 0.5, `${x},${y}`);
    });
  }
});

test('a footpath that met the mapped sidewalk is carried on to the moved one', () => {
  const { link } = curbSidewalks([eastward], 4);
  assert.deepEqual(link([3, 10]), [[3, 10], [3, 7]]);
  assert.equal(link([3, 7.2]), undefined);
  assert.equal(link([3, 30]), undefined);
});
