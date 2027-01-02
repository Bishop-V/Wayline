import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Journey, Mode } from '../src/motis.ts';
import type { Place } from '../src/places.ts';
import type { Endpoint } from '../src/route-stops.ts';

let server: ViteDevServer;
let win: Window;
let module: typeof import('../src/directions-panel.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'FormData', 'DOMParser']) {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  module = await server.ssrLoadModule('/src/directions-panel.ts') as typeof module;
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

const place = (name: string, lon: number, lat: number): Place => ({
  id: name.toLowerCase(),
  name,
  kind: 'Place',
  point: [lon, lat],
  source: 'osm',
});

const journey = (duration: number, name: string, mode: Mode = 'CAR'): Journey => ({
  duration,
  transfers: 0,
  startTime: '2026-01-01T12:00:00Z',
  endTime: new Date(Date.parse('2026-01-01T12:00:00Z') + duration * 1000).toISOString(),
  legs: [{
    mode,
    duration,
    distance: 1200,
    startTime: '2026-01-01T12:00:00Z',
    endTime: new Date(Date.parse('2026-01-01T12:00:00Z') + duration * 1000).toISOString(),
    from: { name: 'Start', lat: 0, lon: 0 },
    to: { name, lat: 0.01, lon: 0.01 },
    legGeometry: { points: '' },
    steps: [],
  }],
});

function setup(options: {
  mode?: Mode;
  best?: boolean;
  routeView?: boolean;
  planRoute?: (places: Place[], travelMode: Mode, signal: AbortSignal) => Promise<Journey[]>;
  coverageProblem?: () => Error | undefined;
  /** Gives the form two stops and the quickest order button, answered by this. */
  order?: () => Promise<number[]>;
} = {}) {
  win.document.body.innerHTML = `<div id="panel-content">
    <section id="view-route">
      <form id="route-form">
        <span data-mode-time="WALK"></span>
        <span data-mode-time="BIKE"></span>
        <span data-mode-time="TRANSIT"></span>
        <span data-mode-time="CAR"></span>
        <input id="route-from" value="">
        <input id="route-to" value="">
        <select id="route-timing"><option value="now" selected>Leave now</option><option value="depart">Depart at</option><option value="arrive">Arrive by</option></select>
        <input id="route-date" type="datetime-local" value="">
        <input type="radio" name="route-preference" value="recommended" checked>
      </form>
      <p id="route-status"></p>
      <div id="route-along" hidden></div>
      <div id="route-results"></div>
      <div id="route-details" hidden></div>
    </section>
  </div>`;
  if (options.order) {
    win.document.getElementById('route-form')!.insertAdjacentHTML('beforeend', `<input id="route-stop-1"><input id="route-stop-2">
      <div id="route-order" hidden><button id="route-order-button" type="button"></button><span id="route-order-status"></span><button id="route-order-undo" type="button" hidden></button></div>`);
  }
  const sides: Endpoint[] = options.order ? ['from', 'stop-1', 'stop-2', 'to'] : ['from', 'to'];
  const reorders: number[][] = [];

  const scrollContainer = win.document.getElementById('panel-content') as unknown as HTMLElement;
  const panel = win.document.getElementById('view-route') as unknown as HTMLElement;
  const inputs: Record<Endpoint, HTMLInputElement> = {
    from: win.document.getElementById('route-from') as unknown as HTMLInputElement,
    to: win.document.getElementById('route-to') as unknown as HTMLInputElement,
  };
  for (const side of options.order ? ['stop-1', 'stop-2'] as const : []) {
    inputs[side] = win.document.getElementById('route-' + side) as unknown as HTMLInputElement;
  }
  const endpoints: Partial<Record<Endpoint, Place>> = {};
  let active: Journey | undefined;
  let routeView = options.routeView ?? true;
  let currentMode: Mode = options.mode ?? 'CAR';
  const calls: string[] = [];
  const plannedModes: Mode[] = [];
  const mapCleared = { count: 0 };
  const nearSearches: [string, object][] = [];

  const directions = module.createDirectionsPanel(panel, {
    scrollContainer,
    map: () => ({ setRoute: () => { mapCleared.count++; } }) as unknown as import('../src/map-renderer.ts').MapView,
    isRouteView: () => routeView,
    mode: () => currentMode,
    best: () => options.best ?? false,
    inputs,
    endpoints,
    sides: () => sides,
    reorderStops: (order) => { reorders.push([...order]); },
    stopOrder: options.order && {
      available: async () => true,
      order: options.order,
      // Shorter once the stops have been moved.
      measure: async ({ points }) => ({ duration: points[1][0] === 1 ? 600 : 1200 }),
    },
    destination: () => 'to',
    waypointName: (side) => side === 'from' ? 'starting point' : 'destination',
    updateStops: () => { calls.push('updateStops'); },
    closeSuggestions: () => { calls.push('closeSuggestions'); },
    clearPendingOrigin: () => { calls.push('clearPendingOrigin'); },
    clearAlong: () => { calls.push('clearAlong'); },
    refreshAlong: () => { calls.push('refreshAlong'); },
    activeJourney: () => active,
    setActiveJourney: (next) => { active = next; },
    clearSelectedPlace: () => { calls.push('clearSelectedPlace'); },
    drawJourney: () => { calls.push('drawJourney'); },
    syncResultPins: () => { calls.push('syncResultPins'); },
    time: () => '12:00',
    routeTime: (start) => {
      const node = win.document.createElement('time');
      node.dateTime = start;
      node.textContent = '12:00';
      return node as unknown as HTMLTimeElement;
    },
    useZoneAt: () => {},
    instant: (value) => value,
    biasPoint: () => [0, 0],
    setEndpoint: (side, value) => { endpoints[side] = value; inputs[side].value = value.name; },
    rememberPlace: () => { calls.push('rememberPlace'); },
    searchPlaces: async () => [],
    geocode: async () => [],
    valhallaServes: async () => true,
    coverageProblem: options.coverageProblem ?? (() => undefined),
    planRoute: async (places, travelMode, _schedule, signal) => {
      plannedModes.push(travelMode);
      if (options.planRoute) return options.planRoute(places, travelMode, signal);
      return [journey(travelMode === 'CAR' ? 600 : 1200, places.at(-1)!.name)];
    },
    saveJourney: () => { calls.push('saveJourney'); },
    searchNear: (place, search) => { nearSearches.push([place.name, search]); },
    share: () => { calls.push('share'); },
  });

  return {
    directions,
    inputs,
    endpoints,
    calls,
    plannedModes,
    nearSearches,
    mapCleared,
    reorders,
    active: () => active,
    setRouteView: (value: boolean) => { routeView = value; },
    setMode: (next: Mode) => { currentMode = next; },
    text: (id: string) => win.document.getElementById(id)!.textContent,
    hidden: (id: string) => (win.document.getElementById(id) as unknown as HTMLElement).hidden,
  };
}

test('run plans the chosen mode, updates mode tab times and draws the first journey', async () => {
  const { directions, endpoints, inputs, plannedModes, active, calls, text } = setup({ mode: 'CAR' });
  endpoints.from = place('Start', 0, 0);
  endpoints.to = place('End', 0.01, 0.01);
  inputs.from.value = 'Start';
  inputs.to.value = 'End';

  await directions.run();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(directions.planning, false);
  assert.equal(directions.alternatives.length, 1);
  assert.ok(active());
  assert.equal(text('route-status'), '');
  assert.ok(calls.includes('drawJourney'));
  assert.ok(calls.includes('refreshAlong'));
  assert.ok(plannedModes.includes('CAR'));
  assert.equal(win.document.querySelector('[data-mode-time="CAR"]')!.textContent, '10 min');
});

test('a planner that can’t be reached offers another try, and a trip with no route doesn’t', async () => {
  const { PlannerUnavailable } = await server.ssrLoadModule('/src/motis.ts') as typeof import('../src/motis.ts');
  let failure: Error | undefined = new PlannerUnavailable();
  const { directions, endpoints, inputs, active } = setup({
    planRoute: async (_places, travelMode) => {
      if (failure && travelMode === 'CAR') throw failure;
      return [journey(600, 'End')];
    },
  });
  endpoints.from = place('Start', 0, 0);
  endpoints.to = place('End', 0.01, 0.01);
  inputs.from.value = 'Start';
  inputs.to.value = 'End';
  const retry = () => win.document.querySelector('#route-status button') as unknown as HTMLButtonElement | null;

  await directions.run();
  assert.equal(retry()?.textContent, 'Try again');
  failure = undefined;
  retry()!.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(active());
  assert.equal(retry(), null);

  failure = new Error('No route found between these points.');
  endpoints.to = place('End', 0.02, 0.02);
  await directions.run();
  assert.match(win.document.getElementById('route-status')!.textContent!, /^No route found/);
  assert.equal(retry(), null);
});

test('places near the destination can be looked for under the routes', async () => {
  const { directions, endpoints, nearSearches } = setup();
  endpoints.from = place('Start', 0, 0);
  endpoints.to = place('Harbour Park', 0.01, 0.01);
  await directions.run();
  const near = () => win.document.querySelector('.route-near')!;
  assert.equal(near().querySelector('h2')!.textContent, 'Near Harbour Park');
  ([...near().querySelectorAll('button')].find(({ textContent }) => textContent === 'Parking') as unknown as HTMLButtonElement).click();
  assert.deepEqual(nearSearches, [['Harbour Park', { kind: 'parking' }]]);

  endpoints.to = { ...place('51.04470, -114.07190', 0.02, 0.02), kind: 'Coordinates' };
  await directions.run();
  assert.equal(near().querySelector('h2')!.textContent, 'Near your destination');
});

test('Best lists the best trip of each mode, and says when nothing leads there', async () => {
  const minutes: Partial<Record<Mode, number>> = { CAR: 10, BIKE: 25, WALK: 55 };
  const { directions, endpoints, active, hidden, text } = setup({
    best: true,
    planRoute: async (_places, travelMode) => {
      const duration = minutes[travelMode];
      return duration ? [journey(duration * 60, 'End', travelMode), journey(duration * 60 + 300, 'End', travelMode)] : [];
    },
  });
  endpoints.from = place('Start', 0, 0);
  endpoints.to = place('End', 0.01, 0.01);
  await directions.run();
  const rows = () => [...win.document.querySelectorAll('.journey')].map((row) => row.querySelector('.sr-only')!.textContent);
  assert.deepEqual(rows(), ['Route 1, Drive. ', 'Route 2, Cycle. ', 'Route 3, Walk. ']);
  assert.equal(active()?.legs[0].mode, 'CAR');
  assert.equal(hidden('route-along'), false);

  for (const mode of ['CAR', 'BIKE', 'WALK'] as const) delete minutes[mode];
  endpoints.to = place('End', 0.02, 0.02);
  await directions.run();
  assert.equal(text('route-status'), 'No route found between these points.');
  assert.deepEqual(rows(), []);
});

test('renderJourneys shows empty-state copy for transit and street modes', () => {
  const { directions, text } = setup();
  directions.renderJourneys([], 'TRANSIT', false);
  assert.equal(text('route-status'), 'No scheduled trips found. Try a different date, time, or service.');
  directions.renderJourneys([], 'CAR', false);
  assert.equal(text('route-status'), 'No route found between these points.');
});

test('choosing a journey with details toggles the detail view and returnToList restores the list', () => {
  const { directions, hidden } = setup({ mode: 'CAR' });
  const first = journey(600, 'Alpha');
  const second = journey(900, 'Beta');
  directions.renderJourneys([first, second], 'CAR', false);

  directions.choose(second, true);
  assert.equal(hidden('route-details'), false);
  assert.equal(hidden('route-form'), true);
  assert.equal(hidden('route-results'), true);
  assert.equal(hidden('route-along'), true);

  directions.returnToList();
  assert.equal(hidden('route-details'), true);
  assert.equal(hidden('route-form'), false);
  assert.equal(hidden('route-results'), false);
  assert.equal(hidden('route-along'), false);
});

test('reset aborts an in-flight route request', async () => {
  let aborted = false;
  let rejectPending!: (error: Error) => void;
  const { directions, endpoints, inputs, text } = setup({
    planRoute: (_places, _mode, signal) => new Promise((_resolve, reject) => {
      rejectPending = reject;
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    }),
  });
  endpoints.from = place('Start', 0, 0);
  endpoints.to = place('End', 0.01, 0.01);
  inputs.from.value = 'Start';
  inputs.to.value = 'End';

  const pending = directions.run();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(directions.planning, true);
  assert.equal(text('route-status'), 'Planning route…');

  directions.reset();
  rejectPending(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  await pending;

  assert.equal(aborted, true);
  assert.equal(directions.planning, false);
  assert.equal(directions.alternatives.length, 0);
});

test('planSelectedEndpoints only runs when in route view and every endpoint is chosen', () => {
  const { directions, endpoints, setRouteView } = setup({ routeView: false });
  endpoints.from = place('Start', 0, 0);
  assert.equal(directions.planSelectedEndpoints(), false);
  endpoints.to = place('End', 0.01, 0.01);
  assert.equal(directions.planSelectedEndpoints(), false);
  setRouteView(true);
  assert.equal(directions.planSelectedEndpoints(), true);
  directions.reset();
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function tripWithStops(order: () => Promise<number[]>, { best = false, startable = false } = {}) {
  const panel = setup({
    order, best,
    planRoute: async (places, travelMode) => [{
      ...journey(travelMode === 'CAR' ? 600 : 1200, places.at(-1)!.name, travelMode),
      // Enough for Start to be offered; guidance itself is stopped before it loads.
      ...(startable ? { navigation: {} as Journey['navigation'] } : {}),
    }],
  });
  ['from', 'stop-1', 'stop-2', 'to'].forEach((side, index) => {
    panel.endpoints[side as Endpoint] = place(side, [0, 2, 1, 3][index], 0);
    win.document.getElementById('route-' + side)!.setAttribute('value', side);
  });
  await panel.directions.run();
  // The button's code is fetched once there are stops to order.
  for (let waited = 0; panel.hidden('route-order') && waited < 500; waited++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(panel.hidden('route-order'), false);
  const click = async (selector: string) => {
    (win.document.querySelector(selector) as unknown as HTMLElement).click();
    await tick();
  };
  return { ...panel, click };
}

test('a quickest order that arrives after Details or Start were pressed moves nothing', async () => {
  // Start is offered where the browser can say where it is.
  Object.defineProperty(globalThis, 'location', { value: win.location, configurable: true });
  Object.defineProperty(globalThis.navigator, 'geolocation', { value: {}, configurable: true });
  try {
    for (const control of ['.journey-preview .journey-action:last-child', '.journey-preview .journey-start']) {
      let answer!: (order: number[]) => void;
      const trip = await tripWithStops(() => new Promise((resolve) => { answer = resolve; }), { startable: true });
      await trip.click('#route-order-button');
      assert.equal(trip.text('route-order-status'), 'Finding the quickest order…');
      (win.document.querySelector(control) as unknown as HTMLButtonElement).click();
      // Drops the guidance Start asked for, which there's no map to run on.
      if (control.endsWith('start')) trip.directions.reset();
      answer([0, 2, 1, 3]);
      await tick();
      assert.deepEqual(trip.reorders, [], control);
      assert.equal(trip.text('route-order-status'), '', control);
    }
  } finally {
    delete (globalThis.navigator as { geolocation?: unknown }).geolocation;
    delete (globalThis as { location?: unknown }).location;
  }
});

test('picking a trip of another mode under Best takes the old mode out of the message', async () => {
  const trip = await tripWithStops(async () => [0, 2, 1, 3], { best: true });
  await trip.click('#route-order-button');
  assert.equal(trip.text('route-order-status'), 'Stops reordered. Driving is 10 min quicker.');
  const walk = [...win.document.querySelectorAll('.journeys button')]
    .find((button) => /Walk/.test(button.textContent ?? '')) as unknown as HTMLButtonElement;
  walk.click();
  assert.equal(trip.text('route-order-status'), 'Stops reordered.');
  trip.directions.reset();
});
