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

test('a stop on another clock shows its own time and names the zone', () => {
  const { clock, set24h } = setup(london);
  const at = '2026-12-22T17:30:00Z';
  assert.equal(clock.time(at, 'Europe/London'), clock.time(at));
  // Lisbon keeps the same time as London, so there is nothing to tell apart.
  assert.equal(clock.time(at, 'Europe/Lisbon'), clock.time(at));
  assert.match(clock.time(at, 'Europe/Paris'), /^6:30\sp\.m\.\s(CET|GMT\+1)$/);
  set24h(true);
  assert.match(clock.time(at, 'Europe/Paris'), /^18:30\s(CET|GMT\+1)$/);
});

test('a trip that crosses time zones shows both clocks', () => {
  const { clock, set24h } = setup(london);
  set24h(true);
  const [start, end] = ['2026-12-22T09:31:00Z', '2026-12-22T11:57:00Z'];
  assert.match(clock.range(start, end, ['Europe/London', 'Europe/Paris']), /^09:31\sGMT – 12:57\s(CET|GMT\+1)$/);
  assert.equal(clock.range(start, end, ['Europe/London', 'Europe/Lisbon']), '09:31 – 11:57');
  assert.equal(clock.range(start, end, [undefined, null]), '09:31 – 11:57');
  // Still the same day in London, but already the next one in Paris.
  assert.match(clock.range('2026-12-22T21:00:00Z', '2026-12-22T23:30:00Z', ['Europe/London', 'Europe/Paris']),
    /^Dec\.? 22,? 21:00\sGMT – Dec\.? 23,? 00:30\s(CET|GMT\+1)$/);
});

test('a town page shows the town’s own time, whatever clock directions use', () => {
  const { clock, set24h } = setup(vancouver);
  const at = '2026-07-01T07:48:00Z';
  assert.equal(clock.timeIn(at, 'Asia/Taipei'), '3:48 p.m.');
  assert.equal(clock.time(at), '11:48 p.m.', 'the trip’s clock is as it was');
  set24h(true);
  assert.equal(clock.timeIn(at, 'Asia/Taipei'), '15:48');
});
