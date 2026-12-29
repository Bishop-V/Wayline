import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Journey, Mode, Step } from '../src/motis.ts';

let server: ViteDevServer;
let win: Window;
let routes: typeof import('../src/route-presentation.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event']) {
    (globalThis as Record<string, unknown>)[key] = (win as unknown as Record<string, unknown>)[key];
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, ws: false },
  });
  routes = await server.ssrLoadModule('/src/route-presentation.ts') as typeof routes;
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

const time = '2026-12-28T12:00:00Z';
const end = (name: string) => ({ name, lat: 0, lon: 0 });
const step = (streetName: string | undefined, distance: number, relativeDirection = 'CONTINUE', instruction?: string): Step =>
  ({ relativeDirection, streetName, distance, instruction });
const journey = (legs: Step[][], mode: Mode = 'CAR'): Journey => ({
  duration: 600, startTime: time, endTime: time,
  legs: legs.map((steps, index) => ({
    mode, duration: 300, distance: 1000, startTime: time, endTime: time, from: end('Stop ' + index), to: end('Stop ' + (index + 1)),
    legGeometry: { points: '', precision: 6, length: 0 }, steps,
  })),
});
const detail = (trip: Journey, currentMode: Mode = 'CAR') => {
  const container = document.createElement('div');
  routes.renderJourneyDetail(container, trip, {
    currentMode, name: 'Via Harbour Road', scheduled: false, origin: 'Quay', destination: 'Market',
    routeTime: () => document.createElement('time'), back: () => {}, download: () => {}, share: () => {},
  });
  return container;
};

test('a route is named after its longest street, and routes sharing that street also name one they don’t share', () => {
  assert.deepEqual(routes.routeNames([
    journey([[step('Harbour Road', 900), step('Mill Lane', 300), step('Quay Street', 100)]]),
    journey([[step('Station Road', 400), step('Harbour Road', 800), step('Mill Lane', 500)]]),
    journey([[step('Coast Highway', 2000), step('Harbour Road', 100)]]),
  ], 'CAR'), ['Via Harbour Road and Quay Street', 'Via Station Road and Harbour Road', 'Via Coast Highway']);
});

test('routes with no other street of their own, or no street names at all, still get a name', () => {
  const same = () => journey([[step('Harbour Road', 900), step('Mill Lane', 300)]]);
  assert.deepEqual(routes.routeNames([same(), same()], 'CAR'), ['Via Harbour Road and Mill Lane', 'Via Harbour Road and Mill Lane']);
  const only = () => journey([[step('Harbour Road', 900)]]);
  assert.deepEqual(routes.routeNames([only(), only()], 'CAR'), ['Via Harbour Road', 'Via Harbour Road']);
  assert.deepEqual(routes.routeNames([journey([[step(undefined, 900)]], 'WALK')], 'WALK'), ['Walk route']);
});

test('each turn of a drive has its arrow and distance, and a leg gives its own time only when there are several', () => {
  const turns = [step('Harbour Road', 80, 'DEPART', 'Drive north on Harbour Road'), step('Mill Lane', 200, 'LEFT', 'Turn left onto Mill Lane')];
  const one = detail(journey([turns]));
  const items = [...one.querySelectorAll('.steps li')];
  assert.deepEqual(items.map((item) => item.querySelector('.step-text')!.textContent), ['Drive north on Harbour Road', 'Turn left onto Mill Lane']);
  assert.deepEqual(items.map((item) => item.querySelector('[data-lucide]')!.getAttribute('data-lucide')), ['arrow-up', 'corner-up-left']);
  assert.equal(items[1].querySelector('.step-distance')!.textContent, '200 m');
  assert.equal(one.querySelector('.route-leg > p'), null);
  assert.equal(one.querySelector('details'), null);

  assert.equal(detail(journey([turns, turns])).querySelectorAll('.route-leg > p').length, 2);
});

test('the walks of a transit trip keep their turns folded away', async () => {
  // Loaded first, as the details look for a station exit in the background.
  await server.ssrLoadModule('/src/station-exit.ts');
  await server.ssrLoadModule('/src/map-details.ts');
  const walk = detail(journey([[step('Mill Lane', 50)]], 'WALK'), 'TRANSIT');
  assert.equal(walk.querySelector('details')!.open, false);
  assert.equal(walk.querySelector('.steps li .step-text')!.textContent, 'continue on Mill Lane');
  await new Promise((resolve) => setTimeout(resolve, 0));
});

test('a reminder that works on a second try takes the problem away', async () => {
  const answers = ['The reminder couldn’t be saved.', undefined];
  const container = document.createElement('div');
  routes.renderJourneyDetail(container, journey([[step('Harbour Road', 100)]]), {
    currentMode: 'CAR', name: 'Via Harbour Road', scheduled: false, origin: 'Quay', destination: 'Market',
    routeTime: () => document.createElement('time'), back: () => {}, download: () => {}, share: () => {},
    remind: async () => answers.shift(),
  });
  const note = container.querySelector('.journey-reminder-note')!;
  const about = note.textContent;
  const button = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Leave-by reminder'))!;
  button.click();
  await new Promise((done) => setTimeout(done));
  assert.equal(note.textContent, 'The reminder couldn’t be saved.');
  button.click();
  await new Promise((done) => setTimeout(done));
  assert.equal(note.textContent, about);
});
