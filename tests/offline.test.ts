import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { FakeCaches, pmtiles, sha256, Site, site, tarGz } from './helpers/offline-site.ts';

// Keeping areas on a device: two cities in different countries beside each other, updates that stop halfway, and
// what is read when the site can't be reached.
const nairobi: [number, number, number, number] = [36.6, -1.5, 37.1, -1.1];
const bern: [number, number, number, number] = [7.3, 46.9, 7.5, 47.0];
const assets = tarGz({ 'fonts/Noto Sans Regular/0-255.pbf': 'letters', 'sprites/light.png': 'icons' });
// The zoom 8 tiles that hold each city.
const nairobiTile = [8, 154, 129] as const;
const bernTile = [8, 133, 90] as const;

let server: ViteDevServer;
let store: typeof import('../src/offline-store.ts');
let map: typeof import('../src/offline-map.ts');
let ui: typeof import('../src/offline.ts');
let win: Window;
let caches: FakeCaches;
let web: Site;
let worker: { registered: number; unregistered: number };
const device = { onLine: true, storage: { estimate: async () => ({ quota: 1e9, usage: 0 }), persist: async () => true } } as Record<string, unknown>;

before(async () => {
  win = new Window({ url: site });
  for (const key of ['window', 'document', 'location', 'localStorage', 'HTMLElement', 'CSS']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: device, configurable: true });
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
  });
  store = await server.ssrLoadModule('/src/offline-store.ts') as typeof store;
  map = await server.ssrLoadModule('/src/offline-map.ts') as typeof map;
  ui = await server.ssrLoadModule('/src/offline.ts') as typeof ui;
});
after(() => server?.close());

beforeEach(async () => {
  caches = new FakeCaches();
  web = new Site();
  worker = { registered: 0, unregistered: 0 };
  Object.assign(globalThis, { caches, fetch: web.fetch });
  device.onLine = true;
  device.serviceWorker = {
    register: async () => { worker.registered++; },
    getRegistration: async () => ({ unregister: async () => { worker.unregistered++; } }),
  };
  web.offer('nairobi', 'Nairobi', nairobi, { map: pmtiles(nairobi, { [nairobiTile.join('/')]: 'Nairobi' }), assets });
  web.offer('bern', 'Bern', bern, { map: pmtiles(bern, { [bernTile.join('/')]: 'Bern' }), assets });
  // Forgets what the test before kept.
  await store.removePack('none');
  web.asked = [];
  worker.unregistered = 0;
});

const install = (id: string, progress = () => {}, signal = new AbortController().signal) => store.installPack(id, progress, signal);
const names = async () => (await store.installedPacks()).map(({ name }) => name).sort();
const text = (tile?: { data: ArrayBuffer }) => tile && new TextDecoder().decode(tile.data);
const savedText = async (tile: readonly [number, number, number]) => text((await map.savedTile(...tile)).tile);

test('two areas in different countries are kept side by side, and share their fonts', async () => {
  await install('nairobi');
  const first = web.asked.length;
  await install('bern');
  assert.deepEqual(await names(), ['Bern', 'Nairobi']);
  const later = web.asked.slice(first);
  assert.equal(later.filter((path) => path.startsWith('packs/files/')).length, 1, 'only the second map');
  assert.ok(!later.some((path) => path.startsWith('assets/')), 'the app is saved once');
  assert.equal(await savedText(nairobiTile), 'Nairobi');
  assert.equal(await savedText(bernTile), 'Bern');
  assert.equal(await savedText([8, 0, 0]), undefined, 'and nothing for the rest of the world');

  await store.removePack('nairobi');
  assert.deepEqual(await names(), ['Bern']);
  assert.equal(await savedText(nairobiTile), undefined);
  assert.equal(await savedText(bernTile), 'Bern', 'the other area stays whole');
  assert.equal(worker.unregistered, 0);
  await store.removePack('bern');
  assert.deepEqual(await caches.keys(), [], 'nothing is left behind');
  assert.equal(worker.unregistered, 1);
});

test('an update that stops halfway keeps the version before it, and only fetches the rest later', async () => {
  await install('bern');
  const old = web.packs.get('bern')!;
  const newAssets = tarGz({ 'fonts/Noto Sans Regular/0-255.pbf': 'new letters' });
  web.offer('bern', 'Bern', bern, { map: pmtiles(bern, { [bernTile.join('/')]: 'New Bern' }), assets: newAssets });
  const update = web.packs.get('bern')!;
  assert.ok(!store.sameFiles(old, update));

  // The person cancels once the map is here and the fonts are not.
  const stop = new AbortController();
  web.answer = (path) => { if (path.endsWith(update.parts[1].file)) stop.abort(); return undefined; };
  await assert.rejects(install('bern', () => {}, stop.signal));
  web.answer = undefined;
  assert.equal((await store.installedPacks())[0].version, old.version);
  assert.equal(await savedText(bernTile), 'Bern');

  assert.equal(await store.downloadSize(update), newAssets.length, 'the map is here already');
  web.asked = [];
  await install('bern');
  assert.deepEqual(web.asked.filter((path) => path.startsWith('packs/files/')), ['packs/files/' + update.parts[1].file]);
  assert.equal((await store.installedPacks())[0].version, update.version);
  assert.equal(await savedText(bernTile), 'New Bern');
  const files = await caches.open('wayline-offline:/:files');
  assert.equal((await files.keys()).length, 1, 'the old map is gone');
});

test('an area’s places are kept unpacked, to be read where they lie', async () => {
  const places = new Uint8Array(readFileSync(new URL('./fixtures/bern.sqlite.gz', import.meta.url)));
  web.offer('bern', 'Bern', bern, { map: pmtiles(bern, {}), assets, places });
  await install('bern');
  const file = await store.packFile((await store.installedPacks())[0], 'places');
  assert.equal(await file!.slice(0, 15).text(), 'SQLite format 3');
  assert.equal(await store.downloadSize(web.packs.get('bern')!), 0);
});

test('a download goes on from where the connection dropped', async () => {
  const { file } = web.packs.get('bern')!.parts[0];
  const bytes = web.files.get('api/wayline/v1/packs/files/' + file)!;
  web.answer = (path, range) => {
    if (!path.endsWith(file) || range) return undefined;
    let sent = false;
    return new Response(new ReadableStream({
      pull(controller) {
        if (sent) controller.error(new TypeError('network error'));
        else controller.enqueue(bytes.slice(0, 40));
        sent = true;
      },
    }));
  };
  await install('bern');
  assert.ok(web.asked.includes('packs/files/' + file + ' bytes=40-'), web.asked.join('\n'));
  assert.equal(await savedText(bernTile), 'Bern');
});

test('a damaged file, a full device and a changed list are said plainly, and nothing is kept as an area', async () => {
  const { file } = web.packs.get('bern')!.parts[0];
  const { length } = web.files.get('api/wayline/v1/packs/files/' + file)!;
  web.answer = (path) => (path.endsWith(file) ? new Response(new Uint8Array(length)) : undefined);
  await assert.rejects(install('bern'), /damaged/);
  web.answer = (path) => (path.endsWith(file) ? new Response(null, { status: 404 }) : undefined);
  await assert.rejects(install('bern'), /just changed/);
  web.answer = undefined;
  const { storage } = device;
  device.storage = { estimate: async () => ({ quota: 100, usage: 90 }) };
  await assert.rejects(install('bern'), /enough space/);
  device.storage = storage;
  assert.deepEqual(await names(), []);
});

test('the map reads the site first, and the saved areas when it can’t be reached', async () => {
  const url = site + 'maps/basemap/world.pmtiles';
  web.files.set('maps/basemap/world.pmtiles', pmtiles([-180, -85, 180, 85], { [bernTile.join('/')]: 'online Bern', '0/0/0': 'world' }, 15));
  await install('bern');
  const basemap = new map.Basemap(url);
  assert.equal(text(await basemap.getZxy(...bernTile)), 'online Bern');
  assert.equal((await basemap.getHeader()).maxZoom, 15);

  web.online = false;
  const started = new map.Basemap(url);
  const header = await started.getHeader();
  assert.deepEqual([header.maxZoom, header.minLon, header.maxLat], [14, bern[0], bern[3]]);
  assert.equal(text(await started.getZxy(...bernTile)), 'Bern');
  assert.equal(await started.getZxy(...nairobiTile), undefined, 'elsewhere the map draws a wider tile');

  device.onLine = false;
  web.asked = [];
  assert.equal(text(await started.getZxy(...bernTile)), 'Bern');
  assert.deepEqual(web.asked, [], 'a device that knows it is offline doesn’t ask');

  device.onLine = web.online = true;
  assert.equal(text(await started.getZxy(...bernTile)), 'online Bern', 'and it recovers');

  await store.removePack('bern');
  web.online = false;
  await assert.rejects(new map.Basemap(url).getZxy(...bernTile), /fetch/, 'with nothing saved the map says it could not load');
});

/** Runs the worker as a browser would, and asks it for a path. */
function startWorker() {
  const listeners: Record<string, (event: unknown) => void> = {};
  runInNewContext(readFileSync(new URL('../public/offline-worker.js', import.meta.url), 'utf8'), {
    self: { registration: { scope: site }, clients: { claim() {} }, skipWaiting() {}, addEventListener: (type: string, listener: () => void) => { listeners[type] = listener; } },
    caches, fetch: web.fetch, URL, Response,
  });
  return {
    async ask(path: string) {
      let answer: Promise<Response> | undefined;
      listeners.fetch({ request: new Request(site + path), respondWith: (response: Promise<Response>) => { answer = response; } });
      return answer && (await answer).text().catch(() => 'failed');
    },
    async activate() {
      let work: Promise<unknown> | undefined;
      listeners.activate({ waitUntil: (promise: Promise<unknown>) => { work = promise; } });
      await work;
    },
  };
}

test('without a connection the worker opens the app with its fonts, and leaves everything else alone', async () => {
  await install('bern');
  await caches.open('bowmap:/content');
  const { ask, activate } = startWorker();
  await activate();
  assert.ok(!(await caches.keys()).some((name) => name.startsWith('bowmap:')), 'the older kind of download goes');
  web.online = false;
  assert.equal(await ask(''), '<p>one');
  assert.equal(await ask('assets/one.js'), 'one');
  assert.equal(await ask('maps/fonts/Noto%20Sans%20Regular/0-255.pbf'), 'letters');
  assert.equal(await ask('maps/sprites/light.png'), 'icons');
  assert.equal(await ask('api/wayline/v1/meta'), undefined);
  assert.equal(await ask('maps/basemap/world.pmtiles'), undefined);
  assert.equal(await ask('osm-login.html'), undefined);
});

test('a new version of the app is saved when the page opens, for people with an area', async () => {
  await store.refreshSavedApp();
  assert.deepEqual(web.asked, [], 'nobody else downloads it');
  await install('bern');
  web.setApp('two');
  web.asked = [];
  await store.refreshSavedApp();
  assert.ok(!web.asked.includes('assets/same-abc.js'), 'a file that is the same is not fetched again');
  web.online = false;
  const { ask } = startWorker();
  assert.equal(await ask(''), '<p>two');
  assert.equal(await ask('assets/same-abc.js'), 'same');
  assert.equal((await caches.keys()).filter((name) => name.includes(':app:')).length, 1);
});

test('saving the app stops at the first file that fails', async () => {
  const files = Array.from({ length: 30 }, (_, index) => `assets/${index}.js`);
  const hashes = Object.fromEntries(files.map((file) => [file, sha256(file)]));
  web.answer = (path) => {
    if (path === 'offline-assets.json') return Response.json({ version: 'many', files, hashes });
    if (!path.startsWith('assets/')) return undefined;
    // The last file listed is the first one asked for.
    return path === files.at(-1) ? new Response('', { status: 404 }) : new Response(path);
  };
  await assert.rejects(install('bern'), /The app changed/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(web.asked.filter((path) => path.startsWith('assets/')).length <= 6, 'no more are started');
});

test('the list shows the areas around the map first, with plain sizes', () => {
  const pack = (id: string, name: string, bounds: number[]) => ({ id, name, bounds, size_bytes: 1, version: '1' }) as never;
  const list = ui.listAreas(
    [pack('a', 'Accra', [-0.4, 5.4, 0, 5.8]), pack('n', 'Nairobi', nairobi), pack('b', 'Bern', bern)],
    [pack('z', 'Zagreb', [15.8, 45.7, 16.2, 45.9])], new Map([['b', 5]]), [36.8, -1.3],
  );
  assert.deepEqual(list.map(({ name }) => name), ['Nairobi', 'Accra', 'Bern', 'Zagreb']);
  assert.deepEqual(list.map(({ saved }) => saved), [false, false, false, true], 'one the server dropped can still be removed');
  assert.equal(list[2].updateSize, 5);
  assert.deepEqual([400, 850_000, 4_240_000, 119_600_000, 999_700_000, 1_340_000_000].map(ui.fileSize), ['1 KB', '850 KB', '4.2 MB', '120 MB', '1 GB', '1.3 GB']);
});

test('the panel downloads, updates and removes an area, and says so', async () => {
  win.document.body.innerHTML = '<ul id="offline-list"></ul><p id="offline-status"></p>';
  const rows = () => [...win.document.querySelectorAll('li')].map((row) => [
    row.querySelector('div')!.firstChild!.textContent, row.querySelector('small')!.textContent, ...[...row.querySelectorAll('button')].map((button) => button.textContent),
  ].join(' | '));
  const status = () => win.document.querySelector('#offline-status')!.textContent;
  const until = async (done: () => boolean) => {
    for (let tries = 0; !done(); tries++) {
      assert.ok(tries < 200, rows().join('\n') + '\n' + status());
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const press = (label: string) => (win.document.querySelector(`button[aria-label="${label}"]`) as unknown as HTMLButtonElement).click();
  const open = ui.offlinePanel(() => [7.4, 46.95]);
  open();
  await until(() => rows().length === 2);
  assert.deepEqual(rows(), ['Bern | 1 KB | Download', 'Nairobi | 1 KB | Download']);
  press('Download Bern');
  await until(() => status() === 'Bern is ready to use offline.');
  assert.deepEqual(rows(), ['Bern | Downloaded, 1 KB | Remove', 'Nairobi | 1 KB | Download']);

  web.offer('bern', 'Bern', bern, { map: pmtiles(bern, { [bernTile.join('/')]: 'New Bern' }), assets });
  open();
  await until(() => rows()[0].includes('Update available'));
  assert.equal(rows()[0], 'Bern | Update available, 1 KB | Remove | Update');
  press('Update Bern');
  await until(() => status() === 'Bern is ready to use offline.');

  web.online = false;
  open();
  await until(() => status() === 'You’re offline. The areas above are on this device.');
  assert.deepEqual(rows(), ['Bern | Downloaded, 1 KB | Remove']);
  press('Remove Bern');
  await until(() => status() === 'Bern was removed from this device.');
  assert.deepEqual(rows(), []);
});
