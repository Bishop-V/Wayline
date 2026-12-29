import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let rows: typeof import('../src/place-rows.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'SVGElement']) {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  rows = await server.ssrLoadModule('/src/place-rows.ts') as typeof rows;
  const time = await server.ssrLoadModule('/src/region-time.ts') as typeof import('../src/region-time.ts');
  await time.loadTimeZones();
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

type Place = import('../src/places.ts').Place;
// A place in the middle of the ocean, so its hours use a time zone that no coverage area overrides.
const place = (extra: Partial<Place> = {}) => ({ id: 'osm:node:1', osm: 'node/1', name: 'Harbour Light Cafe', kind: 'cafe', point: [-30, 0], ...extra }) as Place;

function setup(options: { suggest?: boolean; server?: import('../src/place-hours.ts').ServerOpenState } = {}) {
  const copies: string[] = [];
  let use24h = false;
  const made = rows.createPlaceRows({
    copy: (value) => { copies.push(value); },
    use24h: () => use24h,
    suggestHours: () => options.suggest ? () => { copies.push('suggest'); } : undefined,
    serverOpenState: async () => options.server,
  });
  const list = win.document.createElement('ul') as unknown as HTMLElement;
  win.document.body.replaceChildren(list as unknown as Node);
  return { ...made, list, copies, set24h: (value: boolean) => { use24h = value; } };
}

test('phone numbers read and copy in a familiar form, with extensions and descriptions', () => {
  assert.deepEqual([...rows.phoneNumbers('+1 403 555 0100 ext. 12; +44 20 7946 0958 "Bookings"')], [
    { text: '(403) 555-0100 ext. 12', number: '(403) 555-0100 ext. 12' },
    { text: '+44 20 7946 0958 (Bookings)', number: '+44 20 7946 0958' },
  ]);
  assert.deepEqual([...rows.phoneNumbers('call the front desk')], [{ text: 'call the front desk', number: 'call the front desk' }]);
});

test('a description preview is its first sentence, cut at a word near 125 characters', () => {
  assert.equal(rows.descriptionPreview('A small café by the harbour.  It opened in 1920.'), 'A small café by the harbour.');
  const long = rows.descriptionPreview('A ' + 'very '.repeat(40) + 'long sentence.');
  assert.ok(long.length <= 125 && long.endsWith('…'), long);
});

test('address, website and phone rows copy what they show', () => {
  const { list, copies, addCopyDetailRow, addWebsiteRow, addPhoneRows } = setup();
  addCopyDetailRow(list, 'map-pin', 'Address', '4 Quay Road');
  addWebsiteRow(list, new URL('https://www.example.com/menu'));
  addPhoneRows(list, '+1 403 555 0100');
  assert.equal(list.querySelector('.detail-website-link span')!.textContent, 'example.com');
  for (const button of list.querySelectorAll<HTMLButtonElement>('button')) button.click();
  assert.deepEqual(copies, ['4 Quay Road', 'https://www.example.com/menu', '(403) 555-0100']);
  assert.equal(list.querySelector('.detail-copy-button')!.getAttribute('aria-label'), 'Copy address: 4 Quay Road');
});

test('opening hours show the week, follow the 24-hour setting and offer new hours when edits are open', () => {
  const { list, addHoursRow, redrawHours, set24h, copies } = setup({ suggest: true });
  addHoursRow(list, 'Mo-Su 08:00-18:00', place());
  const hours = list.querySelector('details.detail-hours')!;
  assert.equal(hours.querySelectorAll('.detail-schedule > div').length, 7);
  assert.match(hours.textContent!, /8\s?a\.m\./);
  set24h(true);
  redrawHours(win.document as unknown as ParentNode);
  assert.match(hours.textContent!, /08:00/);
  (hours.querySelector('.hours-suggest') as HTMLButtonElement).click();
  assert.deepEqual(copies, ['suggest']);
});

test('a place open around the clock says so in one row', () => {
  const { list, addHoursRow } = setup();
  addHoursRow(list, '24/7', place());
  assert.equal(list.querySelector('.hours-open')!.textContent, 'Open 24 hours');
  assert.equal(list.querySelector('details'), null);
});

test('hours too complex to read ask the server whether the place is open', async () => {
  const { list, addHoursRow } = setup({ server: { open: true } as import('../src/place-hours.ts').ServerOpenState });
  addHoursRow(list, 'Mo-Fr 09:00-17:00; PH off; easter off', place());
  const hours = list.querySelector('details.detail-hours')!;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(hours.textContent!.length > 0);
});

test('hours with a holiday rule show the week as a table, not as map data text', () => {
  const { list, addHoursRow } = setup();
  addHoursRow(list, 'Mo-Fr 09:00-17:00; PH off', place());
  const rowsShown = [...list.querySelectorAll('.detail-schedule > div')];
  assert.equal(rowsShown.length, 8);
  assert.equal(rowsShown.at(-1)?.textContent, 'Public holidaysClosed');
  assert.ok(!list.textContent!.includes('PH'));
});

test('a row with a plain label has its icon first', () => {
  const list = win.document.createElement('ul') as unknown as HTMLElement;
  const row = rows.addDetailRow(list, 'tag', 'Also known as The Light');
  assert.equal(row.textContent, 'Also known as The Light');
  assert.ok(row.firstElementChild?.classList.contains('lucide'));
});

test('outside the region, opening hours redraw once the time zone table loads', async () => {
  const fresh = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  try {
    const freshRows = await fresh.ssrLoadModule('/src/place-rows.ts') as typeof rows;
    const freshTime = await fresh.ssrLoadModule('/src/region-time.ts') as typeof import('../src/region-time.ts');
    const made = freshRows.createPlaceRows({
      copy: () => {},
      use24h: () => true,
      suggestHours: () => undefined,
      serverOpenState: async () => undefined,
    });
    const list = win.document.createElement('ul') as unknown as HTMLElement;
    win.document.body.replaceChildren(list as unknown as Node);
    const taipei = place({ point: [121.56, 25.03] });
    const now = new Date('2026-07-15T04:00:00Z');
    const label = made.openingHoursLabel('Mo-Su 10:00-18:00', taipei.point, now);
    made.addHoursRow(list, 'Mo-Su 10:00-18:00', taipei);
    const hours = list.querySelector('details.detail-hours')!;
    assert.equal(hours.dataset.hoursZone, '-');
    assert.equal(label?.dataset.hoursZone, '-');
    await freshTime.loadTimeZones();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(hours.dataset.hoursZone, 'Asia/Taipei');
    assert.equal(hours.querySelectorAll('.detail-schedule > div').length, 7);
    assert.equal(label?.dataset.hoursZone, 'Asia/Taipei');
    assert.equal(label?.hidden, false);
    assert.match(label?.textContent ?? '', /^Open/);
  } finally {
    await fresh.close();
  }
});

test('copy rows stay highlighted and keep icons visible only for hover or keyboard focus', () => {
  const css = readFileSync(new URL('../src/styles/place.css', import.meta.url), 'utf8');
  assert.match(css, /\.detail-website:is\(:hover, :has\(:focus-visible\)\)\s*\{\s*background:\s*var\(--soft\);/);
  assert.match(css, /\.detail-copy-row:not\(:hover\):not\(:has\(:focus-visible\)\)/);
  assert.doesNotMatch(css, /\.detail-(?:website|copy-row)[^\{]*:focus-within/);
});

