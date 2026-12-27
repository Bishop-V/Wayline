import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

type Position = [number, number];
let server: ViteDevServer;
let curbCrossings: typeof import('../src/curb-crossings.ts').curbCrossings;
let curbInset: typeof import('../src/curb-crossings.ts').curbInset;
let streetCorners: typeof import('../src/street-corners.ts').streetCorners;

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
  });
  ({ curbCrossings, curbInset } = await server.ssrLoadModule('/src/curb-crossings.ts') as typeof import('../src/curb-crossings.ts'));
  ({ streetCorners } = await server.ssrLoadModule('/src/street-corners.ts') as typeof import('../src/street-corners.ts'));
});
after(() => server.close());

const len = (a: Position, b: Position) => Math.hypot(b[0] - a[0], b[1] - a[1]);

test('oversized and undersized crossings clip strictly inside both curbs', () => {
  const street = { line: [[-50, 0], [50, 0]] as Position[], width: 11.7 };
  const expected = 11.7 - 2 * curbInset;

  const over = curbCrossings([street], [], [{ line: [[10, -12], [10, 12]], style: 'zebra' }]);
  assert.equal(over.length, 1);
  assert.ok(Math.abs(len(over[0].line[0], over[0].line[1]) - expected) < 0.01);
  assert.ok(Math.abs(over[0].line[0][1] + (11.7 / 2 - curbInset)) < 0.01);
  assert.ok(Math.abs(over[0].line[1][1] - (11.7 / 2 - curbInset)) < 0.01);

  const under = curbCrossings([street], [], [{ line: [[10, -2.5], [10, 2.5]], style: 'zebra' }]);
  assert.equal(under.length, 1);
  assert.ok(Math.abs(len(under[0].line[0], under[0].line[1]) - expected) < 0.01);
});

test('slightly skewed crossing snaps cleanly perpendicular', () => {
  const street = { line: [[-50, 0], [50, 0]] as Position[], width: 12 };
  const rad = 8 * Math.PI / 180;
  const dx = Math.sin(rad) * 10;
  const dy = Math.cos(rad) * 10;
  const result = curbCrossings([street], [], [{ line: [[0 - dx, -dy], [dx, dy]], style: 'zebra' }]);
  assert.equal(result.length, 1);
  assert.ok(Math.abs(result[0].line[0][0] - result[0].line[1][0]) < 1e-6);
});

test('crossings near a rounded corner fillet stay clear of the corner', () => {
  const streets = [
    { line: [[-50, 0], [50, 0]] as Position[], width: 11.7 },
    { line: [[0, -50], [0, 50]] as Position[], width: 11.7 },
  ];
  const corners = streetCorners(streets);
  const res = curbCrossings(streets, corners, [{ line: [[8, -12], [8, 12]], style: 'zebra' }]);
  assert.equal(res.length, 1);
  for (const pt of res[0].line) {
    for (const c of corners) {
      const dist = Math.hypot(pt[0] - c.centre[0], pt[1] - c.centre[1]);
      // Either outside the corner's angular wedge or outside its curb arc.
      const full = Math.PI * 2;
      const turn = ((Math.atan2(pt[1] - c.centre[1], pt[0] - c.centre[0]) - c.from) * Math.sign(c.sweep) % full + full) % full;
      assert.ok(turn > Math.abs(c.sweep) || dist >= c.radius + curbInset - 0.3, `point ${pt} spilled into corner`);
    }
  }
});

test('duplicate crossings collapse preferring street-markings style, and unmarked suppresses them', () => {
  const street = { line: [[-50, 0], [50, 0]] as Position[], width: 12 };
  const styled = curbCrossings([street], [], [
    { line: [[10, -10], [10, 10]], style: 'zebra' },
    { line: [[10.8, -6], [10.8, 6]], style: 'ladder', fromMarkings: true },
  ]);
  assert.equal(styled.length, 1);
  assert.equal(styled[0].style, 'ladder');

  const suppressed = curbCrossings([street], [], [
    { line: [[10, -10], [10, 10]], style: 'zebra' },
    { line: [[10.5, -6], [10.5, 6]], style: 'none', unmarked: true, fromMarkings: true },
  ]);
  assert.equal(suppressed.length, 0);
});

test('zebra crossings quantize symmetrically to full bar counts while lines crossings keep full span', () => {
  const street = { line: [[-50, 0], [50, 0]] as Position[], width: 11.7 }; // curb-inset span = 10.6 m
  const zebra = curbCrossings([street], [], [{ line: [[0, -10], [0, 10]], style: 'zebra' }], { zebraPitch: 1.1 });
  assert.equal(zebra.length, 1);
  // floor(10.6 / 1.1 + 0.5) = 10 bars => (10 - 0.5) * 1.1 = 10.45 m, centred at y = 0
  assert.ok(Math.abs(len(zebra[0].line[0], zebra[0].line[1]) - 10.45) < 1e-6);
  assert.ok(Math.abs(zebra[0].line[0][1] + zebra[0].line[1][1]) < 1e-6);

  const lines = curbCrossings([street], [], [{ line: [[0, -10], [0, 10]], style: 'lines' }], { zebraPitch: 1.1 });
  assert.equal(lines.length, 1);
  assert.ok(Math.abs(len(lines[0].line[0], lines[0].line[1]) - 10.6) < 1e-6);
});

test('splayed divided-road crossings collapse into one crosswalk with no V-fork overlap', () => {
  const rad = 10 * Math.PI / 180;
  const dy = Math.tan(rad) * 50;
  const streets = [
    { line: [[-50, 0], [50, 0]] as Position[], width: 11.7 },
    { line: [[-50, 8 - dy], [50, 8 + dy]] as Position[], width: 11.7 },
  ];
  const res = curbCrossings(streets, [], [
    { line: [[0, -12], [0, 20]], style: 'zebra', fromMarkings: true },
    { line: [[1.2, -10], [1.2, 18]], style: 'zebra' },
  ]);
  assert.equal(res.length, 1);
});

test('implicit crossings trigger for walkways crossing non-service streets, including shared-node vertices', () => {
  const street = { line: [[-50, 0], [50, 0]] as Position[], width: 11.7 };
  // Un-noded segment crossing.
  const direct = curbCrossings([street], [], [{ line: [[10, -15], [10, 15]], style: 'zebra', implicit: true }]);
  assert.equal(direct.length, 1);
  assert.ok(Math.abs(len(direct[0].line[0], direct[0].line[1]) - (11.7 - 2 * curbInset)) < 0.01);

  // Shared-node vertex on the street centreline with arms on opposite sides.
  const shared = curbCrossings([street], [], [{ line: [[20, -15], [20, 0], [20, 15]], style: 'zebra', implicit: true }]);
  assert.equal(shared.length, 1);
  assert.ok(Math.abs(shared[0].center[0] - 20) < 0.01);
});

test('implicit crossings skip T-ends, parallel sidewalks, service alleys, and unmarked suppressions', () => {
  const street = { line: [[-50, 0], [50, 0]] as Position[], width: 11.7 };
  const service = { line: [[-50, 20], [50, 20]] as Position[], width: 6, service: true };
  // Ends at the street centreline (does not reach both sides).
  assert.equal(curbCrossings([street], [], [{ line: [[0, 0], [0, 15]], style: 'zebra', implicit: true }]).length, 0);
  // Parallel sidewalk.
  assert.equal(curbCrossings([street], [], [{ line: [[-30, 8], [30, 8]], style: 'zebra', implicit: true }]).length, 0);
  // Crosses only a service alley/driveway.
  assert.equal(curbCrossings([service], [], [{ line: [[0, 10], [0, 30]], style: 'zebra', implicit: true }]).length, 0);
  // Suppressed by explicit unmarked crossing.
  const suppressed = curbCrossings([street], [], [
    { line: [[10, -15], [10, 15]], style: 'zebra', implicit: true },
    { line: [[10, -6], [10, 6]], style: 'none', unmarked: true, fromMarkings: true },
  ]);
  assert.equal(suppressed.length, 0);
});

test('clearCorners does not over-shorten a narrow local street crossing near a corner', () => {
  const streets = [
    { line: [[-50, 0], [50, 0]] as Position[], width: 6.5 },
    { line: [[0, -50], [0, 50]] as Position[], width: 6.5 },
  ];
  const corners = streetCorners(streets);
  const res = curbCrossings(streets, corners, [{ line: [[6.5, -10], [6.5, 10]], style: 'zebra', implicit: true }]);
  assert.equal(res.length, 1);
  assert.ok(len(res[0].line[0], res[0].line[1]) >= 1.5);
});

