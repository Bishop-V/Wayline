import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Place } from '../src/places.ts';

// The Save picker on place pages and the Saved panel's lists.
let server: ViteDevServer;
let win: Window;
let ui: typeof import('../src/saved-lists-ui.ts');

const place = (id: string, name: string, point: [number, number]): Place => ({ id, name, kind: 'cafe', point } as Place);
const lisbon = place('node/1', 'Café A Brasileira', [-9.1424, 38.7107]);
const nairobi = place('node/2', 'Java House', [36.82, -1.28]);

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'CSS']) {
    Object.defineProperty(globals, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  ui = await server.ssrLoadModule('/src/saved-lists-ui.ts') as typeof ui;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

function setup(legacy: Place[] = [], syncMode?: () => 'server' | 'private' | 'locked' | 'off') {
  document.body.innerHTML = '<p id="note"></p><div id="status"></div><div id="lists"></div><p id="notice"></p>';
  let kept: unknown = null;
  let changes = 0;
  const opened: Place[] = [];
  const view = ui.savedListsView({
    read: () => ({ stored: kept, legacy }),
    store: (state) => { kept = JSON.parse(JSON.stringify(state)); return true; },
    panel: document.getElementById('lists')!,
    status: document.getElementById('status')!,
    note: document.getElementById('note')!,
    syncMode,
    open: (item) => opened.push(item),
    changed: () => { changes++; },
  });
  return { view, kept: () => kept as { lists: { name: string; entries: { place: Place }[] }[] }, changes: () => changes, opened };
}

test('Save opens a picker of lists, and ticking a list saves the place there', () => {
  const { view, kept, changes } = setup();
  const button = view.saveButton(lisbon, document.getElementById('notice')!);
  document.body.append(button);
  assert.equal(button.textContent, 'Save');
  button.click();
  const picker = document.querySelector('.save-picker')!;
  assert.ok(picker);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  const rows = [...picker.querySelectorAll('.save-picker-row')];
  assert.deepEqual(rows.map((row) => row.querySelector('strong')!.textContent), ['Favourites', 'Want to go', 'Trips', 'Saved places']);
  assert.equal(rows[0].querySelector('small')!.textContent, 'Private · 0 places');
  const box = rows[1].querySelector('input')!;
  box.checked = true;
  box.dispatchEvent(new win.Event('change') as unknown as Event);
  assert.deepEqual(kept().lists[1].entries.map((entry) => entry.place.name), ['Café A Brasileira']);
  assert.equal(button.textContent, 'Saved');
  assert.equal(button.title, 'Saved in Want to go');
  assert.ok(changes() > 0);
  // A new list made in the picker gets the place straight away.
  const input = picker.querySelector<HTMLInputElement>('.save-picker-new input')!;
  input.value = 'Coffee';
  picker.querySelector('form')!.dispatchEvent(new win.Event('submit', { cancelable: true }) as unknown as Event);
  assert.deepEqual(kept().lists.at(-1)!, { ...kept().lists.at(-1)!, name: 'Coffee' });
  assert.equal(kept().lists.at(-1)!.entries[0].place.name, 'Café A Brasileira');
  assert.equal(document.querySelectorAll('.save-picker-row').length, 5);
  // Escape closes it.
  picker.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event);
  assert.equal(document.querySelector('.save-picker'), null);
  assert.equal(button.getAttribute('aria-expanded'), 'false');
});

test('the Saved panel lists every list and opens one to its places', () => {
  const { view, opened } = setup([lisbon, nairobi]);
  view.render();
  const rows = [...document.querySelectorAll('.saved-list-row')];
  assert.equal(rows.length, 4);
  assert.equal(rows[3].querySelector('small')!.textContent, 'Private · 2 places');
  assert.deepEqual(view.panelPlaces().map((item) => item.name), ['Café A Brasileira', 'Java House']);
  rows[3].querySelector<HTMLButtonElement>('.result-row')!.click();
  assert.equal(document.querySelector('.saved-list-title')!.textContent, 'Saved places');
  // Delete is only offered on lists people made.
  assert.ok(![...document.querySelectorAll('.saved-list-tools button')].some((button) => button.textContent === 'Delete'));
  const places = [...document.querySelectorAll('.saved-place-row')];
  assert.equal(places.length, 2);
  places[0].querySelector<HTMLButtonElement>('.result-row')!.click();
  assert.equal(opened[0].name, 'Café A Brasileira');
  places[1].querySelector<HTMLButtonElement>('[data-move="-1"]')!.click();
  assert.deepEqual(view.panelPlaces().map((item) => item.name), ['Java House', 'Café A Brasileira']);
  document.querySelector<HTMLButtonElement>('.saved-shown-toggle')!.click();
  assert.equal(view.state.lists[3].shown, false);
});

test('the Saved panel says where the lists are and who can read them, however they sync', () => {
  let mode: 'server' | 'private' | 'locked' | 'off' = 'off';
  const { view } = setup([], () => mode);
  const note = () => document.getElementById('note')!.textContent!;
  view.render();
  assert.equal(note(), 'Your lists are kept in this browser and aren’t syncing.');
  // Signed in, the line changes as soon as syncing does.
  mode = 'server';
  view.refresh();
  assert.match(note(), /kept in this browser and sync to your account\. Whoever runs this Wayline server could read them\./);
  mode = 'private';
  view.refresh();
  assert.match(note(), /sync to your account, .*only your devices hold, so this server can’t read them/);
  mode = 'locked';
  view.refresh();
  assert.match(note(), /aren’t syncing\. To sync them, unlock it with your passkey/);
  // A list's own page doesn't say the lists are only here either.
  mode = 'off';
  view.refresh();
  document.querySelector<HTMLButtonElement>('.saved-lists .result-row')!.click();
  assert.match(document.getElementById('lists')!.textContent!, /Private · 0 places · not syncing/);
  assert.doesNotMatch(document.body.textContent!, /only/);
});

test('lists arriving from another device leave what is being typed alone', () => {
  const { view } = setup();
  const panel = document.getElementById('lists')!;
  view.render();
  const arrive = (name: string) => view.replace({
    ...view.state, lists: view.state.lists.map((list, index) => index ? list : { ...list, name }),
  });
  const newList = () => panel.querySelector<HTMLInputElement>('.saved-new-list input')!;
  newList().focus();
  newList().value = 'Road tr';
  arrive('Best places');
  assert.match(panel.textContent!, /Best places/);
  assert.equal(newList().value, 'Road tr');
  assert.equal(document.activeElement, newList());

  panel.querySelector<HTMLButtonElement>('.saved-lists .result-row')!.click();
  [...panel.querySelectorAll('button')].find((button) => button.textContent === 'Edit')!.click();
  const name = panel.querySelector<HTMLInputElement>('.saved-list-editor input')!;
  name.value = 'My favourites';
  arrive('Best of all');
  assert.equal(panel.querySelector<HTMLInputElement>('.saved-list-editor input')!.value, 'My favourites');

  // An open Save picker shows the lists as they are now.
  const button = view.saveButton(nairobi, document.getElementById('notice')!);
  document.body.append(button);
  button.click();
  arrive('Top spots');
  assert.equal(document.querySelector('.save-picker-row strong')!.textContent, 'Top spots');
  view.closePicker();
});

test('Import shows what a file holds, and saves it as a new list only when asked', async () => {
  const { view, kept } = setup();
  view.render();
  const panel = document.getElementById('lists')!;
  const picker = panel.querySelector<HTMLInputElement>('input[type="file"]')!;
  const choose = async (text: string) => {
    Object.defineProperty(picker, 'files', { value: [{ name: 'weekend.csv', size: text.length, text: () => Promise.resolve(text) }], configurable: true });
    document.getElementById('status')!.textContent = '';
    picker.dispatchEvent(new Event('change'));
    // The first choice also loads the file readers.
    const answered = () => document.getElementById('status')!.textContent || panel.querySelector('.saved-import-summary');
    for (let tries = 0; tries < 500 && !answered(); tries++) await new Promise((resolve) => setTimeout(resolve, 10));
  };
  await choose('name,lat,lon\n"unclosed');
  assert.match(document.getElementById('status')!.textContent!, /couldn’t be read/);
  await choose('name,lat,lon\nPier,51.5,-0.1\nNowhere,,');
  assert.match(panel.querySelector('.saved-import-summary')!.textContent!, /1 place found\. 1 place with no position/);
  assert.equal(kept(), null);
  assert.equal(panel.querySelector<HTMLInputElement>('input[type="text"]')!.value, 'weekend');
  panel.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.equal(kept().lists.at(-1)!.name, 'weekend');
  assert.equal(kept().lists.at(-1)!.entries[0].place.name, 'Pier');
});

test('Import is under the list of lists, not on one list’s page', () => {
  const { view } = setup();
  view.render();
  const panel = document.getElementById('lists')!;
  assert.ok(panel.querySelector('.saved-import'));
  panel.querySelector<HTMLButtonElement>('.saved-lists .result-row')!.click();
  assert.ok(panel.querySelector('.saved-list-page'));
  assert.equal(panel.querySelector('.saved-import'), null);
});
