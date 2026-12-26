import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { MapView } from '../src/map-renderer.ts';

let server: ViteDevServer;
let window: Window;
let trips: typeof import('../src/vehicle-trips.ts');
const globals = ['window', 'document', 'WebSocket', 'fetch'] as const;
const originals = globals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

class QuietSocket extends EventTarget {
  static readonly OPEN = 1;
  static last: QuietSocket;
  readyState = 0;
  constructor() { super(); QuietSocket.last = this; }
  send() {}
  close() { this.readyState = 3; }
}

const stop = (name: string, minute: number) => ({ name, location: [5.3 + minute / 1000, 60.39], departure: `2026-12-14T18:0${minute}:00Z` });
const trip = {
  source: {}, providers: [{ name: 'MOTIS' }], trip_id: 't', duration_s: 300,
  start_time: '2026-12-14T18:00:00Z', end_time: '2026-12-14T18:05:00Z',
  legs: [{ mode: 'BUS', duration_s: 300, start_time: '2026-12-14T18:00:00Z', end_time: '2026-12-14T18:05:00Z',
    from: stop('North Gate', 0), to: stop('Harbour', 5), intermediate_stops: [stop('Market', 2)], shape: '' }],
};

before(async () => {
  window = new Window({ url: 'https://maps.example.org/wayline/' });
  Object.assign(globalThis, {
    window, document: window.document, WebSocket: QuietSocket,
    fetch: async (input: URL) => input.pathname.endsWith('/transit/trips/20261214_18%3A00_city_9')
      ? Response.json(trip) : new Response('{}', { status: 404 }),
  });
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, watch: null, ws: false },
  });
  trips = await server.ssrLoadModule('/src/vehicle-trips.ts') as typeof trips;
});
after(async () => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  await window.happyDOM.close();
  await server.close();
});

test('a picked vehicle shows its stops and route, and closing removes both', async () => {
  const panel = document.createElement('section');
  const routes: unknown[] = [];
  const rings: unknown[] = [];
  const picker = trips.setupVehicleTrips(() => ({
    setRoute: (journey?: unknown) => routes.push(journey),
    setSelectedVehicle: (vehicle?: { location: unknown; icon: string; bearing: number }) => rings.push(vehicle && [vehicle.location, vehicle.icon, vehicle.bearing]),
  } as unknown as MapView), {
    panel, show: () => {}, close: () => {},
    routeTime: (value) => Object.assign(document.createElement('time'), { textContent: value }),
  });
  await picker.open({ id: 'v', location: [5.3, 60.39], route: '1', headsign: 'Harbour', trip: '20261214_18:00_city_9', icon: 'wayline-vehicle-bus', bearing: 90 });
  assert.equal(panel.querySelector('h1')!.textContent, 'Line 1 to Harbour');
  assert.deepEqual([...panel.querySelectorAll('li span')].map((name) => name.textContent), ['North Gate', 'Market', 'Harbour']);
  assert.ok(routes.at(-1));
  assert.deepEqual(rings.at(-1), [[5.3, 60.39], 'wayline-vehicle-bus', 90]);

  await picker.open({ id: 'w', location: [5.3, 60.39], route: '', icon: '', bearing: 0 });
  assert.match(panel.textContent!, /trip isn’t known/);
  assert.equal(routes.at(-1), undefined);

  picker.stop();
  assert.equal(panel.textContent, '');
  assert.equal(rings.at(-1), undefined);
});

test('a route that fails to load is not called unknown', async (t) => {
  const panel = document.createElement('section');
  const picker = trips.setupVehicleTrips(() => undefined, {
    panel, show: () => {}, close: () => {}, routeTime: () => document.createElement('time'),
  });
  const answer = { status: 503 };
  const problem = (slug: string) => async () => Response.json(
    { type: 'https://wayline.example/problems/' + slug, title: slug, status: answer.status }, { status: answer.status });
  const fetching = t.mock.method(globalThis, 'fetch', problem('unavailable'));
  await picker.open({ route: '1', trip: 'x' });
  assert.match(panel.textContent!, /couldn’t be loaded/);
  answer.status = 404;
  fetching.mock.mockImplementation(problem('not-found'));
  await picker.open({ route: '1', trip: 'x' });
  assert.match(panel.textContent!, /trip isn’t known/);
  picker.stop();
});

test('a departure shows its trip, and its vehicle once that reports', async () => {
  const panel = document.createElement('section');
  const shown: unknown[] = [];
  const picker = trips.setupVehicleTrips(() => ({
    setRoute: () => {},
    setSelectedVehicle: (vehicle?: { id: string }) => shown.push(vehicle?.id),
  } as unknown as MapView), {
    panel, show: () => {}, close: () => {},
    routeTime: (value) => Object.assign(document.createElement('time'), { textContent: value }),
  });
  await picker.open({ route: '1', headsign: 'Harbour', trip: '20261214_18:00_city_9' });
  assert.equal(panel.querySelector('h1')!.textContent, 'Line 1 to Harbour');
  assert.equal(panel.querySelectorAll('li').length, 3);
  const report = (vehicles: object[]) => QuietSocket.last.dispatchEvent(Object.assign(new Event('message'),
    { data: JSON.stringify({ type: 'vehicles', feeds: [], vehicles, more: false }) }));
  const vehicle = (id: string, trip: string) => ({ id, feed: 'f', location: [5.302, 60.39], timetable_trip_id: trip });
  // Another trip's vehicle is left alone, and nothing is said to have stopped.
  report([vehicle('other', 'x')]);
  assert.equal(shown.at(-1), undefined);
  assert.equal(panel.querySelector('[role="status"]')!.textContent, '');
  report([vehicle('mine', '20261214_18:00_city_9')]);
  assert.equal(shown.at(-1), 'mine');
  report([]);
  assert.match(panel.querySelector('[role="status"]')!.textContent!, /stopped reporting/);
  picker.stop();
});
