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

test('service alleys get smaller curb returns where they meet streets, none with each other, and expose smooth arc metadata', () => {
  const main = { line: [[-50, 0], [50, 0]] as [number, number][], width: 10 };
  const alley = { line: [[0, 0], [0, 40]] as [number, number][], width: 5, service: true };
  const alleyCorners = corners.streetCorners([main, alley]);
  assert.equal(alleyCorners.length, 2);
  for (const c of alleyCorners) {
    assert.equal(c.service, true);
    assert.equal(c.radius, 2.2);
    assert.equal(c.ring.length, 15); // corner, start, 11 arc points, end, corner
    assert.ok(c.start && c.end && c.armA && c.armB);
  }
  const alley2 = { line: [[-40, 0], [40, 0]] as [number, number][], width: 5, service: true };
  assert.equal(corners.streetCorners([alley2, alley]).length, 0);
});

test('streetJunctions finds 4-way and T-junction points once each', () => {
  const junctions = corners.streetJunctions([
    street(10, [-50, 0], [50, 0]),
    street(10, [0, -50], [0, 50]),
    street(8, [25, 0], [25, 40]),
  ]);
  assert.equal(junctions.length, 2);
  assert.ok(junctions.some(([x, y]) => Math.hypot(x, y) < 0.1));
  assert.ok(junctions.some(([x, y]) => Math.hypot(x - 25, y) < 0.1));
});

test('closed-loop roundabout wraps arms continuously and short arms clamp radius gracefully', () => {
  const r = 13;
  const ring = Array.from({ length: 13 }, (_, i): [number, number] => {
    const a = (i / 12) * Math.PI * 2;
    return [Math.cos(a) * r, Math.sin(a) * r];
  });
  const east = corners.streetCorners([street(10, ...ring), street(8, [r, 0], [50, 0])]);
  assert.ok(east.length >= 2);
  assert.ok(east.some((c) => c.centre[0] > r && c.centre[1] > 0));
  assert.ok(east.some((c) => c.centre[0] > r && c.centre[1] < 0));

  // Short 10 m side street meeting a 10 m main road gets clamped radius in [1.8, 5).
  const clamped = corners.streetCorners([street(10, [-50, 0], [50, 0]), street(8, [0, 0], [0, 9])]);
  assert.equal(clamped.length, 2);
  for (const c of clamped) assert.ok(c.radius >= 1.8 && c.radius < 5, `radius ${c.radius}`);

  // Acute 40deg splay gets no fillet spike.
  const rad = 40 * Math.PI / 180;
  const acute = corners.streetCorners([
    street(10, [-50, 0], [0, 0], [50, 0]),
    street(10, [0, 0], [Math.cos(rad) * 50, Math.sin(rad) * 50]),
  ]);
  assert.ok(acute.every((c) => c.centre[1] <= 0 || Math.hypot(c.centre[0], c.centre[1]) < 20));
  assert.equal(acute.filter((c) => c.centre[0] > 0 && c.centre[1] > 0).length, 0);
});

test('dual-carriageway # intersection emits no interior fillets inside the overlapping roadbed', () => {
  // Two parallel carriageways in each direction spaced 14 m apart with 16 m road widths (overlapping medians).
  const streets = [
    street(16, [-60, -7], [60, -7]),
    street(16, [-60, 7], [60, 7]),
    street(16, [-7, -60], [-7, 60]),
    street(16, [7, -60], [7, 60]),
  ];
  const result = corners.streetCorners(streets);
  assert.equal(result.length, 4);
  for (const c of result) {
    const midAngle = c.from + c.sweep / 2;
    const arcMid: [number, number] = [
      c.centre[0] + c.radius * Math.cos(midAngle),
      c.centre[1] + c.radius * Math.sin(midAngle),
    ];
    assert.ok(Math.abs(arcMid[0]) > 14 && Math.abs(arcMid[1]) > 14, `interior fillet at ${arcMid}`);
  }
});

test('streetCornersAndJunctions returns corners, junctions, and joint caps in a single pass', () => {
  const streets = [street(10, [-50, 0], [50, 0]), street(10, [0, -50], [0, 50])];
  const { corners: c, junctions, jointCaps } = corners.streetCornersAndJunctions(streets);
  assert.equal(c.length, 4);
  assert.equal(junctions.length, 1);
  assert.equal(jointCaps.length, 1);
  assert.deepEqual(jointCaps[0][0], jointCaps[0].at(-1));
});

test('normalizeStreetWidths promotes short collinear narrow class-change stubs and emits width patches', () => {
  const { streets, widthPatches } = corners.normalizeStreetWidths([
    street(11.7, [-60, 0], [-5, 0]),
    street(7.0, [-5, 0], [5, 0]),
    street(11.7, [5, 0], [60, 0]),
    street(11.7, [0, -40], [0, 40]),
  ]);
  assert.equal(streets[1].width, 11.7);
  assert.ok(widthPatches.length >= 1);
  assert.deepEqual(widthPatches[0][0], widthPatches[0].at(-1));
});

