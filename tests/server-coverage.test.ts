// A site built for a Wayline server takes its area from that server, not from the region file built into it.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer, type ViteDevServer } from 'vite';
import region from '../config/region.json' with { type: 'json' };

let server: ViteDevServer;
let area: typeof import('../src/region.ts');
let trips: typeof import('../src/trip-coverage.ts');

const vancouver: [number, number] = [-123.1207, 49.2827];
const toronto: [number, number] = [-79.3832, 43.6532];
const calgary: [number, number] = [-114.0719, 51.0447];
const square = ([lon, lat]: [number, number], size = 1) => [[
  [lon - size, lat - size], [lon + size, lat - size], [lon + size, lat + size], [lon - size, lat + size], [lon - size, lat - size],
]];

before(async () => {
  (globalThis as Record<string, unknown>).document = { baseURI: 'https://maps.example.org/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
    define: { 'import.meta.env.WAYLINE_SERVER_DATA': 'true' },
  });
  area = await server.ssrLoadModule('/src/region.ts') as typeof area;
  trips = await server.ssrLoadModule('/src/trip-coverage.ts') as typeof trips;
});
after(async () => { await server?.close(); });

test('with no coverage stated, services are everywhere and no index is taken to be complete', () => {
  area.useServerCoverage({});
  for (const point of [vancouver, toronto, calgary]) {
    assert.ok(area.coverageAt(point, 'routing'));
    assert.equal(area.indexedAt(point), false);
    assert.equal(area.inRegion(point), false);
  }
  assert.equal(trips.coverageProblem([vancouver, toronto], 'CAR'), undefined);
});

test('a server’s stated coverage is used wherever it is, holes and all', () => {
  const hole = square(vancouver, 0.1)[0];
  area.useServerCoverage({
    coverage: { coordinates: [[square(vancouver)[0], hole], square(toronto)] },
    module_coverage: { routing: { coordinates: [square(toronto)] } },
  });
  assert.equal(area.indexedAt(vancouver), false, 'in the hole');
  assert.equal(area.indexedAt([vancouver[0] + 0.5, vancouver[1]]), true);
  assert.equal(area.indexedAt(toronto), true);
  assert.equal(area.indexedAt(calgary), false);
  // A module with its own area keeps to it.
  assert.ok(area.coverageAt(toronto, 'routing'));
  assert.equal(area.coverageAt([vancouver[0] + 0.5, vancouver[1]], 'routing'), undefined);
  assert.equal(trips.coverageProblem([toronto, toronto], 'CAR'), undefined);
  const problem = trips.coverageProblem([calgary, calgary], 'CAR')!;
  assert.doesNotMatch(problem.message, new RegExp(region.name));
});

test('the map can open on what a server states it covers', () => {
  area.useServerCoverage({});
  assert.equal(area.coveredBounds(), undefined);
  area.useServerCoverage({ coverage: { coordinates: [square(vancouver), square(toronto)] } });
  assert.deepEqual(area.coveredBounds()!.map(Math.round), [-124, 43, -78, 50]);
  // Coverage either side of the date line has no useful box.
  area.useServerCoverage({ coverage: { coordinates: [square([178, -17]), square([-178, -17])] } });
  assert.equal(area.coveredBounds(), undefined);
});

test('a server’s site names no built-in city’s clock', () => {
  area.useServerCoverage({});
  assert.equal(area.regionClockLabel(calgary), undefined);
});
