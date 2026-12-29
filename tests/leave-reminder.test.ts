import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let reminder: typeof import('../src/leave-reminder.ts');

before(async () => {
  (globalThis as Record<string, unknown>).document = new Window({ url: 'https://wayline.test/' }).document;
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  reminder = await server.ssrLoadModule('/src/leave-reminder.ts') as typeof reminder;
});
after(() => server?.close());

const trip = {
  start: '2027-03-01T08:40:00+02:00', end: '2027-03-01T09:00:00+02:00', destination: 'Gare; Centrale, Nord', arrival: '9:00 a.m.',
  link: 'https://wayline.test/#route=' + 'x'.repeat(120),
};

test('the calendar file says when to leave, where to, and links back to the trip', () => {
  const text = reminder.reminderCalendar(trip, Date.parse('2027-02-28T00:00:00Z'))!;
  const unfolded = text.replaceAll('\r\n ', '').split('\r\n');
  assert.ok(unfolded.includes('DTSTART:20270301T064000Z'));
  assert.ok(unfolded.includes('DTEND:20270301T070000Z'));
  assert.ok(unfolded.includes('SUMMARY:Leave for Gare\\; Centrale\\, Nord'));
  assert.ok(unfolded.includes('URL:' + trip.link));
  assert.ok(unfolded.includes('TRIGGER:-PT10M'));
  assert.match(unfolded.find((line) => line.startsWith('DESCRIPTION:Leave now'))!, /doesn’t adjust for traffic.*\\nhttps:/);
  assert.ok(text.split('\r\n').every((line) => Buffer.byteLength(line) <= 75));
});

test('a destination cannot add lines to the file, and unreadable times make none', () => {
  const text = reminder.reminderCalendar({ ...trip, destination: 'A\r\nBEGIN:VEVENT' })!;
  assert.equal(text.split('\r\n').filter((line) => line === 'BEGIN:VEVENT').length, 1);
  assert.equal(reminder.reminderCalendar({ ...trip, start: '' }), undefined);
  assert.match(reminder.reminderCalendar(trip, Date.parse(trip.start) - 300_000)!, /TRIGGER:-PT0M/);
});
