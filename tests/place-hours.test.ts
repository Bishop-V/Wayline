import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let hours: typeof import('../src/place-hours.ts');

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  hours = await server.ssrLoadModule('/src/place-hours.ts') as typeof hours;
});

after(async () => {
  await server?.close();
});

test('parses weekday schedules and closed days', () => {
  assert.deepEqual(hours.parseWeeklyHours('Mo-Fr 09:00-17:00; Sa 10:00-14:00; Su off'), [
    [],
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
    [{ start: 600, end: 840 }],
  ]);
});

test('parses wrapped day ranges, overnight hours, and multiple periods', () => {
  const week = hours.parseWeeklyHours('Fr-Mo 22:30-02:15,08:00-09:00');
  assert.ok(week);
  for (const day of [0, 1, 5, 6]) {
    assert.deepEqual(week[day], [{ start: 1350, end: 1575 }, { start: 480, end: 540 }]);
  }
  for (const day of [2, 3, 4]) assert.deepEqual(week[day], []);
});

test('later rules replace earlier hours for the same day', () => {
  assert.deepEqual(hours.parseWeeklyHours('Mo-Su 09:00-17:00; We off; We 10:00-12:00'), [
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
    [{ start: 600, end: 720 }],
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
  ]);
});

test('rejects malformed or out-of-range weekly hours', () => {
  for (const value of [
    '', 'Monday 09:00-17:00', 'Mo 09:60-17:00', 'Mo 09:00-09:00',
    'Mo 24:00-25:00', 'Mo 09:00-48:00', 'Mo 09:00-17:00; invalid',
  ]) {
    assert.equal(hours.parseWeeklyHours(value), undefined, value);
  }
});

test('formats 12-hour times across midnight and noon', () => {
  for (const [minutes, expected] of [
    [0, '12 a.m.'], [9 * 60, '9 a.m.'], [12 * 60, '12 p.m.'],
    [13 * 60 + 5, '1:05 p.m.'], [23 * 60 + 59, '11:59 p.m.'], [24 * 60, '12 a.m.'],
  ] as const) {
    assert.equal(hours.formatTime(minutes, false), expected);
  }
});

test('formats zero-padded 24-hour times and wraps at midnight', () => {
  for (const [minutes, expected] of [
    [0, '00:00'], [9 * 60 + 5, '09:05'], [12 * 60, '12:00'],
    [23 * 60 + 59, '23:59'], [24 * 60, '00:00'],
  ] as const) {
    assert.equal(hours.formatTime(minutes, true), expected);
  }
});
