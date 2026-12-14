import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Point } from '../src/places.ts';

let server: ViteDevServer;
let measure: typeof import('../src/map-measure.ts');

before(async () => {
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  measure = await server.ssrLoadModule('/src/map-measure.ts');
});

after(async () => { await server.close(); });

test('pathLength includes the closing segment when closed with 3+ points', () => {
  const triangle: Point[] = [
    [-114.07, 51.045],
    [-114.06, 51.045],
    [-114.06, 51.055],
  ];
  const open = measure.pathLength(triangle, false);
  const closed = measure.pathLength(triangle, true);
  const closingEdge = measure.distanceBetween(triangle[2], triangle[0]);
  assert.ok(Math.abs((closed - open) - closingEdge) < 1e-6);
  // Fewer than 3 points never adds a closing edge.
  assert.equal(measure.pathLength(triangle.slice(0, 2), true), measure.pathLength(triangle.slice(0, 2), false));
});

test('polygonArea computes accurate geodesic area for a square in any city', () => {
  // ~1 km × 1 km square at mid-latitude (51°N)
  const lat0 = 51.0;
  const dLat = 1000 / 111_195;
  const dLon = 1000 / (111_195 * Math.cos((lat0 * Math.PI) / 180));
  const square: Point[] = [
    [0, lat0],
    [dLon, lat0],
    [dLon, lat0 + dLat],
    [0, lat0 + dLat],
  ];
  const area = measure.polygonArea(square);
  // Expect ~1,000,000 m² within 0.5%
  assert.ok(area > 995_000 && area < 1_005_000, `expected ~1e6 m², got ${area}`);
  assert.equal(measure.polygonArea(square.slice(0, 2)), 0);
});

test('polygonArea handles polygons crossing the antimeridian', () => {
  const box: Point[] = [
    [179.99, 0],
    [-179.99, 0],
    [-179.99, 0.02],
    [179.99, 0.02],
  ];
  const area = measure.polygonArea(box);
  // 0.02° × 0.02° at equator ≈ 2.224 km × 2.224 km ≈ 4.95 km²
  assert.ok(area > 4_800_000 && area < 5_100_000, `expected ~4.95e6 m², got ${area}`);
});

test('formatMeasuredArea and formatShortMeasuredDistance format metric and imperial units cleanly', () => {
  assert.equal(measure.formatMeasuredArea(25_314.89, 'kilometers'), '25,314.89 m² (272,487.21 ft²)');
  assert.equal(measure.formatMeasuredArea(25_314.89, 'miles'), '272,487.21 ft² (25,314.89 m²)');
  assert.equal(measure.formatMeasuredArea(5_000_000, 'kilometers'), '5.00 km² (1.93 mi²)');
  assert.equal(measure.formatMeasuredArea(5_000_000, 'miles'), '1.93 mi² (5.00 km²)');
  assert.equal(measure.formatShortMeasuredDistance(4800, 'kilometers'), '4.80 km');
  assert.equal(measure.formatShortMeasuredDistance(4800, 'miles'), '2.98 mi');
  assert.equal(measure.formatMeasuredDistance(500, 'kilometers'), '500 m (0.31 mi)');
});
