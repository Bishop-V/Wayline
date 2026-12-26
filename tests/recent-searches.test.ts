import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

type Place = import('../src/places.ts').Place;
type RecentSearch = import('../src/recent-searches.ts').RecentSearch;
let win: Window;
let server: ViteDevServer;
let module: typeof import('../src/recent-searches.ts');
before(async () => {
  win = new Window({ url: 'http://localhost/' });
  for (const key of ['window', 'document', 'HTMLElement', 'localStorage', 'location']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
  });
  module = await server.ssrLoadModule('/src/recent-searches.ts') as typeof module;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

const harbour: Place = { id: 'osm:node/5', osm: 'node/5', name: 'Harbour Café', kind: 'cafe', point: [174.77, -41.29], area: 'Wellington' };
function setup(kept: unknown = []) {
  const picked: RecentSearch[] = [];
  let stored: RecentSearch[] | undefined;
  let removed = 0;
  const panel = document.createElement('div');
  const searches = module.createRecentSearches({
    panel, read: () => kept, store: (next) => { stored = next; }, pick: (entry) => { picked.push(entry); }, removed: () => { removed += 1; }, more: () => {},
  });
  return { panel, searches, picked, stored: () => stored, removed: () => removed };
}

test('the newest search comes first, once, and twenty are kept', () => {
  const { searches, stored } = setup('not a list');
  for (let index = 0; index < 22; index++) searches.remember({ query: 'search ' + index });
  searches.remember({ query: 'SEARCH 10' });
  assert.equal(searches.all().length, 20);
  assert.deepEqual(searches.all()[0], { query: 'SEARCH 10' });
  assert.equal(searches.all().filter((entry) => 'query' in entry && entry.query.toLowerCase() === 'search 10').length, 1);
  assert.equal(stored(), searches.all());
});

test('a place takes the place of the words that found it', () => {
  const { searches } = setup([{ query: 'harbour café' }, { query: 'ferry' }]);
  searches.remember({ place: harbour });
  assert.deepEqual(searches.all(), [{ place: harbour }, { query: 'ferry' }]);
  searches.forgetQuery('Ferry');
  assert.deepEqual(searches.all(), [{ place: harbour }]);
});

test('the list shows five, picks one again and removes one', () => {
  const { panel, searches, picked, removed, stored } = setup([{ place: harbour }, ...[1, 2, 3, 4, 5].map((n) => ({ query: 'query ' + n }))]);
  searches.render();
  const rows = () => [...panel.querySelectorAll('.recent-search-item')];
  assert.equal(rows().length, 5);
  assert.ok(rows()[0].textContent!.includes('Wellington'));
  rows()[1].querySelector<HTMLButtonElement>('button:not(.recent-search-remove)')!.click();
  assert.deepEqual(picked, [{ query: 'query 1' }]);
  rows()[0].querySelector<HTMLButtonElement>('.recent-search-remove')!.click();
  assert.equal(removed(), 1);
  assert.equal(stored()!.length, 5);
  assert.ok(!panel.textContent!.includes('Harbour'));
  assert.ok(panel.lastElementChild!.textContent!.includes('More from recent history'));
});
