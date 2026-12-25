import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, mock, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Box } from '../src/live-connection.ts';
import type { MapView } from '../src/map-renderer.ts';
import type { LiveVehiclesInView } from '../src/server-api.ts';

type Transit = typeof import('../src/live-transit.ts');
let live: Transit;
let roomyBox: typeof import('../src/live-connection.ts').roomyBox;
let server: ViteDevServer;
let window: Window;
const globals = ['window', 'document', 'WebSocket', 'fetch'] as const;
const originals = globals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

/** A connection the test opens, answers and closes by hand. */
class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  url: string | URL;
  constructor(url: string | URL) {
    super();
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(text: string) { this.sent.push(JSON.parse(text) as Record<string, unknown>); }
  open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  answer(message: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })); }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

const tram = {
  id: 'city_v1', feed: 'city', location: [5.33, 60.39], observed_at: '2026-12-14T18:05:00Z', line_name: '1', route_id: 'city_1',
};
const inView = (vehicles: unknown[], feed: Record<string, unknown> = {}) => ({
  feeds: [{ id: 'city', name: 'City Transit', website: 'https://transit.example.org/data', stale: false, updated_at: '2026-12-14T18:05:02Z', ...feed }],
  vehicles, more: false,
}) as unknown as LiveVehiclesInView;

let requests: string[];
let modules: string[];
let snapshot: () => Response;
let shown: { features: { id: string; properties: { route: string } }[] }[];
let bounds: Box;
let moved: () => void;
let zoom: number;
const settle = async () => { for (let turn = 0; turn < 8; turn++) await new Promise((done) => setImmediate(done)); };

before(async () => {
  window = new Window({ url: 'https://maps.example.org/wayline/' });
  Object.assign(globalThis, { window, document: window.document });
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    // Vite's file watcher sets timers too, which would land among the test's own.
    server: { middlewareMode: true, watch: null, ws: false },
  });
  live = await server.ssrLoadModule('/src/live-transit.ts') as Transit;
  ({ roomyBox } = await server.ssrLoadModule('/src/live-connection.ts') as typeof import('../src/live-connection.ts'));
});
beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  FakeSocket.all = [];
  requests = [];
  modules = ['transit', 'live'];
  snapshot = () => Response.json({ source: {}, providers: [], ...inView([tram]) });
  shown = [];
  bounds = [5.3, 60.38, 5.4, 60.4];
  zoom = 15;
  Object.assign(globalThis, {
    WebSocket: FakeSocket,
    fetch: async (input: URL) => {
      requests.push(String(input));
      return input.pathname.endsWith('/meta') ? Response.json({ modules }) : snapshot();
    },
  });
  document.body.innerHTML = '<button id="toggle-live" aria-pressed="false" hidden></button><div id="live-legend" hidden><span></span><span id="live-credit"></span></div>';
  live.setupLiveTransit({
    setVehicles: (data: unknown) => shown.push(data as typeof shown[number]),
    onMoveEnd: (callback: () => void) => { moved = callback; },
    browseViewport: () => ({ zoom, mapBounds: [[bounds[0], bounds[1]], [bounds[2], bounds[3]]] }),
  } as unknown as MapView);
  await settle();
});
afterEach(() => {
  const button = document.querySelector<HTMLButtonElement>('#toggle-live')!;
  if (button.getAttribute('aria-pressed') === 'true') button.click();
  mock.timers.reset();
});
after(async () => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  await window.happyDOM.close();
  await server.close();
});

const button = () => document.querySelector<HTMLButtonElement>('#toggle-live')!;
const legend = () => document.querySelector('#live-legend span')!.textContent;

test('live vehicles show as reports arrive, with a credit for their agency', async () => {
  assert.equal(button().hidden, false);
  assert.equal(FakeSocket.all.length, 0, 'nothing connects until the layer is on');
  button().click();
  const [socket] = FakeSocket.all;
  assert.match(String(socket.url), /^wss:\/\/.+\/api\/wayline\/v1\/live$/);
  assert.equal(legend(), 'Loading vehicles…');
  socket.open();
  assert.deepEqual(socket.sent, [{ type: 'subscribe', id: 'map', view: roomyBox(bounds) }]);

  // The agency hasn't been asked for a while, so its first report is still on the way.
  socket.answer({ type: 'vehicles', id: 'map', ...inView([], { stale: true, updated_at: undefined }) });
  assert.equal(legend(), 'Loading vehicles…');
  socket.answer({ type: 'vehicles', id: 'map', ...inView([tram, { ...tram, id: 'city_v2', line_name: undefined }]) });
  assert.equal(legend(), '2 live vehicles');
  assert.deepEqual(shown.at(-1)!.features.map(({ id, properties }) => [id, properties.route]), [['city_v1', '1'], ['city_v2', '']]);
  const credit = document.querySelector<HTMLAnchorElement>('#live-credit a')!;
  assert.deepEqual([credit.textContent, credit.getAttribute('href')], ['City Transit', 'https://transit.example.org/data']);

  // The same view isn't asked for twice; a new one replaces it.
  moved();
  assert.equal(socket.sent.length, 1);
  bounds = [5.5, 60.38, 5.6, 60.4];
  moved();
  assert.deepEqual(socket.sent[1], { type: 'subscribe', id: 'map', view: roomyBox(bounds) });

  button().click();
  assert.equal(socket.readyState, 3);
  assert.deepEqual(shown.at(-1)!.features, []);
  mock.timers.tick(60_000);
  assert.equal(FakeSocket.all.length, 1, 'a layer that is off stays off');
});

test('without WebSockets the vehicles are asked for every few seconds', async () => {
  button().click();
  FakeSocket.all[0].close();
  await settle();
  assert.equal(new URL(requests.at(-1)!).searchParams.get('bbox'), roomyBox(bounds).join(','));
  assert.equal(legend(), '1 live vehicle');
  const asked = requests.length;
  mock.timers.tick(10_000);
  snapshot = () => Response.json({}, { status: 502 });
  FakeSocket.all[1].close();
  await settle();
  assert.equal(requests.length, asked + 1);
  assert.equal(legend(), 'Live vehicles are unavailable right now.');
  assert.deepEqual(shown.at(-1)!.features, []);
});

test('a lost connection comes back, and a silent one is replaced', async () => {
  button().click();
  FakeSocket.all[0].open();
  FakeSocket.all[0].answer({ type: 'vehicles', id: 'map', ...inView([tram]) });
  FakeSocket.all[0].close();
  await settle();
  mock.timers.tick(1000);
  const again = FakeSocket.all[1];
  again.open();
  assert.equal(again.sent.length, 1);
  again.answer({ type: 'vehicles', id: 'map', ...inView([tram]) });
  mock.timers.tick(120_000);
  assert.equal(again.readyState, 3);
  mock.timers.tick(1000);
  assert.equal(FakeSocket.all.length, 3);
});

test('the legend says why there are no vehicles', () => {
  assert.equal(live.vehicleSummary({ feeds: [], vehicles: [], more: false }, true), 'No live vehicles in this area.');
  assert.equal(live.vehicleSummary(inView([]), false), 'No live vehicles in this area.');
  assert.equal(live.vehicleSummary(inView([], { stale: true }), true), 'Live vehicles are unavailable right now.');
  assert.equal(live.vehicleSummary({ ...inView(Array(2000).fill(tram)), more: true }, false), '2,000+ live vehicles');
});

test('the view asked for is a little wider than the map and may cross the 180th meridian', () => {
  assert.deepEqual(roomyBox([0, 50, 1, 51]), [-0.2, 49.8, 1.2, 51.2]);
  assert.deepEqual(roomyBox([178, -19, 182, -17]), [177.2, -19.4, -177.2, -16.6]);
  assert.deepEqual(roomyBox([-200, -80, 200, 89]), [-180, -90, 180, 90]);
});

test('nothing is asked for zoomed out, and a vehicle with a direction is drawn as what it is', async () => {
  zoom = 12;
  button().click();
  await settle();
  assert.equal(legend(), 'Zoom in to see live vehicles.');
  assert.equal(FakeSocket.all.length, 0);

  zoom = 14;
  moved();
  const [socket] = FakeSocket.all;
  socket.open();
  socket.answer({ type: 'vehicles', id: 'map', ...inView([
    { ...tram, bearing: 90 }, { ...tram, id: 'b', bearing: 0, mode: 'light-rail' }, { ...tram, id: 'c' },
    { ...tram, id: 'd', bearing: 10, mode: 'ferry' },
  ]) });
  const drawn = () => shown.at(-1)!.features.map(({ properties }) => (properties as unknown as { icon: string }).icon);
  assert.deepEqual(drawn(), ['wayline-vehicle-bus', 'wayline-vehicle-train', '', '']);

  // Between the two limits only trains show.
  zoom = 12.7;
  moved();
  assert.deepEqual(drawn(), ['wayline-vehicle-train']);

  zoom = 11;
  moved();
  assert.equal(legend(), 'Zoom in to see live vehicles.');
  assert.equal(socket.readyState, 3);
  assert.deepEqual(shown.at(-1)!.features, []);
});

test('a vehicle is picked from the map or the list, with what the timetable says about it', async () => {
  const picks: unknown[] = [];
  let handlers!: NonNullable<Parameters<NonNullable<MapView['onVehicle']>>[0]>;
  let drawn!: Parameters<MapView['setVehicles']>[0];
  document.body.innerHTML = '<button id="toggle-live" aria-pressed="false" hidden></button><div id="live-legend" hidden><span></span><span id="live-credit"></span><details id="live-list" hidden><ul></ul></details></div>';
  live.setupLiveTransit({
    setVehicles: (data: typeof drawn) => { drawn = data; },
    onVehicle: (next: typeof handlers) => { handlers = next; },
    onMoveEnd: () => {},
    browseViewport: () => ({ zoom: 15, mapBounds: [[bounds[0], bounds[1]], [bounds[2], bounds[3]]] }),
  } as unknown as MapView, (vehicle) => { picks.push(vehicle); return true; });
  button().click();
  FakeSocket.all[0].open();
  FakeSocket.all[0].answer({ type: 'vehicles', id: 'map', ...inView([{ ...tram, headsign: 'Harbour', timetable_trip_id: '20261214_18:00_city_9' }]) });
  assert.equal(handlers.card(drawn.features[0]), 'Line 1 to Harbour');
  document.querySelector<HTMLButtonElement>('#live-list button')!.click();
  assert.deepEqual(picks, [{ id: 'city_v1', location: [5.33, 60.39], route: '1', headsign: 'Harbour', trip: '20261214_18:00_city_9',
    icon: '', bearing: 0 }]);
});
