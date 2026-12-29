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

test('a town called exactly what was typed is suggested before the businesses named after it', () => {
  const town = (id: string, name: string, point: [number, number]) => ({ ...suggested(id, name, 'locality', point), source: 'world' as const });
  const shops = [
    suggested('1', 'Lund Bakery', 'bakery'), suggested('2', 'Lund Cycles', 'bicycle'), suggested('3', 'Lund Hall', 'events_venue'),
    suggested('4', 'Lund Optik', 'optician'), suggested('5', 'Lund Tyres', 'tyres'),
  ];
  const order = (places: import('../src/places.ts').Place[]) => search.orderSuggestions('lund', places, 5).map(({ id }) => id);
  assert.deepEqual(order([...shops, town('town', 'Lund', [0.1, 0])]), ['town', '1', '2', '3', '4']);
  // Also where a memorial or station in the town has its name.
  const station = suggested('station', 'Lund', 'station');
  assert.deepEqual(order([station, ...shops, town('town', 'Lund', [0.1, 0])]).slice(0, 2), ['town', 'station']);
  // A station here comes before a town of the same name far away, and part of a name isn't enough.
  assert.equal(order([station, ...shops, town('town', 'Lund', [80, 0])])[0], 'station');
  assert.equal(order([...shops, town('town', 'Lunde', [0.1, 0])])[0], '1');
});

test('a station is suggested before the bus stops named after it', () => {
  const station = (id: string, name: string, point: [number, number]) => ({ ...suggested(id, name, 'station', point), source: 'world' as const });
  const bays = [1, 2, 3].map((bay) => suggested('bay ' + bay, `Harbour Station Bay ${bay}`, 'bus_stop', [0, 0.001 * bay]));
  const order = (typed: string, places: import('../src/places.ts').Place[]) => search.orderSuggestions(typed, places, 4).map(({ id }) => id);
  // Often mapped without the word "station", so the name alone doesn't begin with what was typed.
  assert.deepEqual(order('harbour station', [...bays, station('rail', 'Harbour', [0.002, 0])]), ['rail', 'bay 1', 'bay 2', 'bay 3']);
  assert.equal(order('harbour station', [...bays, station('far', 'Harbour', [80, 0])])[0], 'bay 1');
  // The whole of what was typed also comes before names that only begin with it.
  assert.equal(order('harbour station', [...bays, suggested('loop', 'Harbour Station', 'bus_station')])[0], 'loop');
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

test('a landmark leads a nearer bike rental or stop of the same name, typed or searched', async () => {
  // Far from any indexed region, so only the places given count.
  const centre: [number, number] = [151.2150, -33.8570];
  const places: import('../src/places.ts').Place[] = [
    { id: 'rental', name: 'Opera Quay', kind: 'bicycle_rental', point: [151.2151, -33.8571] },
    { id: 'stop', name: 'Opera Quay', kind: 'bus_stop', point: [151.2152, -33.8572] },
    { id: 'sight', name: 'Opera Quay', kind: 'attraction', point: [151.2180, -33.8600] },
  ];
  assert.equal(search.orderSuggestions('opera quay', places, 5)[0].id, 'sight');
  const found = await search.searchPlaces('opera quay', centre, places);
  assert.equal(found[0].id, 'sight');
  // A sight far off lends its name to nothing here: the nearer place stays first.
  const far: import('../src/places.ts').Place[] = [places[0], { ...places[2], point: [151.2150, -33.6] }];
  assert.equal(search.orderSuggestions('opera quay', far, 5)[0].id, 'rental');
  assert.equal((await search.searchPlaces('opera quay', centre, far))[0].id, 'rental');
  // Seen from 100 km off the pair still keeps its order, and leaves a café close by where it was.
  const away: [number, number] = [151.2150, -34.76];
  assert.equal((await search.searchPlaces('opera quay', away, [places[0], places[2]]))[0].id, 'sight');
  const cafe: import('../src/places.ts').Place = { id: 'cafe', name: 'Opera Quay', kind: 'cafe', point: [151.2150, -34.761] };
  const ids = (found: import('../src/places.ts').Place[]) => found.map(({ id }) => id);
  assert.deepEqual(ids(await search.searchPlaces('opera quay', away, [places[2], places[0], cafe])), ['cafe', 'sight', 'rental']);
  assert.deepEqual(ids(search.orderSuggestions('opera quay', [cafe, places[0], places[2]], 5)), ['cafe', 'sight', 'rental']);
});
