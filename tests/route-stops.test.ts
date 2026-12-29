import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Mode, ModeChoice } from '../src/motis.ts';
import type { Place } from '../src/places.ts';
import type { Endpoint } from '../src/route-stops.ts';

let server: ViteDevServer;
let win: Window;
let module: typeof import('../src/route-stops.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'DOMParser']) {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  module = await server.ssrLoadModule('/src/route-stops.ts') as typeof module;
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

const place = (name: string, lon = 0, lat = 0): Place => ({
  id: name.toLowerCase(),
  name,
  kind: 'Place',
  point: [lon, lat],
  source: 'osm',
});

function setup(initialMode: Mode = 'CAR', initialCyclingElevation = false) {
  win.document.body.innerHTML = `<form id="route-form">
    <label title="Transit"><input type="radio" name="mode" value="TRANSIT"></label>
    <div id="route-endpoints">
      <div class="route-row" data-route-stop>
        <span class="route-waypoint"></span>
        <label for="route-from">From</label>
        <input id="route-from" value="">
        <button type="button" class="route-search" aria-label="Search"></button>
        <button type="button" class="route-reorder" aria-label="Reorder"></button>
      </div>
      <div id="route-destinations">
        <div class="route-row" data-route-stop>
          <span class="route-waypoint"></span>
          <label for="route-to">To</label>
          <input id="route-to" value="">
          <button type="button" class="route-search" aria-label="Search"></button>
          <button type="button" class="route-reorder" aria-label="Reorder"></button>
          <button type="button" class="route-remove" hidden></button>
        </div>
      </div>
    </div>
    <button id="swap-route" type="button"></button>
    <button id="route-add-stop" type="button">Add destination</button>
    <p id="route-stop-hint" hidden></p>
    <p id="route-stop-status"></p>
    <div id="route-transit-options" hidden></div>
    <div id="route-avoid" hidden><label data-avoid-mode="CAR"><input type="checkbox" value="tolls"></label><label data-avoid-mode="BIKE"><input type="checkbox" value="busy-roads"></label></div>
    <fieldset id="route-preferences">
    <label data-transit-preference hidden><input type="radio" name="route-preference" value="transit"></label>
    <label data-accessible-preference hidden><input type="radio" name="route-preference" value="accessible"></label>
    <label data-bike-preference hidden><input type="radio" name="route-preference" value="bike"></label>
    <label data-drive-preference hidden><input type="radio" name="route-preference" value="drive"></label>
    <label><input type="radio" name="route-preference" value="recommended" checked></label>
    </fieldset>
  </form>`;

  const form = win.document.getElementById('route-form') as unknown as HTMLFormElement;
  const inputs: Record<Endpoint, HTMLInputElement> = {
    from: win.document.getElementById('route-from') as unknown as HTMLInputElement,
    to: win.document.getElementById('route-to') as unknown as HTMLInputElement,
  };
  const endpoints: Partial<Record<Endpoint, Place>> = {};
  let currentMode = initialMode;
  let cyclingElevation = initialCyclingElevation;
  const events: string[] = [];
  const remembered: Place[] = [];
  const bound: Endpoint[] = [];

  const stops = module.createRouteStops(form, {
    inputs,
    endpoints,
    mode: () => currentMode,
    cyclingElevation: () => cyclingElevation,
    closeSuggestions: () => { events.push('close'); },
    resetRoute: () => { events.push('reset'); },
    clearStatus: () => { events.push('status'); },
    planSelectedEndpoints: () => { events.push('plan'); },
    bindInput: (side) => { bound.push(side); },
    setEndpoint: (side, value) => {
      endpoints[side] = value;
      inputs[side].value = value.name;
    },
    rememberPlace: (value) => { remembered.push(value); },
  });

  stops.update();
  return {
    form,
    inputs,
    endpoints,
    stops,
    events,
    remembered,
    bound,
    setMode(next: Mode) { currentMode = next; stops.update(); },
    setCyclingElevation(value: boolean) { cyclingElevation = value; stops.update(); },
    text: (id: string) => win.document.getElementById(id)!.textContent,
    hidden: (id: string) => (win.document.getElementById(id) as unknown as HTMLElement).hidden,
  };
}

test('adding and removing stops updates labels, transit state and focus controls', () => {
  const { stops, inputs, bound, hidden } = setup('CAR');
  assert.deepEqual(stops.sides(), ['from', 'to']);
  assert.equal(stops.waypointName('from'), 'starting point');
  assert.equal(stops.waypointName('to'), 'destination');
  assert.equal(stops.row('to').querySelector<HTMLButtonElement>('.route-remove')!.hidden, true);

  stops.add();
  assert.deepEqual(stops.list, ['to', 'stop-1']);
  assert.deepEqual(bound, ['stop-1']);
  assert.equal(stops.waypointName('to'), 'stop 1');
  assert.equal(stops.waypointName('stop-1'), 'destination');
  assert.equal(stops.row('to').classList.contains('route-intermediate'), true);
  assert.equal(stops.row('stop-1').classList.contains('route-intermediate'), false);
  assert.equal(stops.row('to').querySelector<HTMLButtonElement>('.route-remove')!.hidden, false);
  assert.equal(win.document.querySelector<HTMLInputElement>('input[value="TRANSIT"]')!.disabled, true);

  inputs.to.value = 'First';
  inputs['stop-1'].value = 'Second';
  stops.remove('to');
  assert.deepEqual(stops.list, ['to']);
  assert.equal(inputs.to.value, 'Second');
  assert.equal(inputs['stop-1'], undefined);
  assert.equal(win.document.querySelector<HTMLInputElement>('input[value="TRANSIT"]')!.disabled, false);
  assert.equal(hidden('route-stop-hint'), true);
});

test('stops are capped at nine destinations, and transit offers no more', () => {
  const { stops, setMode, text, hidden } = setup('CAR');
  stops.setCount(20);
  stops.update();
  assert.equal(stops.list.length, module.maxDestinations);
  assert.equal(stops.canAdd(), false);
  assert.equal(win.document.getElementById('route-add-stop')!.hasAttribute('disabled'), true);
  assert.equal(text('route-stop-hint'), 'You can add up to nine destinations.');
  assert.equal(hidden('route-stop-hint'), false);

  stops.setCount(1);
  setMode('TRANSIT');
  assert.equal(stops.canAdd(), false);
  stops.update();
  assert.equal(hidden('route-add-stop'), true);
  assert.equal(hidden('route-stop-hint'), true);
  stops.add();
  assert.equal(stops.list.length, 1);
});

test('mode updates toggle transit, avoid and route preference options', () => {
  const { form, setMode, setCyclingElevation, hidden } = setup('CAR');
  const avoidShown = () => [...form.querySelectorAll<HTMLInputElement>('#route-avoid input')].filter(({ disabled }) => !disabled).map(({ value }) => value);
  assert.equal(hidden('route-avoid'), false);
  assert.deepEqual(avoidShown(), ['tolls']);
  assert.equal(hidden('route-transit-options'), true);
  const drivePref = form.querySelector<HTMLInputElement>('[data-drive-preference] input')!;
  drivePref.checked = true;

  setMode('BIKE');
  assert.deepEqual(avoidShown(), ['busy-roads']);
  assert.equal(drivePref.disabled, true);
  assert.equal(form.querySelector<HTMLInputElement>('[value="recommended"]')!.checked, true);
  assert.equal(form.querySelector<HTMLLabelElement>('[data-bike-preference]')!.hidden, true);

  setCyclingElevation(true);
  assert.equal(form.querySelector<HTMLLabelElement>('[data-bike-preference]')!.hidden, false);

  setMode('TRANSIT');
  assert.equal(hidden('route-avoid'), true);
  assert.equal(hidden('route-transit-options'), false);
  assert.equal(form.querySelector<HTMLLabelElement>('[data-transit-preference]')!.hidden, false);
  assert.equal(form.querySelector<HTMLLabelElement>('[data-accessible-preference]')!.hidden, false);

  setMode('BEST');
  assert.equal(hidden('route-transit-options') && hidden('route-avoid') && hidden('route-preferences'), true);
});

test('move, reverse, insert and clear keep text and endpoints in step', () => {
  const { stops, inputs, endpoints, remembered, events, text } = setup('CAR');
  inputs.from.value = 'A';
  endpoints.from = place('A', 1, 2);
  inputs.to.value = 'C';
  endpoints.to = place('C', 5, 6);

  stops.insert(place('B', 3, 4), 1);
  assert.deepEqual(stops.sides().map((side) => inputs[side].value), ['A', 'B', 'C']);
  assert.equal(endpoints.to?.name, 'B');
  assert.equal(endpoints['stop-1']?.name, 'C');
  assert.deepEqual(remembered.map((entry) => entry.name), ['B']);
  assert.equal(text('route-stop-status'), 'B added as a stop.');

  stops.move(0, 2);
  assert.deepEqual(stops.sides().map((side) => inputs[side].value), ['B', 'C', 'A']);
  assert.equal(text('route-stop-status'), 'A moved to position 3.');

  stops.reverse();
  assert.deepEqual(stops.sides().map((side) => inputs[side].value), ['A', 'C', 'B']);
  assert.ok(events.includes('plan'));

  stops.clear();
  assert.deepEqual(stops.sides().map((side) => inputs[side].value), ['', '', '']);
  assert.deepEqual(Object.keys(endpoints), []);
});

test('reorder moves each stop to its new place and plans the route again', () => {
  const { stops, inputs, events } = setup('CAR');
  stops.setCount(3);
  const names = ['Home', 'Bakery', 'Library', 'Park'];
  stops.sides().forEach((side, index) => stops.writeField(side, { text: names[index], place: place(names[index], index) }));
  events.length = 0;
  stops.reorder([0, 2, 1, 3]);
  assert.deepEqual(stops.sides().map((side) => inputs[side].value), ['Home', 'Library', 'Bakery', 'Park']);
  assert.ok(events.includes('plan'));
});
