import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

type Position = [number, number];
let server: ViteDevServer;
let curbSidewalks: typeof import('../src/curb-sidewalks.ts').curbSidewalks;
let streetCorners: typeof import('../src/street-corners.ts').streetCorners;

before(async () => {
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom',
    logLevel: 'error', server: { middlewareMode: true, hmr: false } });
  ({ curbSidewalks } = await server.ssrLoadModule('/src/curb-sidewalks.ts') as typeof import('../src/curb-sidewalks.ts'));
  ({ streetCorners } = await server.ssrLoadModule('/src/street-corners.ts') as typeof import('../src/street-corners.ts'));
});
after(() => server.close());

const street = (width: number, ...line: Position[]) => ({ line, width });
const eastward = street(10, [-50, 0], [50, 0]);

test('a sidewalk moves to the curb of the street beside it, from either side', () => {
  // The curb is at 5, so a 4 m sidewalk against it runs along 7.
  for (const mapped of [7.5, 10, 12.9, 5.5]) {
    const line = curbSidewalks([eastward], [], 4).line([[-40, mapped], [40, mapped]]);
    assert.ok(line.every(([, y]) => Math.abs(y - 7) < 1e-9), `${mapped}`);
    assert.deepEqual([line[0][0], line.at(-1)![0]], [-40, 40]);
  }
  assert.ok(curbSidewalks([eastward], [], 4).line([[-40, -10], [40, -10]]).every(([, y]) => Math.abs(y + 7) < 1e-9));
});

test('one across a lawn stays where it is, and a wider spot along the curb does not', () => {
  const { line } = curbSidewalks([eastward], [], 4);
  assert.ok(line([[-40, 15], [40, 15]]).every(([, y]) => y === 15));
  assert.ok(line([[-40, 10], [0, 15], [40, 10]]).every(([, y]) => Math.abs(y - 7) < 1e-9));
});

/** How far a point is from the edge of the streets and their rounded corners. */
function fromStreets([x, y]: Position, streets: ReturnType<typeof street>[]) {
  const straight = streets.flatMap(({ line, width }) => line.slice(1).map((b, i) => {
    const a = line[i], d = [b[0] - a[0], b[1] - a[1]];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * d[0] + (y - a[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2)));
    return Math.hypot(x - a[0] - t * d[0], y - a[1] - t * d[1]) - width / 2;
  }));
  const round = streetCorners(streets).flatMap(({ centre, radius, from, sweep }) => {
    const turn = ((Math.atan2(y - centre[1], x - centre[0]) - from) * Math.sign(sweep) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const distance = Math.hypot(x - centre[0], y - centre[1]);
    return turn <= Math.abs(sweep) && distance <= radius ? [radius - distance] : [];
  });
  return Math.min(...straight, ...round);
}

test('no land shows between a sidewalk and its street, round corners and bends', () => {
  const crossing = [eastward, street(8, [0, -50], [0, 50])];
  const bent = [street(10, [-50, 0], [0, 0], [40, 30])];
  const fork = [street(11.3, [-45, 48], [-12, 14], [0, 0], [8, -14], [26, -52]), street(6.8, [0, 0], [12, 9], [45, 42])];
  const cases: [ReturnType<typeof street>[], Position[]][] = [
    [crossing, [[40, 9.5], [10, 10], [9, 40]]],
    [crossing, [[40, 9.5], [14, 9.5], [11, 11], [9, 14], [9, 40]]],
    [bent, [[-40, 9], [-3, 9], [35, 38]]],
    [bent, [[-40, -9], [3, -9], [43, 21]]],
    [fork, [[-29, 48], [-7, 24], [1, 20], [9, 22], [36, 48]]],
    [fork, [[52, 34], [20, 9], [16, 1], [18, -9], [37, -50]]],
    [fork, [[-60, 45], [-24, 10], [-9, -9], [-1, -24], [13, -56]]],
  ];
  for (const [streets, mapped] of cases) {
    const line = curbSidewalks(streets, streetCorners(streets), 4).line(mapped);
    line.slice(1).forEach((to, i) => {
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const point: Position = [line[i][0] + (to[0] - line[i][0]) * t, line[i][1] + (to[1] - line[i][1]) * t];
        // The middle of a 4 m sidewalk is 2 m from the curb it touches.
        assert.ok(Math.abs(fromStreets(point, streets) - 2) < 0.2, `${point} is ${fromStreets(point, streets)} m from the street`);
      }
    });
  }
});

test('a footpath that met the mapped sidewalk runs straight on to the moved one', () => {
  const { link } = curbSidewalks([eastward], [], 4);
  assert.deepEqual(link([3, 20], [3, 10]), [[3, 14], [3, 7]]);
  // Slanting, it keeps its own direction.
  const slanting = link([13, 20], [3, 10])!;
  assert.equal(slanting.length, 2);
  assert.ok(Math.abs((slanting[1][0] - 3) - (slanting[1][1] - 10)) < 1e-9 && slanting[1][1] <= 7);
  // One that runs beside the street turns to it.
  assert.deepEqual(link([20, 10], [3, 10]), [[7, 10], [3, 10], [3, 7]]);
  assert.equal(link([3, 20], [3, 7.2]), undefined);
  assert.equal(link([3, 40], [3, 30]), undefined);
});
