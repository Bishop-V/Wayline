import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { countryAt, isPhoneKey, normalizePhone, normalizePhoneTags, phoneEntries } from '../src/phone.ts';

// The editor's checks import other editor files without extensions, so they load through Vite as in the app.
let server: ViteDevServer;
let phoneProblems: typeof import('../src/editor/validate.ts').phoneProblems;
before(async () => {
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true } });
  ({ phoneProblems } = await server.ssrLoadModule('/src/editor/validate.ts') as typeof import('../src/editor/validate.ts'));
});
after(async () => { await server?.close(); });

// Points in several countries, so the rules are checked well beyond one city.
const places = {
  vancouver: [-123.1207, 49.2827], newYork: [-73.9857, 40.7484], paris: [2.3522, 48.8566], berlin: [13.405, 52.52],
  rome: [12.4964, 41.9028], london: [-0.1276, 51.5072], tokyo: [139.6917, 35.6895], sydney: [151.2093, -33.8688],
  reykjavik: [-21.9426, 64.1466], sea: [-40, -45],
} as const;

test('the country comes from where the place is', () => {
  assert.equal(countryAt(places.vancouver), 'CA');
  assert.equal(countryAt(places.paris), 'FR');
  assert.equal(countryAt(places.tokyo), 'JP');
  assert.equal(countryAt(places.reykjavik), 'IS');
  assert.equal(countryAt(places.sea), undefined);
});

test('only the keys that hold phone numbers are tidied', () => {
  for (const key of ['phone', 'contact:phone', 'fax', 'contact:fax', 'mobile', 'contact:mobile']) assert.ok(isPhoneKey(key), key);
  for (const key of ['phone:FR', 'emergency:phone', 'website', 'name']) assert.ok(!isPhoneKey(key), key);
});

test('any normal way of typing a number is saved in the format OSM uses in that country', () => {
  const cases: [typed: string, place: keyof typeof places, saved: string][] = [
    ['1 855 326 1314', 'vancouver', '+1-855-326-1314'],
    ['(604) 873-7000', 'vancouver', '+1-604-873-7000'],
    ['604.873.7000', 'vancouver', '+1-604-873-7000'],
    ['+16048737000', 'vancouver', '+1-604-873-7000'],
    ['212-736-3100', 'newYork', '+1-212-736-3100'],
    ['01 23 45 67 89', 'paris', '+33 1 23 45 67 89'],
    ['0033 1 23 45 67 89', 'paris', '+33 1 23 45 67 89'],
    ['030 1234567', 'berlin', '+49 30 1234567'],
    ['06 6988 0000', 'rome', '+39 06 6988 0000'],
    ['020 7946 0958', 'london', '+44 20 7946 0958'],
    ['03-1234-5678', 'tokyo', '+81-3-1234-5678'],
    ['(02) 9374 4000', 'sydney', '+61 2 9374 4000'],
    ['551 1234', 'reykjavik', '+354 551 1234'],
  ];
  for (const [typed, place, saved] of cases) {
    assert.deepEqual(normalizePhone(typed, countryAt(places[place])), { value: saved }, `${typed} in ${place}`);
  }
});

test('a number from another country keeps its own format', () => {
  assert.deepEqual(normalizePhone('+44 20 7946 0958', 'CA'), { value: '+44 20 7946 0958' });
  assert.deepEqual(normalizePhone('+1 604 873 7000', 'FR'), { value: '+1-604-873-7000' });
});

test('extensions, phonewords and several numbers follow the wiki', () => {
  assert.deepEqual(normalizePhone('604-873-7000 x123', 'CA'), { value: '+1-604-873-7000 ext. 123' });
  assert.deepEqual(normalizePhone('030 1234567 ext 89', 'DE'), { value: '+49 30 1234567-89' });
  assert.deepEqual(normalizePhone('1-800-FLOWERS', 'US'), { value: '+1-800-356-9377' });
  assert.deepEqual(normalizePhone('604 873 7000; 604 873 7001', 'CA'), { value: '+1-604-873-7000;+1-604-873-7001' });
  assert.deepEqual(normalizePhone('604 873 7000, 604 873 7001', 'CA'), { value: '+1-604-873-7000;+1-604-873-7001' });
  assert.deepEqual(phoneEntries('a; b\nc'), ['a', 'b', 'c']);
});

test('numbers that can’t be right are refused in plain words instead of guessed', () => {
  assert.match(normalizePhone('311', 'CA').problem!, /too short to be a full phone number in Canada/);
  assert.match(normalizePhone('873-7000', 'CA').problem!, /isn’t a valid phone number in Canada/);
  assert.match(normalizePhone('call us', 'CA').problem!, /isn’t a phone number/);
  assert.match(normalizePhone('604 873 7000', undefined).problem!, /country code, starting with \+/);
  assert.deepEqual(normalizePhone('+1 604 873 7000', undefined), { value: '+1-604-873-7000' });
});

test('numbers already on OpenStreetMap are kept exactly as they are', () => {
  const before = { phone: '+1 604 873 7000', name: 'Café' };
  // Untouched: nothing changes, even though the old number uses spaces.
  assert.deepEqual(normalizePhoneTags({ phone: '+1 604 873 7000' }, before, places.vancouver), { tags: { phone: '+1 604 873 7000' }, problems: {} });
  // A second number is added: the first stays as it was, the new one is tidied.
  assert.deepEqual(normalizePhoneTags({ phone: '+1 604 873 7000; 604 873 7001' }, before, places.vancouver).tags,
    { phone: '+1 604 873 7000;+1-604-873-7001' });
  // Removing a number is not touched.
  assert.deepEqual(normalizePhoneTags({ phone: null }, before, places.vancouver).tags, { phone: null });
  const bad = normalizePhoneTags({ 'contact:phone': '12345' }, {}, places.paris);
  assert.match(bad.problems['contact:phone'], /in France/);
});

test('the full editor flags phone numbers it can’t save in the local format', () => {
  const node = (tags: Record<string, string>) => ({ type: 'node' as const, id: 'n-1', loc: [2.3522, 48.8566] as [number, number], tags });
  assert.deepEqual(phoneProblems(node({ phone: '+33 1 23 45 67 89' }), {}, places.paris), []);
  assert.match(phoneProblems(node({ phone: '12345' }), {}, places.paris)[0], /in France/);
  assert.match(phoneProblems(node({ phone: '+33123456789' }), {}, places.paris)[0], /Use \+33 1 23 45 67 89/);
  // An odd number that was already there and wasn't edited is left for its own mappers.
  assert.deepEqual(phoneProblems(node({ phone: '12345' }), { phone: '12345' }, places.paris), []);
});

test('an X inside a phoneword is part of the number, not an extension', () => {
  assert.deepEqual(normalizePhone('1-800-BOX1234', 'US'), { value: '+1-800-269-1234' });
  assert.deepEqual(normalizePhone('604-873-7000x123', 'CA'), { value: '+1-604-873-7000 ext. 123' });
});
