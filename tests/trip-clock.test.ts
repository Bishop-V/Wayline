import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let clocks: typeof import('../src/trip-clock.ts');

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  clocks = await server.ssrLoadModule('/src/trip-clock.ts') as typeof clocks;
});

after(async () => { await server?.close(); });

type Point = [number, number];
const vancouver: Point = [-123.12, 49.28];
const london: Point = [-0.13, 51.5];
// A fixed offset where no clock changes are planned, and a zone with a summer time change.
const zoneAt = ([lon]: Point) => lon < -100 ? 'Etc/GMT+8' : 'Europe/London';

function setup(start: Point = vancouver) {
  let use24h = false;
  const clock = clocks.createTripClock(zoneAt, start, () => use24h);
  return { clock, set24h: (value: boolean) => { use24h = value; clock.refresh(); } };
}

test('times use the clock where the trip starts, and follow the 24-hour setting', () => {
  const { clock, set24h } = setup();
  const at = '2026-12-22T17:30:00Z';
  assert.match(clock.time(at), /^9:30\sa\.m\.$/);
  clock.useZoneAt(london);
  assert.match(clock.time(at), /^5:30\sp\.m\.$/);
  set24h(true);
  assert.equal(clock.time(at), '17:30');
});

test('a trip that ends on another day shows both dates', () => {
  const { clock, set24h } = setup();
  set24h(true);
  assert.equal(clock.range('2026-12-22T17:30:00Z', '2026-12-22T19:00:00Z'), '09:30 – 11:00');
  assert.match(clock.range('2026-12-23T06:30:00Z', '2026-12-23T09:00:00Z'), /^Dec\.? 22,? 22:30 – Dec\.? 23,? 01:00$/);
});

test('a local date and time turns into the right instant, including across a clock change', () => {
  const { clock } = setup(london);
  assert.equal(clock.localDateTime(Date.parse('2026-12-22T17:30:00Z')), '2026-12-22T17:30');
  assert.equal(clock.instant('2026-12-22T09:30'), '2026-12-22T09:30:00.000Z');
  assert.equal(clock.instant('2027-07-01T09:30'), '2027-07-01T08:30:00.000Z');
  assert.throws(() => clock.instant('2027-03-28T01:30'), /valid date and time/);
  assert.throws(() => clock.instant('2026-13-45T25:99'), /Choose a date and time/);
});
