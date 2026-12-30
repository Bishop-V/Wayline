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
  document.body.innerHTML = `<section id="view-route"><div id="route-endpoints"><div id="row"><button class="route-search"></button><input id="from"></div></div>
    <div id="route-suggestions" hidden><button id="route-location"></button><ul id="route-place-list"></ul><p id="route-suggestion-status"></p></div></section>`;
  const input = document.getElementById('from') as HTMLInputElement;
  let answer!: (places: Place[]) => void;
  const everywhere = new Promise<Place[]>((resolve) => { answer = resolve; });
  suggestions.createRouteSuggestions({
    inputs: { from: input }, endpoints: {}, recent: [], storeRecent: () => {}, recentSearches: () => [], savedPlaces: () => [],
    routeStops: () => ({ list: { length: 1 }, sides: () => ['from'], row: () => document.getElementById('row') }),
    biasPoint: () => [-114, 51], geocodeEverywhere: () => ({ local: Promise.resolve([]), all: everywhere }),
    renderSuggestions: () => {}, deviceLocation: async () => undefined, deviceLocationLabel: 'Your location',
    isDeviceEndpoint: () => false, setEndpoint: () => {}, setStatus: () => {}, resetRoute: () => {},
    plan: () => {}, mark: () => {},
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

test('Enter goes to the next empty stop, then plans, and moving on to another control puts the list away', () => {
  document.body.innerHTML = `<section id="view-route"><div id="route-endpoints">
      <div id="from-row"><button class="route-search"></button><input id="from"></div>
      <div id="to-row"><button class="route-search"></button><input id="to"></div></div>
    <div id="route-suggestions" hidden><button id="route-location"></button><ul id="route-place-list"></ul><p id="route-suggestion-status"></p></div>
    <button id="options"></button></section>`;
  const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const inputs = { from: byId<HTMLInputElement>('from'), to: byId<HTMLInputElement>('to') };
  let planned = 0;
  const list = suggestions.createRouteSuggestions({
    inputs, endpoints: {}, recent: [], storeRecent: () => {}, recentSearches: () => [], savedPlaces: () => [],
    routeStops: () => ({ list: { length: 1 }, sides: () => ['from', 'to'], row: (side: string) => byId(side + '-row') }),
    biasPoint: () => [0, 0], geocodeEverywhere: () => ({ local: Promise.resolve([]), all: Promise.resolve([]) }),
    renderSuggestions: () => {}, deviceLocation: async () => undefined, deviceLocationLabel: 'Your location',
    isDeviceEndpoint: () => false, setEndpoint: () => {}, setStatus: () => {}, resetRoute: () => {},
    plan: () => { planned++; }, mark: () => {},
  } as unknown as Parameters<typeof suggestions.createRouteSuggestions>[0]);
  list.bind('from');
  list.bind('to');
  const enter = (input: HTMLInputElement) =>
    input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }) as unknown as Event);

  inputs.from.focus();
  inputs.from.value = 'Harbour';
  enter(inputs.from);
  assert.equal(document.activeElement, inputs.to);
  assert.equal(list.side(), 'to');
  assert.equal(planned, 0);

  inputs.to.value = 'Market';
  enter(inputs.to);
  assert.equal(planned, 1);

  byId('options').focus();
  assert.equal(list.side(), undefined);
  assert.equal(byId('route-suggestions').hidden, true);
});

test('a list whose field takes the focus back during a press elsewhere stays open', async () => {
  document.body.innerHTML = `<section id="view-route"><div id="route-endpoints"><div id="from-row"><button class="route-search"></button><input id="from"></div></div>
    <div id="route-suggestions" hidden><button id="route-location"></button><ul id="route-place-list"></ul><p id="route-suggestion-status"></p></div>
    <button id="options"></button></section>`;
  const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const input = byId<HTMLInputElement>('from');
  suggestions.createRouteSuggestions({
    inputs: { from: input }, endpoints: {}, recent: [], storeRecent: () => {}, recentSearches: () => [], savedPlaces: () => [],
    routeStops: () => ({ list: { length: 1 }, sides: () => ['from'], row: () => byId('from-row') }),
    biasPoint: () => [0, 0], geocodeEverywhere: () => ({ local: Promise.resolve([]), all: Promise.resolve([]) }),
    renderSuggestions: () => {}, deviceLocation: async () => undefined, deviceLocationLabel: 'Your location',
    isDeviceEndpoint: () => false, setEndpoint: () => {}, setStatus: () => {}, resetRoute: () => {},
    plan: () => {}, mark: () => {},
  } as unknown as Parameters<typeof suggestions.createRouteSuggestions>[0]).bind('from');
  const pointer = (type: string) => byId('options').dispatchEvent(new win.Event(type, { bubbles: true }) as unknown as Event);
  const open = () => !byId('route-suggestions').hidden;
  const later = () => new Promise((resolve) => setTimeout(resolve, 10));

  input.focus();
  assert.ok(open());
  pointer('pointerdown');
  byId('options').focus();
  input.focus();
  pointer('pointerup');
  await later();
  assert.ok(open());

  pointer('pointerdown');
  byId('options').focus();
  pointer('pointerup');
  await later();
  assert.ok(!open());
});
