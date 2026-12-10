import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// "Add a missing place" runs in the browser, so load it through Vite with a happy-dom window standing in for one.
// Every OpenStreetMap request goes to a fake server here: nothing is sent to openstreetmap.org.
type Request = { method: string; url: string; body: string };
let server: ViteDevServer;
let win: Window;
let requests: Request[] = [];
let routes: [RegExp, (request: Request) => Response][] = [];
let api: typeof import('../src/osm-api.ts');
let types: typeof import('../src/place-types.ts');
let editor: typeof import('../src/place-editor.ts');

function install(target: Record<string, unknown>) {
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage', 'sessionStorage', 'DOMParser', 'XMLSerializer',
    'HTMLElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MessageEvent', 'StorageEvent', 'BroadcastChannel',
    'getComputedStyle', 'requestAnimationFrame']) {
    if (target[key] !== undefined) Object.defineProperty(globals, key, { value: target[key], configurable: true, writable: true });
  }
}

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/?osm=test' });
  install(win as unknown as Record<string, unknown>);
  (globalThis as Record<string, unknown>).fetch = async (input: string | URL, init: RequestInit = {}) => {
    const request = { method: init.method ?? 'GET', url: String(input), body: typeof init.body === 'string' ? init.body : String(init.body ?? '') };
    requests.push(request);
    const route = routes.find(([pattern]) => pattern.test(request.method + ' ' + request.url));
    return route ? route[1](request) : new Response('not found', { status: 404 });
  };
  process.env.VITE_OSM_TEST_CLIENT_ID = 'test-client';
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  api = await server.ssrLoadModule('/src/osm-api.ts') as typeof api;
  types = await server.ssrLoadModule('/src/place-types.ts') as typeof types;
  editor = await server.ssrLoadModule('/src/place-editor.ts') as typeof editor;
});
after(async () => {
  for (const dialog of document.querySelectorAll('dialog')) dialog.close();
  await server?.close();
  await win?.happyDOM.close();
});
beforeEach(() => {
  for (const dialog of document.querySelectorAll('dialog')) dialog.close();
  requests = [];
  routes = [];
  document.body.replaceChildren();
});

test('?osm=test sends everything to the OpenStreetMap test server and turns adding places on there', () => {
  assert.equal(api.testServer, true);
  assert.equal(api.osmApi, 'https://master.apis.dev.openstreetmap.org');
  assert.equal(api.addPlacesEnabled, true);
});

test('everyday words find the right kind of place', async () => {
  const loaded = await types.loadPlaceTypes();
  const first = (text: string) => types.searchPlaceTypes(loaded, text)[0]?.id;
  assert.equal(types.searchPlaceTypes(loaded, 'coffee')[0]?.tags.amenity, 'cafe');
  assert.equal(first('café'), 'amenity/cafe');
  assert.equal(first('dentist'), 'amenity/dentist');
  assert.equal(first('teeth'), 'amenity/dentist');
  assert.equal(first('supermarket'), 'shop/supermarket');
  assert.equal(first('bench'), 'amenity/bench');
  assert.equal(types.searchPlaceTypes(loaded, '').length, 8);
  assert.deepEqual(types.searchPlaceTypes(loaded, 'zzzzqq'), []);
});

test('answers become OpenStreetMap tags, and unanswered questions add nothing', async () => {
  const loaded = await types.loadPlaceTypes();
  const cafe = loaded.types.find(({ id }) => id === 'amenity/cafe')!;
  const tags = types.newPlaceTags(loaded, cafe, ' Moonbeam ', { cuisine: ['coffee_shop', 'sandwich'], outdoor_seating: 'yes',
    diet_multi: ['vegan'], delivery: undefined }, { opening_hours: 'Mo-Fr 07:00-15:00', phone: '', website: ' ' });
  assert.deepEqual(tags, { amenity: 'cafe', name: 'Moonbeam', cuisine: 'coffee_shop;sandwich', outdoor_seating: 'yes',
    'diet:vegan': 'yes', opening_hours: 'Mo-Fr 07:00-15:00' });
  const dentist = loaded.types.find(({ id }) => id === 'amenity/dentist')!;
  assert.deepEqual(types.newPlaceTags(loaded, dentist, '', {}), { amenity: 'dentist', healthcare: 'dentist' });
});

test('name checks catch capitals, kind names and web addresses', async () => {
  const loaded = await types.loadPlaceTypes();
  const cafe = loaded.types.find(({ id }) => id === 'amenity/cafe')!;
  assert.equal(types.nameWarnings('MOONBEAM CAFE', cafe).length, 1);
  assert.equal(types.nameWarnings('Cafe', cafe).length, 1);
  assert.equal(types.nameWarnings('moonbeam.com', cafe).length, 1);
  assert.equal(types.nameWarnings('', cafe).length, 1);
  assert.deepEqual(types.nameWarnings('Moonbeam', cafe), []);
  const bench = loaded.types.find(({ id }) => id === 'amenity/bench')!;
  assert.deepEqual(types.nameWarnings('', bench), []);
});

test('a nearby place counts as a possible duplicate by kind or by name', async () => {
  const loaded = await types.loadPlaceTypes();
  const cafe = loaded.types.find(({ id }) => id === 'amenity/cafe')!;
  assert.equal(types.looksLikeDuplicate({ amenity: 'cafe', name: 'Other' }, cafe, 'Moonbeam'), true);
  assert.equal(types.looksLikeDuplicate({ shop: 'bakery', name: 'Moonbeam Café' }, cafe, 'moonbeam cafe'), true);
  assert.equal(types.looksLikeDuplicate({ shop: 'bakery', name: 'Crumbs' }, cafe, 'Moonbeam'), false);
  assert.equal(types.typeForTags(loaded, { amenity: 'cafe', name: 'x' })?.name, 'Cafe');
});

test('a new place is one tagged node in an osmChange, and the diff gives its new id', () => {
  const xml = api.newNodeXml([-114.0719, 51.0447], { amenity: 'cafe', name: 'Moonbeam & Co', empty: ' ' }, 42);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const node = doc.querySelector('osmChange > create > node')!;
  assert.equal(node.getAttribute('id'), '-1');
  assert.equal(node.getAttribute('changeset'), '42');
  assert.equal(node.getAttribute('lat'), '51.0447000');
  assert.equal(node.getAttribute('lon'), '-114.0719000');
  assert.deepEqual([...node.querySelectorAll('tag')].map((tag) => [tag.getAttribute('k'), tag.getAttribute('v')]),
    [['amenity', 'cafe'], ['name', 'Moonbeam & Co']]);
  assert.equal(api.createdFeature('<diffResult><node old_id="-1" new_id="9001" new_version="1"/></diffResult>'), 'node/9001');
  assert.equal(api.createdFeature('<diffResult/>'), undefined);
});

test('nearby features are measured from the pin, with buildings placed at their middle', () => {
  const found = api.taggedFeatures([
    { type: 'node', id: 1, lat: 51.0447, lon: -114.0719, tags: { amenity: 'cafe' } },
    { type: 'node', id: 2, lat: 51.04475, lon: -114.0718 },
    { type: 'node', id: 3, lat: 51.04485, lon: -114.0718 },
    { type: 'way', id: 4, nodes: [2, 3], tags: { shop: 'bakery', name: 'Crumbs' } },
    { type: 'node', id: 5, lat: 51.05, lon: -114.0719, tags: { amenity: 'bench' } },
  ], [-114.0719, 51.0447], 60);
  assert.deepEqual(found.map(({ feature }) => feature), ['node/1', 'way/4']);
  assert.ok(found[1].distance > 5 && found[1].distance < 20);
});

function signIn() {
  localStorage.setItem('wayline-osm-session', JSON.stringify({
    token: 'test-token', user: { id: 7, name: 'Tester' }, server: api.osmApi,
  }));
}

async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail('Timed out waiting for ' + label + '\n' + document.body.textContent);
}

const buttonNamed = (text: string) => [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === text) as HTMLButtonElement | undefined;

test('adding a café walks through type, details, a duplicate check and a review, then uploads one node', async () => {
  signIn();
  routes = [
    [/^GET .*\/api\/0\.6\/map\.json\?bbox=/, () => Response.json({ elements: [
      { type: 'node', id: 11, lat: 51.04471, lon: -114.07191, tags: { amenity: 'cafe', name: 'Old Bean' } },
    ] })],
    [/^PUT .*\/changeset\/create$/, () => new Response('555')],
    [/^POST .*\/changeset\/555\/upload$/, () => new Response('<diffResult><node old_id="-1" new_id="9001" new_version="1"/></diffResult>')],
    [/^PUT .*\/changeset\/555\/close$/, () => new Response('')],
  ];
  editor.openAddDialog({ map: () => undefined, openFeature: () => {} }, [-114.0719, 51.0447]);
  await until(() => Boolean(document.querySelector('.place-editor-search')), 'the type search');
  assert.ok(document.querySelector('.place-editor-test'), 'the test server banner shows');
  const search = document.querySelector<HTMLInputElement>('.place-editor-search')!;
  search.value = 'coffee';
  search.dispatchEvent(new Event('input'));
  buttonNamed('Cafe')!.click();
  const form = document.querySelector<HTMLFormElement>('.place-editor-dialog form')!;
  const name = form.querySelector<HTMLInputElement>('input:not([type])')!;
  name.value = 'Moonbeam';
  const survey = [...form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].at(-1)!;
  assert.equal(form.checkValidity(), false, 'the in-person box must be ticked first');
  survey.checked = true;
  form.requestSubmit();
  await until(() => Boolean(buttonNamed('No, it’s a new place')), 'the duplicate question');
  assert.match(document.body.textContent ?? '', /Old Bean/);
  buttonNamed('No, it’s a new place')!.click();
  await until(() => Boolean(buttonNamed('Save to OpenStreetMap')), 'the review');
  assert.match(document.querySelector('.place-editor-tags pre')!.textContent!, /amenity=cafe\nname=Moonbeam/);
  const comment = [...document.querySelectorAll<HTMLInputElement>('.place-editor-dialog input')].at(-1)!;
  assert.equal(comment.value, 'Add cafe Moonbeam');
  buttonNamed('Save to OpenStreetMap')!.click();
  await until(() => /Thanks for adding Moonbeam/.test(document.body.textContent ?? ''), 'the thank-you');

  const create = requests.find(({ url }) => url.endsWith('/changeset/create'))!;
  assert.match(create.body, /k="comment" v="Add cafe Moonbeam"/);
  assert.match(create.body, /k="created_by" v="Wayline"/);
  assert.match(create.body, /k="source" v="survey"/);
  const upload = requests.find(({ url }) => url.endsWith('/changeset/555/upload'))!;
  assert.match(upload.body, /<create><node id="-1" lat="51.0447000" lon="-114.0719000" changeset="555">/);
  assert.ok(requests.some(({ url }) => url.endsWith('/changeset/555/close')));
  assert.ok(requests.every(({ url }) => url.startsWith('https://master.apis.dev.openstreetmap.org/')), 'only the test server is called');
  assert.equal(document.querySelector<HTMLAnchorElement>('.contribute-status a')?.href, 'https://master.apis.dev.openstreetmap.org/node/9001');
  localStorage.clear();
});

test('people who are not signed in can send the new place as a note instead', async () => {
  localStorage.removeItem('wayline-osm-session');
  routes = [
    [/^GET .*\/map\.json/, () => Response.json({ elements: [] })],
    [/^POST .*\/notes\.json$/, () => Response.json({ properties: { id: 77 } })],
  ];
  editor.openAddDialog({ map: () => undefined, openFeature: () => {} }, [-114.0719, 51.0447]);
  await until(() => Boolean(document.querySelector('.place-editor-search')), 'the type search');
  const search = document.querySelector<HTMLInputElement>('.place-editor-search')!;
  search.value = 'bench';
  search.dispatchEvent(new Event('input'));
  buttonNamed('Bench')!.click();
  const form = document.querySelector<HTMLFormElement>('.place-editor-dialog form')!;
  [...form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].at(-1)!.checked = true;
  form.requestSubmit();
  await until(() => Boolean(buttonNamed('Send as a note instead')), 'the review');
  assert.equal(buttonNamed('Save to OpenStreetMap'), undefined);
  buttonNamed('Send as a note instead')!.click();
  await until(() => /local mappers can add the place/.test(document.body.textContent ?? ''), 'the note thank-you');
  const note = requests.find(({ url }) => url.endsWith('/notes.json'))!;
  const params = new URLSearchParams(note.body);
  assert.match(params.get('text')!, /What it is: Bench/);
  assert.equal(params.get('lat'), '51.0447000');
});

test('choosing a place that is already there opens it instead of adding a second one', async () => {
  routes = [[/^GET .*\/map\.json/, () => Response.json({ elements: [
    { type: 'node', id: 11, lat: 51.04471, lon: -114.07191, tags: { amenity: 'cafe', name: 'Old Bean' } },
  ] })]];
  let opened: string | undefined;
  editor.openAddDialog({ map: () => undefined, openFeature: (feature) => { opened = feature; } }, [-114.0719, 51.0447]);
  await until(() => Boolean(document.querySelector('.place-editor-search')), 'the type search');
  const search = document.querySelector<HTMLInputElement>('.place-editor-search')!;
  search.value = 'cafe';
  search.dispatchEvent(new Event('input'));
  buttonNamed('Cafe')!.click();
  const form = document.querySelector<HTMLFormElement>('.place-editor-dialog form')!;
  [...form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].at(-1)!.checked = true;
  form.requestSubmit();
  await until(() => Boolean(document.querySelector('.place-editor-match')), 'the duplicate list');
  document.querySelector<HTMLButtonElement>('.place-editor-match')!.click();
  assert.equal(opened, 'node/11');
  assert.ok(!requests.some(({ method }) => method !== 'GET'), 'nothing was saved');
});
