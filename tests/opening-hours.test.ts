import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let placeHours: typeof import('../src/place-hours.ts');
before(async () => {
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true } });
  placeHours = await server.ssrLoadModule('/src/place-hours.ts') as typeof import('../src/place-hours.ts');
});
after(async () => { await server?.close(); });

test('parses weekday opening hours and leaves the weekend closed', () => {
  assert.deepEqual(placeHours.parseWeeklyHours('Mo-Fr 09:00-17:00'), [
    [],
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
    [{ start: 540, end: 1020 }],
    [],
  ]);
});

test('parses a day range that wraps through the end of the week', () => {
  assert.deepEqual(placeHours.parseWeeklyHours('Fr-Mo 10:00-12:00'), [
    [{ start: 600, end: 720 }],
    [{ start: 600, end: 720 }],
    [],
    [],
    [],
    [{ start: 600, end: 720 }],
    [{ start: 600, end: 720 }],
  ]);
});

test('parses opening hours that cross midnight', () => {
  assert.deepEqual(placeHours.parseWeeklyHours('Sa 22:00-02:00')?.[6], [{ start: 1320, end: 1560 }]);
});

test('parses multiple opening periods on one day', () => {
  assert.deepEqual(placeHours.parseWeeklyHours('10:00-14:00,16:00-20:00')?.[3], [
    { start: 600, end: 840 },
    { start: 960, end: 1200 },
  ]);
});

test('a later closed-day rule overrides an earlier opening period', () => {
  assert.deepEqual(placeHours.parseWeeklyHours('Mo-Su 08:00-20:00; Su off')?.[0], []);
});

test('parses a full day as a single 24-hour period', () => {
  assert.deepEqual(placeHours.parseWeeklyHours('Mo 00:00-24:00')?.[1], [{ start: 0, end: 1440 }]);
});

test('rejects unsupported or invalid opening hours', () => {
  assert.equal(placeHours.parseWeeklyHours('Mo-Fr 9am-5pm'), undefined);
  assert.equal(placeHours.parseWeeklyHours('PH off'), undefined);
  assert.equal(placeHours.parseWeeklyHours('Mo 10:00-10:00'), undefined);
});

test('formats 24-hour times, including times beyond midnight', () => {
  assert.equal(placeHours.formatTime(1560, true), '02:00');
  assert.equal(placeHours.formatTime(570, true), '09:30');
});

test('a week with holiday hours shows as a table, with the holidays at the end', () => {
  const monday = new Date('2026-12-28T18:00:00Z');
  const week = placeHours.holidaySchedule('Mo-Fr 09:00-17:00; PH off', monday, true, 'America/Winnipeg')!;
  assert.deepEqual(week.map(({ day, hours }) => [day, hours]), [
    ['Monday', '09:00–17:00'], ['Tuesday', '09:00–17:00'], ['Wednesday', '09:00–17:00'], ['Thursday', '09:00–17:00'],
    ['Friday', '09:00–17:00'], ['Saturday', 'Closed'], ['Sunday', 'Closed'], ['Public holidays', 'Closed'],
  ]);
  assert.equal(week[0].current, true);
  const shared = placeHours.holidaySchedule('Mo-Sa 08:00-20:00; PH,Su 10:00-16:00', monday, true, 'America/Winnipeg')!;
  assert.equal(shared.find(({ day }) => day === 'Sunday')?.hours, '10:00–16:00');
  assert.equal(shared.at(-1)?.hours, '10:00–16:00');
  assert.equal(placeHours.holidaySchedule('24/7; PH off', monday, true, 'America/Winnipeg')?.[0].hours, 'Open 24 hours');
});

test('hours that say more than a week and holidays stay as they are written', () => {
  for (const value of ['Mo-Fr 09:00-17:00', 'PH off', 'Mo-Fr 09:00-17:00; PH off; easter off', 'Mo-Fr 09:00-17:00; PH -1 day off',
    'Mo-Fr 09:00-17:00; SH Mo-Fr 10:00-12:00', 'Mo-Fr 09:00-17:00; Dec 25 off; PH off']) {
    assert.equal(placeHours.holidaySchedule(value, new Date(), true, 'America/Winnipeg'), undefined, value);
  }
  assert.equal(placeHours.holidaySchedule('Mo-Fr 09:00-17:00; PH off', new Date(), true, null), undefined);
});
