import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import type { OsrmRoute } from '../src/navigation-core.ts';
import { createTrip, encodePolyline } from '../src/navigation-core.ts';
import { browserPage } from './helpers/browser-page.ts';

const page = browserPage();
let presentation: typeof import('../src/route-presentation.ts');
let routes: typeof import('../src/valhalla.ts');
let reports: typeof import('../src/turn-reports.ts');
let savedLine: typeof import('../src/saved-turns.ts');

before(async () => {
  presentation = await page.load('/src/route-presentation.ts');
  routes = await page.load('/src/valhalla.ts');
  reports = await page.load('/src/turn-reports.ts');
  savedLine = await page.load('/src/saved-turns.ts');
});
afterEach(() => {
  for (const dialog of document.querySelectorAll('dialog')) dialog.close();
  reports.deleteSavedTurns();
});

const step = (type: string, instruction: string, from: [number, number], to: [number, number]) => ({
  geometry: encodePolyline([from, to]), distance: 100, duration: 10, name: 'Quay Road', maneuver: { type, location: from, instruction },
});
const route: OsrmRoute = {
  distance: 300, duration: 30,
  legs: [{ distance: 300, duration: 30, steps: [
    step('depart', 'Drive north on Quay Road.', [0, 0], [0, 0.001]),
    step('turn', 'Turn left onto Harbour Road.', [0, 0.001], [-0.001, 0.001]),
    step('arrive', 'You have arrived at your destination.', [-0.001, 0.001], [-0.001, 0.001]),
  ] }],
};
const place = (name: string, point: [number, number]) => ({ id: name, name, point, kind: 'Place' });

function openDetails() {
  const journey = routes.routeToJourney(route, [place('My house', [0, 0]), place('My work', [-0.001, 0.001])] as never, 'CAR', { kind: 'now' });
  const panel = document.createElement('div');
  document.body.append(panel);
  const routeTime = () => document.createElement('time');
  presentation.renderJourneyDetail(panel, journey, {
    currentMode: 'CAR', name: 'Via Quay Road', scheduled: false, origin: 'My house', destination: 'My work', routeTime: routeTime as never,
    back: () => undefined, download: () => undefined,
  });
  return [...panel.querySelectorAll<HTMLButtonElement>('.step-report')];
}

async function until(done: () => boolean, what: string) {
  for (let tries = 0; tries < 200; tries++) {
    if (done()) return;
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  assert.fail('Timed out waiting for ' + what);
}

async function openForm() {
  openDetails()[0].click();
  await until(() => Boolean(document.querySelector('.contribute-dialog textarea')), 'the form');
  const dialog = document.querySelector<HTMLDialogElement>('.contribute-dialog')!;
  const words = dialog.querySelector('textarea')!;
  const write = (text: string) => { words.value = text; words.dispatchEvent(new Event('input')); };
  return { dialog, write, form: dialog.querySelector('form')! };
}

test('only turns can be reported, since the first and last steps give away the start and destination', () => {
  const buttons = openDetails();
  assert.deepEqual(buttons.map((button) => button.getAttribute('aria-label')), ['Report this turn: Turn left onto Harbour Road']);
});

test('the form shows the exact note before it is sent, and sends that', async () => {
  let sent = '';
  const answer = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input).includes('/notes')) sent = String(init?.body);
    return answer(input, init);
  };
  page.routes = [[/^POST .*\/api\/0\.6\/notes\.json$/, () => Response.json({ properties: { id: 77 } })]];
  const { dialog, write, form } = await openForm();
  write('No left turn here. ');
  const shown = dialog.querySelector('.note-preview')!.textContent!;
  assert.equal(shown, 'No left turn here.\n\nDirections for driving said here: “Turn left onto Harbour Road”\nSent from Wayline by a visitor.');
  assert.match(dialog.textContent!, /will be public/);
  assert.equal(page.requests.length, 0, 'nothing is sent while the note is written');
  form.requestSubmit();
  await until(() => /Thanks/.test(dialog.textContent!), 'the thank-you');
  globalThis.fetch = answer;
  assert.deepEqual(Object.fromEntries(new URLSearchParams(sent)), { lat: '0.0010000', lon: '0.0000000', text: shown });
});

test('a note that could not be sent stays in the form', async () => {
  page.routes = [[/^POST .*\/api\/0\.6\/notes\.json$/, () => new Response('', { status: 503 })]];
  const { dialog, write, form } = await openForm();
  write('This road is closed.');
  form.requestSubmit();
  await until(() => !/^(Sending.*)?$/.test(dialog.querySelector('.contribute-status')!.textContent!), 'the problem');
  assert.equal(dialog.querySelector('textarea')!.value, 'This road is closed.');
  assert.equal(dialog.querySelector<HTMLButtonElement>('[type=submit]')!.disabled, false);
});

test('a blank report is not sent', async () => {
  const { write, form } = await openForm();
  write('   ');
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.equal(page.requests.length, 0);
});

test('a note names the way of travelling', () => {
  assert.match(reports.turnNoteText({ point: [0, 0], instruction: 'Turn right', mode: 'BIKE' }, 'Steps'), /for cycling said here: “Turn right”/);
});

const turn = (instruction: string, point: [number, number] = [0, 0]) => ({ point, instruction, mode: 'CAR' as const });

test('a tap while travelling means the closest turn, never the start or the destination', () => {
  const trip = createTrip(route);
  assert.deepEqual(reports.turnsAround(trip, 0, 'CAR').map(({ instruction }) => instruction), ['Turn left onto Harbour Road']);
  assert.deepEqual(reports.turnsAround(trip, 2, 'CAR').map(({ instruction }) => instruction), ['Turn left onto Harbour Road']);
  const straight = { ...route, legs: [{ ...route.legs[0], steps: [route.legs[0].steps[0], route.legs[0].steps[2]] }] };
  assert.deepEqual(reports.turnsAround(createTrip(straight), 0, 'CAR'), []);
  assert.equal(reports.nearestTurn([turn('Behind', [0, 0]), turn('Ahead', [0, 0.01])], [0, 0.002])?.instruction, 'Behind');
  assert.equal(reports.nearestTurn([turn('Behind', [0, 0]), turn('Ahead', [0, 0.01])], [0, 0.008])?.instruction, 'Ahead');
  assert.equal(reports.nearestTurn([], [0, 0]), undefined);
});

test('a saved turn holds only the turn, and saving it twice keeps one', () => {
  reports.saveTurn({ ...turn('Turn left'), start: 'My house' } as never);
  reports.saveTurn(turn('Turn left', [0.00001, 0]));
  assert.deepEqual(JSON.parse(localStorage.getItem('wayline-turn-reports')!), [{ point: [0, 0], instruction: 'Turn left', mode: 'CAR' }]);
  for (let index = 0; index < 60; index++) reports.saveTurn(turn('Turn ' + index));
  assert.equal(reports.savedTurns().length, 50);
  reports.deleteSavedTurns();
  assert.equal(localStorage.getItem('wayline-turn-reports'), null);
});

test('damaged saved turns are left out', () => {
  localStorage.setItem('wayline-turn-reports', JSON.stringify([null, { point: ['x', 1], instruction: 'Bad', mode: 'CAR' }, turn('Good')]));
  assert.deepEqual(reports.savedTurns().map(({ instruction }) => instruction), ['Good']);
  localStorage.setItem('wayline-turn-reports', '{');
  assert.deepEqual(reports.savedTurns(), []);
});

test('saved turns are listed, deleted, and leave the list once their note is sent', async () => {
  page.routes = [[/^POST .*\/api\/0\.6\/notes\.json$/, () => Response.json({ properties: { id: 78 } })]];
  const line = savedLine.savedTurnsButton();
  document.body.append(line);
  assert.equal(line.hidden, true);
  for (const words of ['Turn left', 'Turn right', 'Keep left']) reports.saveTurn(turn(words));
  assert.equal(line.textContent, '3 saved turns to report');
  line.click();
  await until(() => Boolean(document.querySelector('.saved-turns li')), 'the list');
  const dialog = document.querySelector<HTMLDialogElement>('.contribute-dialog')!;
  const press = (label: string) => dialog.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click();
  press('Delete: Keep left');
  assert.deepEqual(reports.savedTurns().map(({ instruction }) => instruction), ['Turn right', 'Turn left']);
  press('Report: Turn left');
  assert.equal(page.requests.length, 0);
  dialog.querySelector('textarea')!.value = 'Not allowed here.';
  dialog.querySelector('form')!.requestSubmit();
  await until(() => /Thanks/.test(dialog.textContent!), 'the thank-you');
  assert.equal(page.requests.length, 1, 'one note, for the one turn');
  assert.equal(line.textContent, '1 saved turn to report');
  [...dialog.querySelectorAll('button')].find(({ textContent }) => textContent === 'Back to saved turns')!.click();
  press('Delete: Turn right');
  assert.equal(dialog.open, false);
  assert.equal(line.hidden, true);
});
