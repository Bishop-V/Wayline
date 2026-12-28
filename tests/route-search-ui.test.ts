import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Place, Point } from '../src/places.ts';

let server: ViteDevServer;
let win: Window;
let routeSearch: typeof import('../src/route-search.ts');
let originalFetch: typeof globalThis.fetch;
let valhallaBodies: Record<string, unknown>[] = [];
let routeDurations = new Map<string, { duration: number; distance: number }>();

function offsetPoint([lon, lat]: Point, eastMetres: number, northMetres: number): Point {
  const latDelta = northMetres / 111_195;
  const lonDelta = eastMetres / (111_195 * Math.cos(lat * Math.PI / 180));
  return [lon + lonDelta, lat + latDelta];
}

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MutationObserver', 'ResizeObserver']) {
    if ((win as unknown as Record<string, unknown>)[key] !== undefined) {
      Object.defineProperty(globals, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
    }
  }
  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === 'object' && input && 'url' in input ? input.url : String(input);
    if (url.endsWith('/api/valhalla/status')) {
      return Response.json({ version: '3.9.0' });
    }
    if (url.endsWith('/api/valhalla/route')) {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
      valhallaBodies.push(body);
      const locations = (body.locations ?? []) as { lon: number; lat: number }[];
      const middle = locations[1];
      const key = middle ? `${middle.lon.toFixed(3)},${middle.lat.toFixed(3)}` : '';
      const reply = routeDurations.get(key) ?? { duration: 1500, distance: 26_000 };
      return Response.json({ code: 'Ok', routes: [{ ...reply, legs: [] }] });
    }
    return new Response('not found', { status: 404 });
  };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  routeSearch = await server.ssrLoadModule('/src/route-search.ts') as typeof routeSearch;
});

after(async () => {
  globalThis.fetch = originalFetch;
  await server?.close();
  await win?.happyDOM.close();
});

beforeEach(() => {
  valhallaBodies = [];
  routeDurations.clear();
  win.document.body.replaceChildren();
});

test('searchAlongRoute finds fuel stations and free-text places in any city and skips behind during navigation', async () => {
  const start: Point = [-123.12, 49.28];
  const route = Array.from({ length: 24 }, (_, km) => offsetPoint(start, km * 1000, 0));
  const extraPlaces: Place[] = [
    { id: 'osm:node/1', name: 'Harbour Fuel', point: offsetPoint(start, 3_000, 50), kind: 'fuel' },
    { id: 'osm:node/2', name: 'Highway Fuel', point: offsetPoint(start, 14_000, 80), kind: 'fuel' },
    { id: 'osm:node/3', name: 'Valley Fuel', point: offsetPoint(start, 18_000, 600), kind: 'fuel' },
    { id: 'osm:node/4', name: 'Bridge Coffee', point: offsetPoint(start, 15_000, 120), kind: 'cafe' },
  ];

  const fuelAll = await routeSearch.searchAlongRoute({ query: 'Fuel', points: route, extraPlaces });
  assert.deepEqual(fuelAll.map((match) => match.place.name), ['Harbour Fuel', 'Highway Fuel', 'Valley Fuel']);

  const fuelAhead = await routeSearch.searchAlongRoute({ query: 'Fuel', points: route, fromAlong: 8_000, extraPlaces });
  assert.deepEqual(fuelAhead.map((match) => match.place.name), ['Highway Fuel', 'Valley Fuel']);

  const freeText = await routeSearch.searchAlongRoute({ query: 'Bridge Coffee', points: route, fromAlong: 8_000, extraPlaces });
  assert.deepEqual(freeText.map((match) => match.place.name), ['Bridge Coffee']);
});

test('refineDetoursWithValhalla asks Valhalla for real detours and re-ranks by added time', async () => {
  const start: Point = [-0.1276, 51.5072];
  const end = offsetPoint(start, 22_000, 0);
  const route = [start, end];
  const closeButSlow: Place = { id: 'osm:node/10', name: 'Slow Exit Fuel', point: offsetPoint(start, 10_000, 100), kind: 'fuel' };
  const fartherButFast: Place = { id: 'osm:node/11', name: 'Fast Ramp Fuel', point: offsetPoint(start, 12_000, 300), kind: 'fuel' };

  routeDurations.set(`${closeButSlow.point[0].toFixed(3)},${closeButSlow.point[1].toFixed(3)}`, { duration: 1500, distance: 23_500 });
  routeDurations.set(`${fartherButFast.point[0].toFixed(3)},${fartherButFast.point[1].toFixed(3)}`, { duration: 1290, distance: 22_400 });

  const initial = await routeSearch.searchAlongRoute({ query: 'fuel', points: route, extraPlaces: [closeButSlow, fartherButFast] });
  assert.equal(initial[0].place.name, 'Slow Exit Fuel');

  const refined = await routeSearch.refineDetoursWithValhalla(initial, {
    mode: 'CAR',
    origin: start,
    destinations: [end],
    baseDuration: 1200,
    baseDistance: 22_000,
  });

  assert.equal(valhallaBodies.length, 2);
  assert.equal(refined[0].place.name, 'Fast Ramp Fuel');
  assert.equal(refined[0].detourSeconds, 90);
  assert.equal(refined[0].detourMetres, 400);
  assert.equal(refined[1].place.name, 'Slow Exit Fuel');
  assert.equal(refined[1].detourSeconds, 300);
});

test('createRouteSearchPanel renders chips, searches along route, and adds a picked stop', async () => {
  const start: Point = [-123.12, 49.28];
  const route = Array.from({ length: 22 }, (_, km) => offsetPoint(start, km * 1000, 0));
  const fuel: Place = { id: 'osm:node/50', name: 'Pacific Fuel', point: offsetPoint(start, 11_000, 90), kind: 'fuel' };
  win.document.body.innerHTML = '<div id="route-along-host"></div>';
  const host = document.getElementById('route-along-host')!;

  const added: Place[] = [];
  routeSearch.createRouteSearchPanel(host, {
    route: () => ({ points: route }),
    mapPlaces: () => [fuel],
    addStop: (match) => added.push(match.place),
  });

  const chips = [...host.querySelectorAll<HTMLButtonElement>('.route-along-chip')];
  assert.deepEqual(chips.map((button) => button.textContent), ['Fuel', 'EV charging', 'Hotels', 'Food', 'Coffee', 'Toilets']);

  chips[0].click();
  let rows: HTMLButtonElement[] = [];
  for (let attempt = 0; attempt < 40; attempt++) {
    rows = [...host.querySelectorAll<HTMLButtonElement>('.route-along-row')];
    if (rows.length) break;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }

  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent ?? '', /Pacific Fuel/);
  rows[0].click();
  assert.deepEqual(added.map((place) => place.id), ['osm:node/50']);
});
