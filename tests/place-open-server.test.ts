import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let hours: typeof import('../src/place-hours.ts');
let places: typeof import('../src/places.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  globals.document = win.document;
  globals.localStorage = win.localStorage;
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  hours = await server.ssrLoadModule('/src/place-hours.ts');
  places = await server.ssrLoadModule('/src/places.ts');
});

after(async () => {
  await server.close();
  await win.happyDOM.close();
});

function answering(status: number, body: unknown, seen: string[] = []): typeof fetch {
  return async (input) => {
    seen.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
}

// 10:30 in a place seven hours behind UTC, on Friday 18 December 2026.
const now = new Date('2026-12-18T17:30:00Z');

test('says when the server says a place closes, in the place\'s own clock', () => {
  assert.deepEqual(hours.serverHoursStatus({ status: 'open', changes_at: '2026-12-18T17:00:00-07:00' }, now), {
    open: true, temporarilyClosed: false, transition: 'Closes 5 p.m.', schedule: [],
  });
  assert.equal(hours.serverHoursStatus({ status: 'open', changes_at: '2026-12-18T17:00:00-07:00' }, now, true)?.transition, 'Closes 17:00');
});

test('names the day a place opens again when it isn\'t today', () => {
  assert.equal(hours.serverHoursStatus({ status: 'closed', changes_at: '2026-12-19T09:00:00-07:00' }, now)?.transition, 'Opens 9 a.m. tomorrow');
  assert.equal(hours.serverHoursStatus({ status: 'closed', changes_at: '2026-12-21T09:30:00-07:00' }, now)?.transition, 'Opens 9:30 a.m. Monday');
});

test('reads "today" in the place\'s clock, not the device\'s', () => {
  // Already Saturday 03:30 in Tokyo, so a change at 09:00 there is today, not tomorrow.
  assert.equal(hours.serverHoursStatus({ status: 'closed', changes_at: '2026-12-19T09:00:00+09:00' }, new Date('2026-12-18T18:30:00Z'))?.transition, 'Opens 9 a.m.');
});

test('says nothing when the server can\'t tell or its answer is out of date', () => {
  assert.equal(hours.serverHoursStatus({ status: 'unknown', comment: 'by appointment' }, now), undefined);
  assert.equal(hours.serverHoursStatus({ status: 'open', changes_at: '2026-12-18T10:00:00-07:00' }, now), undefined);
  assert.equal(hours.serverHoursStatus({ status: 'open', changes_at: 'soon' }, now), undefined);
});

test('gives open or closed alone when it doesn\'t change in the next week', () => {
  assert.deepEqual(hours.serverHoursStatus({ status: 'closed' }, now), { open: false, temporarilyClosed: false, transition: '', schedule: [] });
});

test('asks this site\'s server whether a place is open', async () => {
  const seen: string[] = [];
  const state = await places.serverOpenState({ id: 'cafe', osm: 'node/42' }, {
    fetch: answering(200, { id: 'osm:node:42', open: { status: 'open', changes_at: '2026-12-18T17:00:00-07:00' } }, seen),
  });
  assert.deepEqual(state, { status: 'open', changes_at: '2026-12-18T17:00:00-07:00' });
  assert.equal(seen.length, 1);
  assert.equal(new URL(seen[0]).pathname, '/api/wayline/v1/places/osm%3Anode%3A42');
});

test('gives nothing when the server lacks the place or the place isn\'t from OpenStreetMap', async () => {
  const notFound = { type: '/api/wayline/v1/problems/not-found', title: 'Not found', status: 404 };
  assert.equal(await places.serverOpenState({ id: 'cafe', osm: 'node/42' }, { fetch: answering(404, notFound) }), undefined);
  assert.equal(await places.serverOpenState({ id: 'cafe', osm: 'node/42' }, { fetch: answering(200, { id: 'osm:node:42' }) }), undefined);
  const seen: string[] = [];
  assert.equal(await places.serverOpenState({ id: 'stop-7' }, { fetch: answering(200, {}, seen) }), undefined);
  assert.deepEqual(seen, []);
});

test('on the eve of a clock change, tomorrow is still tomorrow in the place\'s own time zone', () => {
  // 23:30 on the Saturday before clocks go forward in Paris; the place opens at 9 the next morning, after the change.
  const eve = new Date('2027-03-27T22:30:00Z');
  const state = { status: 'closed' as const, changes_at: '2027-03-28T09:00:00+02:00' };
  assert.equal(hours.serverHoursStatus(state, eve, false, 'Europe/Paris')?.transition, 'Opens 9 a.m. tomorrow');
});

test('a trailing semicolon in opening hours is read like none', () => {
  assert.deepEqual(hours.parseWeeklyHours('Mo-Fr 09:00-17:00;'), hours.parseWeeklyHours('Mo-Fr 09:00-17:00'));
  assert.notEqual(hours.parseWeeklyHours('Mo-Fr 09:00-17:00;'), undefined);
});
