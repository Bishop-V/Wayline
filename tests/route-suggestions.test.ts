import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Place } from '../src/places.ts';

let server: ViteDevServer;
let win: Window;
let suggestions: typeof import('../src/route-suggestions.ts');
const originalFetch = globalThis.fetch;

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  for (const key of ['window', 'document', 'location', 'localStorage', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'Event']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  globalThis.fetch = async () => new Response('', { status: 404 });
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  suggestions = await server.ssrLoadModule('/src/route-suggestions.ts') as typeof suggestions;
});
after(async () => {
  globalThis.fetch = originalFetch;
  await server.close();
  await win.happyDOM.close();
});

test('Directions says nothing matches only once every search has answered', async () => {
  document.body.innerHTML = `<div id="route-endpoints"><div id="row"><button class="route-search"></button><input id="from"></div></div>
    <div id="route-suggestions" hidden><button id="route-location"></button><ul id="route-place-list"></ul><p id="route-suggestion-status"></p></div>`;
  const input = document.getElementById('from') as HTMLInputElement;
  let answer!: (places: Place[]) => void;
  const everywhere = new Promise<Place[]>((resolve) => { answer = resolve; });
  suggestions.createRouteSuggestions({
    inputs: { from: input }, endpoints: {}, recent: [], storeRecent: () => {}, recentSearches: () => [], savedPlaces: () => [],
    routeStops: () => ({ list: { length: 1 }, sides: () => ['from'], row: () => document.getElementById('row') }),
    biasPoint: () => [-114, 51], geocodeEverywhere: () => ({ local: Promise.resolve([]), all: everywhere }),
    renderSuggestions: () => {}, deviceLocation: async () => undefined, deviceLocationLabel: 'Your location',
    isDeviceEndpoint: () => false, setEndpoint: () => {}, setStatus: () => {}, resetRoute: () => {},
    planSelectedEndpoints: () => false, mark: () => {},
  } as unknown as Parameters<typeof suggestions.createRouteSuggestions>[0]).bind('from');
  const status = () => document.getElementById('route-suggestion-status')!.textContent;

  input.value = 'zzz nowhere';
  input.dispatchEvent(new Event('input'));
  assert.equal(status(), 'Searching…');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(status(), 'Searching…');
  answer([]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(status(), 'No matching places.');
});
