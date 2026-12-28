import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

type Position = [number, number];
let server: ViteDevServer;
let curbSidewalks: typeof import('../src/curb-sidewalks.ts').curbSidewalks;
let curbOverlap: typeof import('../src/curb-sidewalks.ts').curbOverlap;
let streetCorners: typeof import('../src/street-corners.ts').streetCorners;

before(async () => {
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom',
    logLevel: 'error', server: { middlewareMode: true, hmr: false } });
  ({ curbSidewalks, curbOverlap } = await server.ssrLoadModule('/src/curb-sidewalks.ts') as typeof import('../src/curb-sidewalks.ts'));
  ({ streetCorners } = await server.ssrLoadModule('/src/street-corners.ts') as typeof import('../src/street-corners.ts'));
});
after(() => server.close());

const street = (width: number, ...line: Position[]) => ({ line, width });
const eastward = street(10, [-50, 0], [50, 0]);

test('a sidewalk moves to the curb tucked by curbOverlap, from either side', () => {
  // The curb is at 5, so a 4 m sidewalk tucked by curbOverlap sits at 7 - curbOverlap.
  const target = 7 - curbOverlap;
  for (const mapped of [7.5, 10, 12.9, 5.5]) {
    const line = curbSidewalks([eastward], [], 4).line([[-40, mapped], [40, mapped]]);
    assert.ok(line.every(([, y]) => Math.abs(y - target) < 1e-9), `${mapped}`);
    assert.deepEqual([line[0][0], line.at(-1)![0]], [-40, 40]);
  }
  assert.ok(curbSidewalks([eastward], [], 4).line([[-40, -10], [40, -10]]).every(([, y]) => Math.abs(y + target) < 1e-9));
});

test('one across a lawn stays where it is, and a wider spot along the curb does not', () => {
  const target = 7 - curbOverlap;
  const { line } = curbSidewalks([eastward], [], 4);
  assert.ok(line([[-40, 15], [40, 15]]).every(([, y]) => y === 15));
  assert.ok(line([[-40, 10], [0, 15], [40, 10]]).every(([, y]) => Math.abs(y - target) < 1e-9));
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
  const target = 2 - curbOverlap;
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
        assert.ok(Math.abs(fromStreets(point, streets) - target) < 0.35, `${point} is ${fromStreets(point, streets)} m from the street`);
      }
    });
  }
});

test('wide downtown corner wraps smoothly without zig-zag, and split ways bridge cleanly', () => {
  const w = 11.7;
  const streets = [street(w, [-60, 0], [60, 0]), street(w, [0, -60], [0, 60])];
  const corners = streetCorners(streets);
  const sw = curbSidewalks(streets, corners, 2.7);
  // Single sidewalk turning behind corner centre (±12.5 m on 11.7 m roads)
  const wrapped = sw.line([[45, 12.5], [12.5, 12.5], [12.5, 45]]);
  assert.ok(wrapped.length >= 9);
  for (const p of wrapped) {
    assert.ok(fromStreets(p, streets) <= 2.7 / 2 - curbOverlap + 0.5, `corner point ${p} too far: ${fromStreets(p, streets)}`);
  }
  // Two separate ways ending near the corner either stitch cleanly around the arc or emit a standalone corner arc.
  const bridged = sw.lines([
    { line: [[45, 12.5], [11.5, 12.5]] },
    { line: [[12.5, 11.5], [12.5, 45]] },
  ]);
  assert.ok(bridged.length === 1 || bridged.length === 3, `expected 1 stitched line or 3 with corner arc, got ${bridged.length}`);
  const arc = bridged.reduce((best, item) => (item.line.length > best.line.length ? item : best));
  assert.ok(arc.line.length >= 9, `expected smooth corner arc, got ${arc.line.length} points`);
  for (const p of arc.line) {
    assert.ok(fromStreets(p, streets) <= 2.7 / 2 - curbOverlap + 0.5, `arc point ${p} too far: ${fromStreets(p, streets)}`);
  }
});

test('short perpendicular curb-ramp stubs are dropped and duplicate ribbons collapse', () => {
  const sw = curbSidewalks([eastward], [], 2.7);
  // 7 m perpendicular stub entering the roadbed
  assert.deepEqual(sw.line([[10, 9], [10, 2]]), []);
  // Duplicate tagged + mapped sidewalks on the same curb collapse to one line
  const deduped = sw.lines([
    { line: [[-40, 8], [40, 8]] },
    { line: [[-35, 6.2], [35, 6.2]] },
  ]);
  assert.equal(deduped.length, 1);
});

test('sidewalks run straight across service alley mouths instead of ducking into them', () => {
  const alley = { line: [[0, 0], [0, 40]] as Position[], width: 5, service: true };
  const streets = [eastward, alley];
  const target = 5 + 2.7 / 2 - curbOverlap;
  const line = curbSidewalks(streets, streetCorners(streets), 2.7).line([[-40, 8], [40, 8]]);
  assert.ok(line.every(([, y]) => Math.abs(y - target) < 0.05));
});

test('extendFootpath directly extends a footpath meeting a raw sidewalk to the moved curb sidewalk', () => {
  const sw = curbSidewalks([eastward], [], 4);
  const rawSidewalk: Position[] = [[-40, 10], [40, 10]];
  const extended = sw.extendFootpath([[3, 25], [3, 10]], [rawSidewalk]);
  assert.equal(extended.length, 2);
  assert.deepEqual(extended[0], [3, 25]);
  assert.ok(Math.abs(extended[1][1] - (7 - curbOverlap)) <= 0.26, `ended at ${extended[1]}`);
  // Slanting footpath keeps its heading
  const slanting = sw.extendFootpath([[13, 20], [3, 10]], [rawSidewalk]);
  assert.equal(slanting.length, 2);
  assert.ok(slanting[1][1] <= 7 - curbOverlap + 0.05);
  assert.ok(Math.abs((slanting[1][0] - 3) - (slanting[1][1] - 10)) < 1e-9);
});

test('a footpath that met the mapped sidewalk runs straight on to the moved one', () => {
  const { link } = curbSidewalks([eastward], [], 4);
  const res = link([3, 20], [3, 10])!;
  assert.equal(res.length, 2);
  assert.deepEqual(res[0], [3, 14]);
  assert.ok(Math.abs(res[1][1] - (7 - curbOverlap)) <= 0.26);
  // One that runs beside the street turns to it.
  const side = link([20, 10], [3, 10])!;
  assert.equal(side.length, 3);
  assert.deepEqual(side[0], [7, 10]);
  assert.deepEqual(side[1], [3, 10]);
  assert.ok(Math.abs(side[2][1] - (7 - curbOverlap)) < 1e-9);
  assert.equal(link([3, 40], [3, 30]), undefined);
});

test('a sidewalk round a corner is as smooth mapped one way as the other', () => {
  const streets = [street(11.7, [-60, 0], [60, 0]), street(7, [0, -60], [0, 60])];
  const { line } = curbSidewalks(streets, streetCorners(streets), 2.7);
  for (const [x, y] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const mapped: Position[] = [[x * 45, y * 10], [x * 9, y * 10], [x * 9, y * 45]];
    for (const way of [mapped, [...mapped].reverse()]) {
      const points = line(way);
      const turns = points.slice(2).map((to, i) => {
        const [a, b] = [points[i], points[i + 1]];
        const turn = Math.atan2(to[1] - b[1], to[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]);
        return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
      });
      assert.ok(Math.max(...turns) < Math.PI / 8, `sharpest turn at ${x},${y}: ${Math.max(...turns)}`);
    }
  }
});

test('a sidewalk stays whole across streets and lanes because real streets clip it on the GPU', () => {
  const side = street(8, [0, -50], [0, 50]);
  const across = (streets: ReturnType<typeof street>[]) => curbSidewalks(streets, [], 2.7).lines([{ line: [[-40, 20], [40, 20]] }]);
  assert.equal(across([side]).length, 1);
  assert.equal(across([{ ...side, service: true } as ReturnType<typeof street>]).length, 1);
});

test('a T-junction stem does not cut or bulge the continuous sidewalk on the far side', () => {
  const stem = street(11.7, [0, 0], [0, -40]);
  const through = street(7, [-50, 0], [50, 0]);
  const target = 3.5 + 2.7 / 2 - curbOverlap;
  const pieces = curbSidewalks([through, stem], [], 2.7).lines([{ line: [[-40, 5], [40, 5]] }]);
  assert.equal(pieces.length, 1);
  assert.ok(pieces[0].line.every(([, y]) => Math.abs(y - target) < 0.05), `expected flat curb at y=${target}`);
});

test('a sidewalk along a street stays whole where another street is drawn over it', () => {
  // A second carriageway drawn so wide that it covers the sidewalk.
  const wide = street(24, [-50, -4], [50, -4]);
  const pieces = curbSidewalks([wide], [], 2.7).lines([{ line: [[-40, 5], [40, 5]] }]);
  assert.equal(pieces.length, 1);
});

test('loweredKerbs builds trapezoidal flared driveway aprons, skips building-covered stubs, and only adds explicit pedestrian ramps', () => {
  const alley = { line: [[0, 0], [0, 60]] as Position[], width: 5, service: true };
  const blocked = { line: [[-20, 0], [-20, 12]] as Position[], width: 4, service: true };
  const streets = [eastward, alley, blocked];
  const sw = curbSidewalks(streets, streetCorners(streets), 2.7);
  const lines = sw.lines([{ line: [[-45, 8], [45, 8]] }]);
  assert.equal(lines.length, 1);

  const building = {
    minX: -25, maxX: -15, minY: 7, maxY: 16,
    ring: [[-25, 7], [-15, 7], [-15, 16], [-25, 16], [-25, 7]] as Position[],
  };
  // Without explicit kerb nodes, no pedestrian curb ramps are synthesized.
  const autoOnly = sw.loweredKerbs(lines, [], [building]);
  assert.equal(autoOnly.filter((k) => k.pedestrian).length, 0);
  // Alley at x=0 gets a center sunken apron with 2 shaded flared slope wings and 2 outer flare lines;
  // blocked driveway entering building at x=-20 is skipped.
  const drive = autoOnly.find((k) => Math.abs(k.center[0]) < 1.0);
  assert.ok(drive && drive.apron.length >= 6 && drive.slopes.length === 2 && drive.wings.length === 2, 'expected flared driveway kerb with 2 slope wings');
  assert.ok(!autoOnly.some((k) => Math.abs(k.center[0] + 20) < 2.0), 'expected building-covered driveway to be skipped');

  // With an explicit OSM kerb point, a compact curb-edge pedestrian ramp with tactile strip is created.
  const kerbs = sw.loweredKerbs(lines, [{ point: [30, 6.2], kerb: 'lowered', tactile: true }], [building]);
  const ped = kerbs.find((k) => k.pedestrian);
  assert.ok(ped && Math.abs(ped.center[0] - 30) < 1.5 && ped.tactile && ped.slopes.length === 2 && ped.wings.length === 2, 'expected explicit pedestrian kerb with 2 slope wings');

  const joints = sw.slabJoints(lines, kerbs);
  assert.ok(joints.length > 10);
  for (const [a, b] of joints) {
    // Joints run perpendicular to the east-west sidewalk (constant x, spanning y).
    assert.ok(Math.abs(a[0] - b[0]) < 0.05, `skewed joint ${a}..${b}`);
    const midX = (a[0] + b[0]) / 2;
    // No slab joint should land inside the driveway ramp or pedestrian kerb wings.
    assert.ok(Math.abs(midX - 30) > 1.2, `joint inside pedestrian kerb at ${midX}`);
    assert.ok(Math.abs(midX - drive!.center[0]) > drive!.wingSpan + 0.5, `joint inside driveway kerb at ${midX}`);
  }
  // Non-concrete surfaces skip concrete slab joints.
  assert.equal(sw.slabJoints([{ line: lines[0].line, surface: 'asphalt' }], []).length, 0);
});

test('a lowered kerb carries on the edges of a driveway that comes in at an angle, with even slabs beside it', () => {
  for (const degrees of [90, 65, 50, 115, 130]) {
    const lean = 1 / Math.tan(degrees * Math.PI / 180);
    const alley = { line: [[0, 0], [60 * lean, 60]] as Position[], width: 5, service: true };
    const streets = [eastward, alley];
    const sw = curbSidewalks(streets, streetCorners(streets), 2.7);
    const lines = sw.lines([{ line: [[-45, 8], [45, 8]] }]);
    const kerbs = sw.loweredKerbs(lines);
    assert.equal(kerbs.length, 1, `${degrees} degrees`);
    const across = 2.5 / Math.sin(degrees * Math.PI / 180);
    const heights = kerbs[0].apron.map(([, y]) => y);
    for (const y of [Math.min(...heights), Math.max(...heights)]) {
      const edge = kerbs[0].apron.filter((point) => Math.abs(point[1] - y) < 0.05).map(([x]) => x);
      assert.ok(Math.abs(Math.min(...edge) - (y * lean - across)) < 0.05, `left side at ${degrees} degrees`);
      assert.ok(Math.abs(Math.max(...edge) - (y * lean + across)) < 0.05, `right side at ${degrees} degrees`);
    }
    const from = sw.slabJoints(lines, kerbs).map(([a]) => Math.abs(a[0] - kerbs[0].center[0])).sort((a, b) => a - b);
    assert.ok(Math.abs(from[0] - from[1]) < 0.05, `slabs start evenly on both sides at ${degrees} degrees`);
  }
});
