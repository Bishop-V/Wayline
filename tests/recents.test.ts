import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Place } from '../src/places.ts';

// The Recents panel: places grouped by day, ticked to copy their links or get directions, and kept in this browser.
let server: ViteDevServer;
let win: Window;
let recents: typeof import('../src/recents.ts');

const panel = `
  <div class="sidebar-recent-list" hidden></div>
  <div class="sidebar-recent-list" hidden></div>
  <section id="view-recents">
    <h1 id="recents-title" tabindex="-1">Recents</h1>
    <p id="recents-empty"></p>
    <div id="recents-groups"></div>
    <button type="button" id="recents-clear"></button>
    <div id="recents-actions">
      <button type="button" id="recents-copy" disabled></button>
      <button type="button" id="recents-directions" disabled></button>
      <button type="button" id="recents-select-all">Select all</button>
      <span id="recents-selection-status"></span>
    </div>
  </section>`;

const place = (id: string, name: string, point: [number, number], area?: string): Place =>
  ({ id, name, kind: 'cafe', point, area } as Place);
const lisbon = place('node/1', 'Café A Brasileira', [-9.1424, 38.7107], 'Lisbon, Portugal');
const tokyo = place('node/2', 'Shibuya Station', [139.7016, 35.658], 'Tokyo, Japan');
const vancouver = place('way/3', 'Stanley Park', [-123.1443, 49.3043], 'Vancouver, BC');

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event']) {
    Object.defineProperty(globals, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  recents = await server.ssrLoadModule('/src/recents.ts') as typeof recents;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});
beforeEach(() => {
  win.localStorage.clear();
  win.document.body.innerHTML = panel;
});

function setup() {
  const calls: { opened: Place[]; searched: string[]; routes: Place[][]; copied: Place[][] } = { opened: [], searched: [], routes: [], copied: [] };
  const api = recents.setupRecents({
    open: (opened) => calls.opened.push(opened),
    search: (query) => calls.searched.push(query),
    directions: (places) => calls.routes.push(places),
    copyLinks: (places) => calls.copied.push(places),
  });
  return { api, calls };
}
const doc = () => win.document as unknown as Document;
const boxes = () => [...doc().querySelectorAll<HTMLInputElement>('.recents-check input')];
const box = (name: string) => boxes().find((input) => input.getAttribute('aria-label') === 'Select ' + name)!;
function tick(name: string, checked = true) {
  const input = box(name);
  input.checked = checked;
  input.dispatchEvent(new win.Event('change') as unknown as Event);
}
const button = (id: string) => doc().getElementById(id) as HTMLButtonElement;

test('groups places by the day they were opened, newest first', () => {
  const now = new Date(2026, 11, 12, 15, 0).getTime();
  const at = (days: number, hour = 9) => new Date(2026, 11, 12 - days, hour).getTime();
  const groups = recents.groupRecents([
    { place: tokyo, viewed: at(3) },
    { place: lisbon, viewed: at(0, 8) },
    { place: vancouver, viewed: at(0, 14) },
    { place: place('n/4', 'Old', [0, 0]), viewed: at(40) },
    { place: place('n/5', 'Last month', [0, 0]), viewed: at(20) },
    { place: place('n/6', 'Yesterday late', [0, 0]), viewed: at(1, 23) },
  ], now);
  assert.deepEqual(groups.map((group) => [group.label, group.entries.map((entry) => entry.place.name)]), [
    ['Today', ['Stanley Park', 'Café A Brasileira']],
    ['Yesterday', ['Yesterday late']],
    ['Last 7 days', ['Shibuya Station']],
    ['Last 30 days', ['Last month']],
    ['Older', ['Old']],
  ]);
});

test('lists places with headings, and fills both side bars', () => {
  const { api } = setup();
  assert.equal(button('recents-empty').hidden, false);
  assert.equal(button('recents-actions').hidden, true);
  api.remember(lisbon);
  api.remember(tokyo);
  assert.equal(doc().querySelector('.recents-group h2')?.textContent, 'Today (2)');
  assert.deepEqual([...doc().querySelectorAll('.recents-text strong')].map((name) => name.textContent), ['Shibuya Station', 'Café A Brasileira']);
  assert.equal(doc().querySelector('.recents-text small')?.textContent, 'Tokyo, Japan');
  for (const rail of doc().querySelectorAll<HTMLElement>('.sidebar-recent-list')) {
    assert.equal(rail.hidden, false);
    assert.equal(rail.children.length, 2);
  }
  assert.equal(button('recents-empty').hidden, true);
  assert.equal(button('recents-actions').hidden, false);
  assert.deepEqual(api.places().map((item) => item.name), ['Shibuya Station', 'Café A Brasileira']);
  doc().querySelector<HTMLButtonElement>('.recents-open')!.click();
});

test('copy links and directions wait for a ticked place, and route in the order places were ticked', () => {
  const { api, calls } = setup();
  for (const item of [lisbon, tokyo, vancouver]) api.remember(item);
  assert.equal(button('recents-copy').disabled, true);
  assert.equal(button('recents-directions').disabled, true);
  tick('Café A Brasileira');
  tick('Stanley Park');
  assert.equal(button('recents-copy').disabled, false);
  assert.equal(button('recents-directions').disabled, false);
  assert.equal(button('recents-selection-status').textContent, '2 places selected');
  button('recents-directions').click();
  button('recents-copy').click();
  assert.deepEqual(calls.routes.map((route) => route.map((item) => item.name)), [['Café A Brasileira', 'Stanley Park']]);
  assert.deepEqual(calls.copied.map((list) => list.map((item) => item.name)), [['Café A Brasileira', 'Stanley Park']]);
  tick('Café A Brasileira', false);
  button('recents-directions').click();
  assert.deepEqual(calls.routes.at(-1)!.map((item) => item.name), ['Stanley Park']);
});

test('select all ticks every place, then clears them', () => {
  const { api } = setup();
  for (const item of [lisbon, tokyo]) api.remember(item);
  button('recents-select-all').click();
  assert.ok(boxes().every((input) => input.checked));
  assert.equal(button('recents-select-all').textContent, 'Clear selection');
  button('recents-select-all').click();
  assert.ok(boxes().every((input) => !input.checked));
  assert.equal(button('recents-copy').disabled, true);
});

test('directions stop at ten places, the most the directions form takes', () => {
  const { api } = setup();
  for (let index = 0; index < 11; index++) api.remember(place('node/' + (100 + index), 'Place ' + index, [index, index]));
  button('recents-select-all').click();
  assert.equal(button('recents-directions').disabled, true);
  assert.equal(button('recents-copy').disabled, false);
  tick('Place 0', false);
  assert.equal(button('recents-directions').disabled, false);
});

test('removing a place drops it from the list, the selection and storage', () => {
  const { api } = setup();
  for (const item of [lisbon, tokyo]) api.remember(item);
  tick('Shibuya Station');
  doc().querySelector<HTMLButtonElement>('[aria-label="Remove Shibuya Station from recents"]')!.click();
  assert.deepEqual(api.places().map((item) => item.name), ['Café A Brasileira']);
  assert.equal(button('recents-copy').disabled, true);
  const stored = JSON.parse(win.localStorage.getItem('wayline:recent-places')!) as { place: Place }[];
  assert.deepEqual(stored.map((entry) => entry.place.name), ['Café A Brasileira']);
  button('recents-clear').click();
  assert.deepEqual(api.places(), []);
  assert.equal(button('recents-empty').hidden, false);
});

test('keeps list searches such as ATM beside places, and runs them again', () => {
  const { api, calls } = setup();
  api.remember(lisbon);
  api.rememberSearch('ATM');
  api.rememberSearch('sushi', 'Japanese');
  api.rememberSearch('atm');
  assert.deepEqual([...doc().querySelectorAll('.recents-text strong')].map((name) => name.textContent), ['atm', 'sushi', 'Café A Brasileira']);
  assert.equal(doc().querySelectorAll('.recents-text small')[0]?.textContent, 'Japanese');
  assert.equal(boxes().length, 1);
  assert.equal(doc().querySelectorAll<HTMLElement>('.sidebar-recent-list')[0].children.length, 1);
  assert.deepEqual(api.places().map((item) => item.name), ['Café A Brasileira']);
  doc().querySelector<HTMLButtonElement>('.recents-open')!.click();
  assert.deepEqual(calls.searched, ['atm']);
  button('recents-select-all').click();
  assert.equal(button('recents-select-all').textContent, 'Clear selection');
  doc().querySelector<HTMLButtonElement>('[aria-label="Remove sushi from recents"]')!.click();
  assert.equal(doc().querySelectorAll('.recents-row').length, 2);
});

test('side bar names wrap only between words, and a word too wide for the rail is cut with "…"', () => {
  // One unit per letter, so the rail here is ten letters wide.
  const measure = (text: string) => [...text].length;
  assert.equal(recents.fitWords('Nose Hill Park Off-Leash Area', 10, measure), 'Nose Hill Park Off-Leash Area');
  assert.equal(recents.fitWords('Beddington', 10, measure), 'Beddington');
  assert.equal(recents.fitWords('Hauptbahnhofsvorplatz Süd', 10, measure), 'Hauptbahn… Süd');
  // A hyphen still lets a long name break after it, so only the part that is too wide is cut.
  assert.equal(recents.fitWords('Somerset-Bridlewood', 10, measure), 'Somerset-Bridlewood');
  assert.equal(recents.fitWords('Somerset-Bridlewoodstation', 10, measure), 'Somerset-Bridlewoo…');
  assert.equal(recents.fitWords('Anything', 0, measure), 'Anything');
});

test('the side bar shows a category place with its category icon on a tile in its colour, and a town plainly', () => {
  const { api } = setup();
  api.remember(lisbon);
  api.remember(place('relation/7', 'Kyoto', [135.768, 35.0116]));
  const tiles = [...doc().querySelectorAll<HTMLElement>('.sidebar-recent-list:first-child .sidebar-recent-picture')];
  assert.equal(tiles.length, 2);
  // Both are cafes in this fixture, so both get the food colour.
  assert.ok(tiles.every((tile) => tile.classList.contains('recent-category')));
  assert.ok(tiles[1].style.getPropertyValue('--poi-color'));
  const name = doc().querySelector<HTMLElement>('.sidebar-recent-name')!;
  assert.equal(name.dataset.name, 'Kyoto');
  api.remember({ ...place('relation/8', 'Lyon', [4.8357, 45.764]), kind: 'city' } as Place);
  const first = doc().querySelector<HTMLElement>('.sidebar-recent-picture')!;
  assert.equal(first.classList.contains('recent-category'), false);
  assert.equal(first.style.getPropertyValue('--poi-color'), '');
});

test('a photo found after a place opened becomes its tile without moving it', () => {
  const { api } = setup();
  api.remember(vancouver);
  api.remember(lisbon);
  const photo = { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Stanley_Park.jpg/960px-Stanley_Park.jpg' };
  api.setPhoto(vancouver, [photo as never]);
  assert.deepEqual(api.places().map(({ name }) => name), ['Café A Brasileira', 'Stanley Park']);
  const stored = JSON.parse(win.localStorage.getItem('wayline:recent-places')!) as { place?: { name: string }; photo?: string }[];
  assert.equal(stored.find((entry) => entry.place?.name === 'Stanley Park')?.photo, photo.url);
  assert.ok([...doc().querySelectorAll('img')].some((image) => image.getAttribute('src') === photo.url));
  // Only https pictures are kept.
  api.setPhoto(lisbon, [{ url: 'http://example.com/a.jpg' } as never]);
  assert.equal(JSON.parse(win.localStorage.getItem('wayline:recent-places')!)[0].photo, undefined);
});
