import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let results: typeof import('../src/place-results.ts');
let search: typeof import('../src/place-search.ts');

before(async () => {
  win = new Window({ url: 'http://localhost/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node']) {
    Object.defineProperty(globals, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  results = await server.ssrLoadModule('/src/place-results.ts') as typeof results;
  search = await server.ssrLoadModule('/src/place-search.ts') as typeof search;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

test('suggestionSubtitle disambiguates duplicate chain places with street, area, or distance in any city', () => {
  const origin: [number, number] = [-0.1276, 51.5072]; // London
  const bareCafeA = { name: 'Starbucks', kind: 'cafe', point: [-0.1200, 51.5072] as [number, number] };
  const bareCafeB = { name: 'Starbucks', kind: 'cafe', point: [-0.1000, 51.5072] as [number, number] };
  const subA = results.suggestionSubtitle(bareCafeA, origin, { disambiguate: true });
  const subB = results.suggestionSubtitle(bareCafeB, origin, { disambiguate: true });
  assert.notEqual(subA, subB);
  assert.match(subA, /^Café · \d+ m$/);
  assert.match(subB, /^Café · \d+\.\d km$/);

  const withArea = results.suggestionSubtitle(bareCafeA, origin, { area: 'Covent Garden', disambiguate: true });
  assert.match(withArea, /^Covent Garden · \d+ m$/);

  const withStreetAndArea = results.suggestionSubtitle(
    { ...bareCafeA, houseNumber: '12', street: 'Strand' },
    origin,
    { area: 'Westminster', disambiguate: true },
  );
  assert.equal(withStreetAndArea, '12 Strand, Westminster');

  // Do not repeat a neighbourhood's own name as its area subtitle.
  const neighbourhood = { name: 'Soho', kind: 'suburb', point: [-0.133, 51.513] as [number, number] };
  assert.match(results.suggestionSubtitle(neighbourhood, origin, { area: 'Soho' }), /^Suburb · \d+ m$/);
});

test('the words that were typed are bold in a suggested name, whatever their case or accents', () => {
  const html = (name: string, typed: string) => {
    const row = document.createElement('strong');
    row.append(...results.typedInBold(name, typed));
    return row.innerHTML.replaceAll(' class=""', '');
  };
  assert.equal(html('Waterfront Station', 'water'), '<b>Water</b>front Station');
  assert.equal(html('Café Crème', 'cafe cr'), '<b>Café</b> <b>Cr</b>ème');
  // Only at the start of a word, as that's where typing finds one.
  assert.equal(html('Bluewater', 'water'), 'Bluewater');
  assert.equal(html('Bluewater', ''), 'Bluewater');
});

const suggested = (id: string, name: string, kind: string, point: [number, number] = [0, 0]) => ({ id, name, kind, point });

test('suggestions that begin with what was typed come first, the best known of them leading', () => {
  const places = [
    suggested('1', 'Blue Water Cafe', 'restaurant'),
    suggested('2', 'Water Work', 'artwork'),
    suggested('3', 'Waterfront', 'station', [0.01, 0]),
    suggested('4', 'Waterfront', 'buffer_stop', [0.0101, 0]),
    suggested('5', 'Waterfront', 'station', [1, 0]),
  ];
  assert.deepEqual(search.orderSuggestions('water', places, 5).map(({ id }) => id), ['3', '5', '2', '1']);
  assert.deepEqual(search.orderSuggestions('water', places, 2).map(({ id }) => id), ['3', '5']);
  // With no name beginning that way, the server's order stands.
  assert.deepEqual(search.orderSuggestions('cafe', places.slice(0, 2), 5).map(({ id }) => id), ['1', '2']);
});

test('typing a kind of place offers it as a search', () => {
  const terms = new Map(Object.entries({
    coffee: { category: 'coffee' as const }, 'coffee shop': { category: 'coffee' as const },
    pizza: { cuisine: 'pizza' }, pitch: { kind: 'pitch' }, 'pizza food': { cuisine: 'pizza' },
  }));
  assert.deepEqual(search.suggestedSearches('Coffee', terms), ['coffee']);
  assert.deepEqual(search.suggestedSearches('cof', terms), ['coffee']);
  assert.deepEqual(search.suggestedSearches('pit', terms), ['pitch']);
  assert.deepEqual(search.suggestedSearches('pi', terms), []);
  assert.deepEqual(search.suggestedSearches('coffee house', terms), []);
});
