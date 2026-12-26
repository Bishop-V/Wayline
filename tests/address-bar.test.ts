import assert from 'node:assert/strict';
import { after, before, beforeEach, mock, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { addressHash } from '../src/address.ts';
import type { AddressCamera, AddressPanel } from '../src/address.ts';

const calgary: AddressCamera = { center: [-114.07, 51.05], zoom: 14 };
const cafe: AddressPanel = { kind: 'place', reference: 'node/1' };
const tea: AddressPanel = { kind: 'search', query: 'tea' };

// A browser's history, as far as the address bar uses it.
const entries: string[] = [];
const page = { hash: '', pathname: '/', search: '' };
const presses: (() => void)[] = [];
Object.assign(globalThis, {
  location: page,
  history: {
    state: null,
    pushState(_: unknown, __: string, url: string) { entries.push(url); page.hash = url.slice(1); },
    replaceState(_: unknown, __: string, url: string) { entries[entries.length - 1] = url; page.hash = url.slice(1); },
  },
  document: { addEventListener: (_: string, run: () => void) => { presses.push(run); } },
});

let server: ViteDevServer;
let createAddressBar: typeof import('../src/address-bar.ts').createAddressBar;

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  ({ createAddressBar } = await server.ssrLoadModule('/src/address-bar.ts') as typeof import('../src/address-bar.ts'));
  mock.timers.enable({ apis: ['setTimeout'] });
});
after(async () => {
  mock.timers.reset();
  await server.close();
});

function open() {
  const screen = { panel: { kind: 'none' } as AddressPanel, camera: calgary, loading: false, editing: 0, flights: [] as boolean[] };
  const bar = createAddressBar({
    panel: () => screen.panel,
    viewport: () => screen.camera,
    loading: () => screen.loading,
    show: async (panel, fly) => { screen.panel = panel; screen.flights.push(fly); },
    moveMap: (camera) => { screen.camera = camera; },
    openEditor: () => { screen.editing++; },
  });
  const settle = () => { bar.schedule(); mock.timers.tick(200); };
  return { screen, bar, settle, press: () => presses.forEach((run) => run()) };
}
const url = (panel: AddressPanel, camera = calgary) => '/#' + addressHash(panel, camera);

beforeEach(() => {
  entries.splice(0, entries.length, '/');
  presses.length = 0;
  page.hash = '';
});

test('opening a panel adds a history entry, and moving the map rewrites it', () => {
  const { screen, settle, press } = open();
  settle();
  press();
  screen.panel = cafe;
  settle();
  const moved = { ...calgary, zoom: 16 };
  screen.camera = moved;
  settle();
  assert.deepEqual(entries, [url({ kind: 'none' }), url(cafe, moved)]);
});

test('what opens before the first press rewrites the entry the page opened with', () => {
  const { screen, settle } = open();
  screen.panel = cafe;
  settle();
  assert.deepEqual(entries, [url(cafe)]);
});

test('the address waits for what is still loading', () => {
  const { screen, settle } = open();
  screen.loading = true;
  settle();
  assert.deepEqual(entries, ['/']);
  screen.loading = false;
  screen.panel = cafe;
  mock.timers.tick(200);
  assert.deepEqual(entries, [url(cafe)]);
});

test('Back puts the panel and the map position back without a new entry', async () => {
  const { screen, bar, settle, press } = open();
  screen.panel = cafe;
  settle();
  press();
  const before = { ...calgary, zoom: 11 };
  page.hash = '#' + addressHash(tea, before);
  await bar.restore();
  assert.deepEqual(screen.panel, tea);
  assert.deepEqual(screen.camera, before);
  assert.deepEqual(screen.flights, [false]);
  mock.timers.tick(200);
  assert.equal(entries.length, 1);
});

test('a place with no map position in the address is flown to', async () => {
  const { screen, bar } = open();
  page.hash = '#place=node/1';
  await bar.restore();
  assert.deepEqual(screen.flights, [true]);
});

test('the map editor and the account settings keep their own address', async () => {
  const { screen, bar, settle } = open();
  screen.panel = cafe;
  for (const hash of ['#edit', '#account=sync']) {
    page.hash = hash;
    settle();
    await bar.restore();
    mock.timers.tick(200);
    assert.equal(page.hash, hash);
  }
  assert.equal(screen.editing, 1);
  assert.deepEqual(screen.flights, []);
});
