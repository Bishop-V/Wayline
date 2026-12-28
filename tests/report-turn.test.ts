import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import type { OsrmRoute } from '../src/navigation-core.ts';
import { encodePolyline } from '../src/navigation-core.ts';
import { browserPage } from './helpers/browser-page.ts';

const page = browserPage();
let presentation: typeof import('../src/route-presentation.ts');
let routes: typeof import('../src/valhalla.ts');
let reports: typeof import('../src/turn-reports.ts');

before(async () => {
  presentation = await page.load('/src/route-presentation.ts');
  routes = await page.load('/src/valhalla.ts');
  reports = await page.load('/src/turn-reports.ts');
});
afterEach(() => { for (const dialog of document.querySelectorAll('dialog')) dialog.close(); });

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
