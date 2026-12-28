import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Place } from '../src/places.ts';

// Loaded through Vite, as the app's modules read its environment.
let server: ViteDevServer;
let directMatch: typeof import('../src/place-search.ts').directMatch;
let parseBrowseQuery: typeof import('../src/place-search.ts').parseBrowseQuery;
before(async () => {
  const win = new Window({ url: 'http://127.0.0.1:5173/' });
  for (const key of ['window', 'document', 'location', 'localStorage']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true } });
  ({ directMatch, parseBrowseQuery } = await server.ssrLoadModule('/src/place-search.ts') as typeof import('../src/place-search.ts'));
});
after(() => server?.close());

const at = (id: string, name: string, point: [number, number], extra: Partial<Place> = {}): Place =>
  ({ id, name, point, kind: 'restaurant', ...extra });
const here: [number, number] = [-114.07, 51.05];

test('a search that is exactly one place’s name opens that place', () => {
  const tower = at('a', 'Calgary Tower', [-114.063, 51.044], { kind: 'attraction' });
  assert.equal(directMatch('calgary tower', here, [tower, at('b', 'Calgary Tower Gift Shop', [-114.063, 51.0441])]), tower);
  assert.equal(directMatch('The Calgary Tower', here, [tower]), tower);
  assert.equal(directMatch('calgary tow', here, [tower]), undefined);
});

test('other names a place is known by open it too', () => {
  const airport = at('a', 'Calgary International Airport', [-114.01, 51.13], { kind: 'aerodrome', aliases: ['YYC'] });
  assert.equal(directMatch('YYC', here, [airport]), airport);
});

test('a chain’s branches close together keep the list', () => {
  const branches = [at('a', 'Tim Hortons', [-114.07, 51.05]), at('b', 'Tim Hortons', [-114.08, 51.06])];
  assert.equal(directMatch('tim hortons', here, branches), undefined);
});

test('a namesake far away does not stop the nearby place from opening', () => {
  const near = at('a', 'Riverside Park', [-114.07, 51.051], { kind: 'park' });
  const far = at('b', 'Riverside Park', [-79.38, 43.65], { kind: 'park' });
  assert.equal(directMatch('riverside park', here, [far, near]), near);
});

test('the same place from two sources counts once', () => {
  const station = at('a', 'Brentwood', [-114.1323, 51.0866], { kind: 'station' });
  const stop = at('motis:1', 'Brentwood', [-114.1325, 51.0867], { kind: 'station', source: 'motis' });
  assert.equal(directMatch('brentwood', here, [station, stop]), station);
});

test('kinds of place are searches for a list, even if a place has that name', () => {
  const terms = new Map([['atm', { kind: 'atm' }], ['atms', { kind: 'atm' }]]);
  assert.deepEqual(parseBrowseQuery('ATM', terms), { kind: 'atm', nearMe: false, openNow: false });
  for (const words of ['24 hour ATM', 'ATM open 24 hours', '24/7 atm', '24h ATM']) {
    assert.deepEqual(parseBrowseQuery(words, terms), { kind: 'atm', allDay: true, nearMe: false, openNow: false }, words);
  }
  assert.equal(parseBrowseQuery('24 Hour Fitness', terms), undefined, 'a name with the words in it is still a name');
});
