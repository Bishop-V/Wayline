import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { BrowseQuery, Place, Point } from '../src/places.ts';

let server: ViteDevServer;
let win: Window;
let module: typeof import('../src/search-panel.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'DOMParser']) {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  module = await server.ssrLoadModule('/src/search-panel.ts') as typeof module;
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

const place = (id: string, name: string, source: Place['source'] = 'osm', point: Point = [0, 0]): Place => ({
  id,
  name,
  kind: 'Cafe',
  point,
  source,
});

function setup(options: {
  onMap?: (point: Point) => boolean;
  searchPlaces?: () => Promise<Place[]>;
  geocodeAll?: () => Promise<Place[]>;
  worldwide?: Place[];
  area?: { name: string; what: string; point: Point; bounds: [Point, Point]; places: Place[] };
  terms?: never;
  framed?: Point[][];
  view?: [Point, Point];
  firstPhoneNumber?: (value: string) => string | undefined;
  drafting?: boolean;
} = {}) {
  win.document.body.innerHTML = `<div id="search-dock">
    <input id="search-input" value="">
    <ul id="live-search-matches"></ul>
    <p id="live-search-credit" hidden></p>
    <select id="browse-price"><option value="">Any price</option><option value="1">$</option></select>
    <select id="browse-cuisine"><option value="">Any cuisine</option></select>
    <select id="browse-type"><option value="">All types</option></select>
  </div>
  <aside id="results-panel">
    <section id="view-explore">
      <div id="place-detail" hidden></div>
      <h1 id="place-heading" hidden></h1>
      <p id="explore-status"></p>
      <ul id="place-list"></ul>
      <button id="results-back-to-top" type="button" hidden></button>
      <input id="refresh-search" type="checkbox">
      <span id="search-result-count"></span>
      <span id="browse-count" hidden></span>
    </section>
  </aside>`;

  const resultsPanel = win.document.getElementById('results-panel') as unknown as HTMLElement;
  const panel = win.document.getElementById('view-explore') as unknown as HTMLElement;
  const searchInput = win.document.getElementById('search-input') as unknown as HTMLInputElement;
  const liveSearchMatches = win.document.getElementById('live-search-matches') as unknown as HTMLElement;
  const liveSearchCredit = win.document.getElementById('live-search-credit') as unknown as HTMLElement;
  const browsePrice = win.document.getElementById('browse-price') as unknown as HTMLSelectElement;
  const browseCuisine = win.document.getElementById('browse-cuisine') as unknown as HTMLSelectElement;
  const browseType = win.document.getElementById('browse-type') as unknown as HTMLSelectElement;

  let submittedSearch: string | undefined;
  let activeBrowse: BrowseQuery | undefined;
  let browseLocation: { point: Point; name?: string } | undefined;
  let currentSearch: AbortController | undefined;
  let selected: Place | undefined;
  const calls: string[] = [];
  const selectedPlaces: Place[] = [];
  const remembered: string[] = [];
  const searched: string[] = [];

  const searchPanel = module.createSearchPanel(panel, {
    resultsPanel,
    searchInput,
    liveSearchMatches,
    liveSearchCredit,
    browsePrice,
    browseCuisine,
    browseType,
    wideBrowsePane: () => false,
    map: () => options.framed && ({
      fitPoints: (points: Point[]) => { options.framed!.push(points); },
      browseViewport: () => options.view && { mapBounds: options.view, bounds: options.view, center: [0, 0], zoom: 14 },
      namedPlacesNearby: () => [],
    } as never),
    hoverPreview: () => undefined,
    isExploreView: () => true,
    isPanelCollapsed: () => false,
    hasFullResults: () => true,
    draftingSearch: () => options.drafting ?? false,
    submittedSearch: () => submittedSearch,
    setSubmittedSearch: (query) => { submittedSearch = query; },
    searchBeforePlace: () => undefined,
    finishPlaceLoading: () => undefined,
    clock24h: () => false,
    activeBrowse: () => activeBrowse,
    setActiveBrowse: (query) => { activeBrowse = query; },
    browseLocation: () => browseLocation,
    setBrowseLocation: (location) => { browseLocation = location; },
    nearbySearchArea: () => undefined,
    currentSearch: () => currentSearch,
    setCurrentSearch: (controller) => { currentSearch = controller; },
    biasPoint: () => [0, 0],
    distanceOrigin: () => undefined,
    onMap: options.onMap ?? (() => true),
    coverageAt: () => true,
    deviceLocation: async () => undefined,
    cancelInitialLocationCentering: () => {},
    beginSearchLoading: () => () => {},
    selectedPlace: () => selected,
    syncResultPins: () => { calls.push('syncResultPins'); },
    syncResultsMode: () => { calls.push('syncResultsMode'); },
    syncSearchPanelToggle: () => {},
    syncSearchExtras: () => { calls.push('syncSearchExtras'); },
    syncNearbySearchControl: () => {},
    syncAreaButton: () => { calls.push('syncAreaButton'); },
    syncBrowseFilters: () => {},
    updateBrowse: (query) => { activeBrowse = query; },
    browseCuisineLabel: (cuisine) => cuisine,
    searchFor: (query) => { searched.push(query); },
    selectSearchResult: (value) => { selectedPlaces.push(value); },
    selectPlace: (value) => { selectedPlaces.push(value); },
    openDirectMatch: () => { calls.push('openDirectMatch'); },
    directionsTo: () => { calls.push('directionsTo'); },
    rememberSearch: (query) => { remembered.push(query); },
    areaAt: async () => undefined,
    firstPhoneNumber: options.firstPhoneNumber ?? (() => undefined),
    placesWorldwide: async () => options.worldwide ?? [],
    geocodeEverywhere: () => ({
      local: Promise.resolve([]),
      all: options.geocodeAll ? options.geocodeAll() : Promise.resolve([]),
      area: Promise.resolve(options.area),
    }),
    searchPlaces: options.searchPlaces ?? (async () => []),
    browseCandidates: async () => [],
    loadBrowseTerms: async () => options.terms
      ?? (new Map() as never),
    placeDetails: async (value) => value,
    placeRating: async () => undefined,
    placeRatings: async () => () => undefined,
    worldSuggestions: async () => [],
  });

  return {
    searchPanel,
    searchInput,
    liveSearchMatches,
    liveSearchCredit,
    calls,
    selectedPlaces,
    remembered,
    searched,
    browse: () => activeBrowse,
    location: () => browseLocation,
    setSubmittedSearch: (query: string | undefined) => { submittedSearch = query; },
    setSelected: (value: Place | undefined) => { selected = value; },
    text: (id: string) => win.document.getElementById(id)!.textContent,
    hidden: (id: string) => (win.document.getElementById(id) as unknown as HTMLElement).hidden,
  };
}

test('displayBrowse renders cards, counts, end-of-list marker and Photon credit', () => {
  const { searchPanel, calls, text } = setup();
  const a = place('1', 'Bean One', 'osm');
  const b = place('2', 'Bean Two', 'world');

  searchPanel.displayBrowse([a, b], true);
  assert.equal(text('browse-count'), '2 places');
  assert.equal(searchPanel.pins.length, 2);
  assert.equal(searchPanel.ranked.length, 2);
  assert.ok(calls.includes('syncResultPins'));
  const end = win.document.querySelector('.results-end');
  assert.ok(end);
  assert.match(end.textContent!, /You've reached the end of the list\./);
  assert.match(end.textContent!, /Photon/);
});

test('every listed place shows whether it is open, also when only the server can read its hours', async () => {
  const { searchPanel } = setup();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => Response.json(String(input).endsWith('/meta')
    ? { server: {} } : { open: { status: 'open', changes_at: '2100-01-01T17:00:00Z' } });
  try {
    searchPanel.displayBrowse(Array.from({ length: 12 }, (_, index) => ({
      ...place(`cafe${index}`, `Cafe ${index}`), osm: `node/${index + 1}`, openingHours: 'Mo-Su 09:00-17:00; PH off',
    })));
    const open = () => win.document.querySelectorAll('#place-list .hours-open').length;
    for (let wait = 0; wait < 100 && open() < 12; wait++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(open(), 12);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a phone number in a listed place stays on one line', async () => {
  const { searchPanel } = setup({ firstPhoneNumber: (value) => value });
  searchPanel.displayBrowse([{ ...place('1', 'Bean One'), phone: '+81 3-1234-5678' }]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(win.document.querySelector('#place-list .browse-phone')?.textContent, '+81 3-1234-5678');
  const styles = await readFile(new URL('../src/styles/search.css', import.meta.url), 'utf8');
  assert.match(styles, /\.browse-phone \{ display: inline-block; max-width: 100%; \}/);
});

test('the desktop browse filter bar leaves room for the account button even with a place sheet open', async () => {
  const styles = await readFile(new URL('../src/styles/search.css', import.meta.url), 'utf8');
  const rules = [...styles.matchAll(/#browse-filter-bar\s*\{[^}]*max-width:[^;]+;/g)].map((m) => m[0]);
  const desktop = rules.filter((rule) => rule.includes('--map-content-left'));
  assert.equal(desktop.length, 2);
  for (const rule of desktop) assert.match(rule, /--account-button-space/);
});

test('syncSelection marks the open selected browse card as aria-current', () => {
  const { searchPanel, setSelected } = setup();
  const a = place('1', 'Bean One');
  const b = place('2', 'Bean Two');
  searchPanel.displayBrowse([a, b], true);

  setSelected(b);
  (win.document.getElementById('place-detail') as unknown as HTMLElement).hidden = false;
  searchPanel.syncSelection();

  const buttons = win.document.querySelectorAll('.browse-place');
  assert.equal(buttons[0].getAttribute('aria-current'), null);
  assert.equal(buttons[1].getAttribute('aria-current'), 'true');
});

test('displayPlaces sets heading, clears ranked state and hides back-to-top', () => {
  const { searchPanel, searchInput, text, hidden } = setup();
  searchInput.value = 'park';
  searchPanel.displayPlaces('Search results', [place('1', 'Central Park')]);

  assert.equal(text('place-heading'), 'Search results');
  assert.equal(hidden('place-heading'), false);
  assert.equal(hidden('results-back-to-top'), true);
  assert.equal(searchPanel.ranked.length, 0);
  assert.equal(searchPanel.pins.length, 1);
});

test('displayLiveMatches toggles Photon credit and syncs search extras', () => {
  const { searchPanel, liveSearchCredit, calls } = setup();
  searchPanel.displayLiveMatches([place('1', 'Local')]);
  assert.equal(liveSearchCredit.hidden, true);
  searchPanel.displayLiveMatches([place('2', 'Distant', 'world')]);
  assert.equal(liveSearchCredit.hidden, false);
  assert.equal(calls.filter((entry) => entry === 'syncSearchExtras').length, 2);
});

test('suggested searches come before places, keep the list to five and run when pressed', () => {
  const { searchPanel, searchInput, liveSearchMatches, searched } = setup();
  searchInput.value = 'coffee';
  searchPanel.displayLiveMatches(Array.from({ length: 6 }, (_, index) => place(String(index), `Coffee ${index}`)), ['coffee']);
  const rows = [...liveSearchMatches.querySelectorAll('button')];
  assert.deepEqual(rows.map(({ textContent }) => textContent!.trim().slice(0, 8)), ['coffee', 'Coffee 0', 'Coffee 1', 'Coffee 2', 'Coffee 3']);
  rows[0].click();
  assert.deepEqual(searched, ['coffee']);
});

test('run handles coordinate searches inside and outside the map', async () => {
  const inside = setup({ onMap: () => true });
  inside.searchInput.value = '38.7223, -9.1393';
  await inside.searchPanel.run(true, false, false, true);
  assert.equal(inside.selectedPlaces.length, 1);
  assert.equal(inside.text('explore-status'), '');

  const outside = setup({ onMap: () => false });
  outside.searchInput.value = '38.7223, -9.1393';
  await outside.searchPanel.run(true, false, false, true);
  assert.equal(outside.selectedPlaces.length, 0);
  assert.equal(outside.text('explore-status'), 'These coordinates are outside the map.');
});

test('run shows empty-state status when a submitted text search has no matches', async () => {
  const { searchPanel, searchInput, setSubmittedSearch, text, hidden } = setup();
  searchInput.value = 'no-such-place';
  setSubmittedSearch('no-such-place');
  await searchPanel.run(true);
  assert.equal(hidden('place-heading'), true);
  assert.equal(text('explore-status'), 'Can’t find “no-such-place”. Check the spelling, or try adding a city.');
  assert.equal(text('search-result-count'), '');
});

const newWestminster = (places: Place[], what = 'fedex') => ({
  name: 'New Westminster', what, point: [-122.91, 49.21] as Point,
  bounds: [[-122.96, 49.16], [-122.87, 49.24]] as [Point, Point], places,
});

test('a search naming an area lists what is found there', async () => {
  const fedex = place('1', 'FedEx Office', 'world');
  const { searchPanel, setSubmittedSearch, text, remembered } = setup({ area: newWestminster([fedex]) });
  setSubmittedSearch('fedex new westminster');
  await searchPanel.run(true);
  assert.equal(text('place-heading'), 'Search results in New Westminster');
  assert.equal(text('explore-status'), '');
  assert.deepEqual(searchPanel.ranked.map(({ name }) => name), ['FedEx Office']);
  assert.deepEqual(remembered, ['fedex new westminster']);
});

test('an area with nothing by that name says so instead of listing its namesakes', async () => {
  const { searchPanel, setSubmittedSearch, text } = setup({
    area: newWestminster([]),
    geocodeAll: async () => [place('2', 'New Westminster Police', 'world')],
  });
  setSubmittedSearch('fedex new westminster');
  await searchPanel.run(true);
  assert.equal(text('explore-status'), 'No matches for “fedex” in New Westminster.');
  assert.equal(searchPanel.ranked.length, 0);
});

test('a kind of place in an area becomes the category search there', async () => {
  const terms = new Map([['coffee', { category: 'coffee' }]]) as never;
  const { searchPanel, setSubmittedSearch, browse, location } = setup({ area: newWestminster([], 'coffee'), terms });
  setSubmittedSearch('coffee new westminster');
  await searchPanel.run(true);
  assert.equal(browse()?.category, 'coffee');
  assert.deepEqual(location(), { point: [-122.91, 49.21], name: 'New Westminster' });
});

test('the map goes to what was found in the named area, or to the area when nothing was', async () => {
  for (const found of [[place('1', 'FedEx Office', 'world')], []]) {
    const framed: Point[][] = [];
    const area = newWestminster(found);
    const { searchPanel, setSubmittedSearch } = setup({ area, framed });
    setSubmittedSearch('fedex new westminster');
    await searchPanel.run(false, true);
    assert.deepEqual(framed, [found.length ? found.map(({ point }) => point) : area.bounds]);
  }
});

test('the map stays by the best result instead of zooming out to namesakes in other cities', async () => {
  const [near, across, faraway] = [
    place('1', 'Market Hall', 'osm', [0.01, 0]), place('2', 'Market Hall', 'osm', [0.3, 0]), place('3', 'Market Hall', 'osm', [9, 0]),
  ];
  const goesTo = (places: Place[], view?: [Point, Point]) => {
    const framed: Point[][] = [];
    setup({ framed, view }).searchPanel.frameResults(places);
    return framed[0];
  };
  assert.deepEqual(goesTo([near, across, faraway]), [near.point, across.point]);
  // What was already in view stays in view, and a best result far away is where the map goes.
  assert.deepEqual(goesTo([near, faraway], [[-10, -10], [10, 10]]), [near.point, faraway.point]);
  assert.deepEqual(goesTo([faraway, near]), [faraway.point, near.point]);
});

test('a place called what was typed is searched for, not a kind of place spelled almost like it', async () => {
  const terms = new Map([['parks', { category: 'parks' }]]) as never;
  const search = async (typed: string, worldwide: Place[]) => {
    const { searchPanel, searchInput, browse } = setup({ terms, worldwide });
    searchInput.value = typed;
    await searchPanel.run(true, false, false, true);
    return browse()?.category;
  };
  assert.equal(await search('paris', [place('1', 'Paris', 'world')]), undefined);
  // With nothing called that, it was a slip, and a word spelled right needs no asking.
  assert.equal(await search('parkz', [place('1', 'Parkz Cafe')]), 'parks');
  assert.equal(await search('parks', [place('1', 'Parks')]), 'parks');
});

test('category chip strip clears the full scroll arrow button with a fade mask instead of hard half-clipping', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../src/styles/search.css', import.meta.url), 'utf8');
  assert.match(css, /mask-image:\s*linear-gradient\(/);
  assert.match(css, /--chip-clip-right:\s*calc\(var\(--chip-height\)\s*\+/);
  assert.match(css, /--chip-fade-right:/);
});

test('directions placeholder uses compact sizing and browse results footer elevates over scrolling cards', async () => {
  const { readFileSync } = await import('node:fs');
  const directionsCss = readFileSync(new URL('../src/directions.css', import.meta.url), 'utf8');
  assert.match(directionsCss, /\.route-field input::placeholder\s*\{[^}]*font-size:\s*0\.8125rem/);
  assert.match(directionsCss, /@media\s*\(width > 600px\)\s*\{\s*\.route-endpoints \.route-field input\s*\{\s*font-size:\s*0\.875rem/);
  const searchCss = readFileSync(new URL('../src/styles/search.css', import.meta.url), 'utf8');
  assert.match(searchCss, /\.search-results-controls\s*\{[^}]*box-shadow:/);
  assert.match(searchCss, /& #place-list\s*\{[^}]*scroll-padding-bottom:/);
});

test('suggestions that arrive again leave each unchanged row in place, so a tap on it isn’t lost', async () => {
  let found = [place('1', 'Bean One'), place('2', 'Bean Two')];
  const { searchPanel, liveSearchMatches, searchInput } = setup({ drafting: true, searchPlaces: async () => found });
  searchInput.value = 'bean';
  const rows = () => [...liveSearchMatches.children];
  await searchPanel.loadSuggestions('bean');
  const first = rows();
  assert.equal(first.length, 2);
  await searchPanel.loadSuggestions('bean');
  assert.ok(rows().every((row, index) => row === first[index]));

  found = [found[0], place('3', 'Bean Three')];
  await searchPanel.loadSuggestions('bean');
  assert.equal(rows()[0], first[0]);
  assert.notEqual(rows()[1], first[1]);
  assert.match(rows()[1].textContent!, /Bean Three/);

  found = [found[0]];
  await searchPanel.loadSuggestions('bean');
  assert.equal(rows().length, 1);
});
