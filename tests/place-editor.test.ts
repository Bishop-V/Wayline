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
let questions: typeof import('../src/type-questions.ts');
let contribute: typeof import('../src/contribute.ts');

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
  questions = await server.ssrLoadModule('/src/type-questions.ts') as typeof questions;
  contribute = await server.ssrLoadModule('/src/contribute.ts') as typeof contribute;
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
  // Typed the way it's printed on a sign; saved in the North American OSM format.
  const phone = form.querySelector<HTMLInputElement>('input[type="tel"]')!;
  phone.value = '(403) 284-7248';
  phone.dispatchEvent(new Event('change'));
  assert.equal(phone.value, '+1-403-284-7248', 'the box shows the saved format as soon as the person leaves it');
  const survey = [...form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].at(-1)!;
  assert.equal(form.checkValidity(), false, 'the in-person box must be ticked first');
  survey.checked = true;
  form.requestSubmit();
  await until(() => Boolean(buttonNamed('No, it’s a new place')), 'the duplicate question');
  assert.match(document.body.textContent ?? '', /Old Bean/);
  buttonNamed('No, it’s a new place')!.click();
  await until(() => Boolean(buttonNamed('Save to OpenStreetMap')), 'the review');
  assert.match(document.querySelector('.place-editor-tags pre')!.textContent!, /amenity=cafe\nname=Moonbeam/);
  assert.match(document.querySelector('.place-editor-tags pre')!.textContent!, /phone=\+1-403-284-7248/);
  const comment = [...document.querySelectorAll<HTMLInputElement>('.place-editor-dialog input')].at(-1)!;
  assert.equal(comment.value, '', 'the person writes the description themselves');
  assert.equal(comment.required, true);
  buttonNamed('Save to OpenStreetMap')!.click();
  assert.ok(!requests.some(({ method }) => method !== 'GET'), 'nothing is saved without a description');
  assert.match(document.querySelector('.contribute-status')!.textContent!, /Describe your change/);
  comment.value = 'Add cafe Moonbeam';
  buttonNamed('Save to OpenStreetMap')!.click();
  await until(() => /Thanks for adding Moonbeam/.test(document.body.textContent ?? ''), 'the thank-you');

  const create = requests.find(({ url }) => url.endsWith('/changeset/create'))!;
  assert.match(create.body, /k="comment" v="Add cafe Moonbeam"/);
  assert.match(create.body, /k="created_by" v="Wayline"/);
  assert.match(create.body, /k="source" v="survey"/);
  const upload = requests.find(({ url }) => url.endsWith('/changeset/555/upload'))!;
  assert.match(upload.body, /<create><node id="-1" lat="51.0447000" lon="-114.0719000" changeset="555">/);
  assert.match(upload.body, /<tag k="phone" v="\+1-403-284-7248"\/>/);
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

test('going back to the kind of place keeps what was filled in, and a failed check for places nearby is tried again', async () => {
  let fails = true;
  routes = [[/^GET .*\/map\.json/, () => fails ? new Response('', { status: 503 }) : new Response(JSON.stringify({ elements: [] }))]];
  editor.openAddDialog({ map: () => undefined, openFeature: () => {} }, [-114.0719, 51.0447]);
  await until(() => Boolean(document.querySelector('.place-editor-search')), 'the type search');
  const pickCafe = () => {
    const search = document.querySelector<HTMLInputElement>('.place-editor-search')!;
    search.value = 'cafe';
    search.dispatchEvent(new Event('input'));
    document.querySelector<HTMLButtonElement>('.place-editor-type')!.click();
  };
  pickCafe();
  const form = () => document.querySelector<HTMLFormElement>('.place-editor-dialog form')!;
  const survey = () => [...form().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].at(-1)!;
  form().querySelector<HTMLInputElement>('input')!.value = 'Moonbeam';
  survey().checked = true;
  buttonNamed('Back')!.click();
  pickCafe();
  assert.equal(form().querySelector<HTMLInputElement>('input')!.value, 'Moonbeam');
  assert.equal(survey().checked, true);

  form().requestSubmit();
  await until(() => /couldn’t check OpenStreetMap/.test(document.body.textContent ?? ''), 'the warning');
  fails = false;
  buttonNamed('Back')!.click();
  form().requestSubmit();
  await until(() => /Here’s what you’re adding/.test(document.body.textContent ?? ''), 'the review');
  assert.doesNotMatch(document.body.textContent!, /couldn’t check OpenStreetMap/);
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

const nodeXml = (lat: number, lon: number) => `<osm version="0.6"><node id="11" visible="true" version="4" changeset="9" timestamp="2026-01-01T00:00:00Z" user="someone" uid="3" lat="${lat}" lon="${lon}"><tag k="amenity" v="cafe"/><tag k="name" v="Old Bean"/></node></osm>`;
const oldBean = { feature: 'node/11', name: 'Old Bean', point: [-114.0719, 51.0447] as [number, number] };
// About 30 m north-east of Old Bean.
const nearSpot: [number, number] = [-114.07160, 51.04489];

test('directions and distances read naturally', () => {
  assert.equal(editor.direction([0, 0], [0, 1]), 'north');
  assert.equal(editor.direction([0, 0], [1, 1]), 'north-east');
  assert.equal(editor.direction([0, 0], [-1, 0]), 'west');
  assert.equal(editor.distanceText(31.4), '31 m');
  assert.equal(editor.distanceText(1530), '1.5 km');
});

test('moving a node keeps its tags and loaded version and changes only its position', () => {
  const doc = new DOMParser().parseFromString(nodeXml(51.0447, -114.0719), 'application/xml');
  const loaded = { feature: 'node/11', element: doc.querySelector('node')!, tags: { amenity: 'cafe', name: 'Old Bean' }, version: 4 };
  assert.deepEqual(api.nodePoint(loaded), [-114.0719, 51.0447]);
  const moved = new DOMParser().parseFromString(api.movedNodeXml(loaded, nearSpot, 77), 'application/xml').querySelector('modify > node')!;
  assert.deepEqual(moved.getAttributeNames().sort(), ['changeset', 'id', 'lat', 'lon', 'version']);
  assert.equal(moved.getAttribute('version'), '4');
  assert.equal(moved.getAttribute('lat'), '51.0448900');
  assert.equal(moved.getAttribute('lon'), '-114.0716000');
  assert.equal(moved.querySelectorAll('tag').length, 2);
  assert.equal(api.nodePoint({ ...loaded, feature: 'way/11' }), undefined);
});

test('moving a pin a short way saves one changed node after an in-person check', async () => {
  signIn();
  routes = [
    [/^GET .*\/api\/0\.6\/node\/11$/, () => new Response(nodeXml(51.0447, -114.0719))],
    [/^PUT .*\/changeset\/create$/, () => new Response('556')],
    [/^POST .*\/changeset\/556\/upload$/, () => new Response('<diffResult><node old_id="11" new_id="11" new_version="5"/></diffResult>')],
    [/^PUT .*\/changeset\/556\/close$/, () => new Response('')],
  ];
  editor.openMoveDialog({ map: () => undefined, openFeature: () => {} }, oldBean, nearSpot);
  await until(() => Boolean(buttonNamed('Save to OpenStreetMap')), 'the move confirmation');
  assert.match(document.body.textContent ?? '', /Move Old Bean 3\d m north-east/);
  assert.equal(document.querySelector('.place-editor-warning'), null);
  buttonNamed('Save to OpenStreetMap')!.click();
  assert.ok(!requests.some(({ method }) => method !== 'GET'), 'nothing is saved before the in-person box is ticked');
  document.querySelector<HTMLInputElement>('.place-editor-dialog input[type="checkbox"]')!.checked = true;
  const comment = [...document.querySelectorAll<HTMLInputElement>('.place-editor-dialog input')].at(-1)!;
  assert.equal(comment.value, '', 'the description starts empty');
  buttonNamed('Save to OpenStreetMap')!.click();
  assert.ok(!requests.some(({ method }) => method !== 'GET'), 'nothing is saved without a description');
  comment.value = 'Move Old Bean to its entrance';
  buttonNamed('Save to OpenStreetMap')!.click();
  await until(() => /Thanks for fixing Old Bean/.test(document.body.textContent ?? ''), 'the thank-you');
  const create = requests.find(({ url }) => url.endsWith('/changeset/create'))!;
  assert.match(create.body, /k="comment" v="Move Old Bean to its entrance"/);
  const upload = requests.find(({ url }) => url.endsWith('/changeset/556/upload'))!;
  assert.match(upload.body, /<modify><node id="11" version="4" lat="51.0448900" lon="-114.0716000" changeset="556">/);
  localStorage.clear();
});

test('a move longer than the limit can only be sent as a note', async () => {
  signIn();
  routes = [
    [/^GET .*\/api\/0\.6\/node\/11$/, () => new Response(nodeXml(51.0447, -114.0719))],
    [/^POST .*\/notes\.json$/, () => Response.json({ properties: { id: 78 } })],
  ];
  editor.openMoveDialog({ map: () => undefined, openFeature: () => {} }, oldBean, [-114.0719, 51.0547]);
  await until(() => Boolean(buttonNamed('Send a note instead')), 'the note offer');
  assert.equal(buttonNamed('Save to OpenStreetMap'), undefined);
  assert.match(document.querySelector('.place-editor-warning')!.textContent!, /further than Wayline moves places/);
  document.querySelector<HTMLInputElement>('.place-editor-dialog input[type="checkbox"]')!.checked = true;
  buttonNamed('Send a note instead')!.click();
  await until(() => /local mappers can move the place/.test(document.body.textContent ?? ''), 'the note thank-you');
  const params = new URLSearchParams(requests.find(({ url }) => url.endsWith('/notes.json'))!.body);
  assert.match(params.get('text')!, /Old Bean is here, 1\.1 km north of where the map shows it/);
  assert.equal(params.get('lat'), '51.0547000');
  localStorage.clear();
});

test('a place drawn as an outline goes to a note, and a pin left in place changes nothing', async () => {
  signIn();
  routes = [[/^GET .*\/api\/0\.6\/way\/5$/, () => new Response('<osm><way id="5" visible="true" version="2"><nd ref="1"/><tag k="shop" v="bakery"/></way></osm>')]];
  editor.openMoveDialog({ map: () => undefined, openFeature: () => {} }, { feature: 'way/5', name: 'Crumbs', point: oldBean.point }, nearSpot);
  await until(() => Boolean(buttonNamed('Send a note instead')), 'the note offer');
  assert.equal(buttonNamed('Save to OpenStreetMap'), undefined);
  routes = [[/^GET .*\/api\/0\.6\/node\/11$/, () => new Response(nodeXml(51.0447, -114.0719))]];
  editor.openMoveDialog({ map: () => undefined, openFeature: () => {} }, oldBean, [-114.07190001, 51.04470001]);
  await until(() => /nothing to move/.test(document.body.textContent ?? ''), 'the nothing-to-move message');
  localStorage.clear();
});

test('answers on a place already on the map keep values the questions do not list', async () => {
  const loaded = await types.loadPlaceTypes();
  const cafe = loaded.types.find(({ id }) => id === 'amenity/cafe')!;
  const field = (id: string) => loaded.fields[id];
  const tags = { amenity: 'cafe', cuisine: 'coffee_shop;local_speciality', 'diet:vegan': 'yes', 'diet:halal': 'only' };
  const answers = questions.currentAnswers(loaded, cafe, tags);
  assert.deepEqual(answers.cuisine, ['coffee_shop', 'local_speciality']);
  assert.deepEqual(answers.diet_multi, ['vegan']);
  // Ticking sandwich keeps the unlisted value; unticking coffee shop drops only that.
  assert.deepEqual(questions.questionChanges(field('cuisine'), ['sandwich'], tags), { cuisine: 'local_speciality;sandwich' });
  assert.deepEqual(questions.questionChanges(field('cuisine'), ['coffee_shop', 'local_speciality'], tags), {});
  // An unticked box removes only a "yes"; diet:halal=only is left alone.
  assert.deepEqual(questions.questionChanges(field('diet_multi'), [], tags), { 'diet:vegan': null });
  assert.deepEqual(questions.questionChanges(field('outdoor_seating'), undefined, tags), {});
  assert.deepEqual(questions.questionChanges(field('outdoor_seating'), 'yes', tags), { outdoor_seating: 'yes' });
});

test('Suggest an edit asks questions that fit the kind of place and shows the changes in words', async () => {
  signIn();
  const xml = '<osm><node id="12" visible="true" version="3" lat="51.0447" lon="-114.0719"><tag k="amenity" v="cafe"/>'
    + '<tag k="name" v="Moonbeam"/><tag k="cuisine" v="coffee_shop"/></node></osm>';
  routes = [
    [/^GET .*\/api\/0\.6\/node\/12$/, () => new Response(xml)],
    [/^PUT .*\/changeset\/create$/, () => new Response('557')],
    [/^POST .*\/changeset\/557\/upload$/, () => new Response('<diffResult/>')],
    [/^PUT .*\/changeset\/557\/close$/, () => new Response('')],
  ];
  const place = { id: 'osm:node/12', osm: 'node/12', name: 'Moonbeam', point: [-114.0719, 51.0447] as [number, number], kind: 'cafe' };
  contribute.openContribution(place, 'edit');
  await until(() => /More about this coffeehouse/.test(document.body.textContent ?? ''), 'the cafe questions');
  const form = document.querySelector<HTMLFormElement>('.contribute-dialog form')!;
  const seating = [...form.querySelectorAll('label')].find((label) => label.textContent?.startsWith('Outdoor Seating'))!.querySelector('select')!;
  seating.value = 'yes';
  const sandwich = [...form.querySelectorAll('label')].find((label) => label.textContent?.trim() === 'Sandwich')!.querySelector('input')!;
  sandwich.checked = true;
  const comment = [...form.querySelectorAll<HTMLInputElement>('input')].find((input) => input.required && !input.type.match(/tel|url/) && input.placeholder.startsWith('For example'))!;
  assert.equal(comment.value, '', 'the description starts empty');
  const phone = form.querySelector<HTMLInputElement>('input[type="tel"]')!;
  phone.value = '311';
  phone.dispatchEvent(new Event('change'));
  assert.match(form.querySelector('.phone-problem')!.textContent!, /too short to be a full phone number in Canada/);
  phone.value = '1 855 326 1314';
  phone.dispatchEvent(new Event('change'));
  assert.equal(phone.value, '+1-855-326-1314');
  assert.equal(form.querySelector<HTMLElement>('.phone-problem')!.hidden, true);
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.match(document.querySelector('.contribute-status')!.textContent!, /Describe your change/);
  comment.value = 'Add seating, sandwiches and the phone number from the sign';
  form.requestSubmit();
  await until(() => Boolean(buttonNamed('Save to OpenStreetMap')), 'the review');
  const review = document.querySelector('.contribute-changes')!.textContent!;
  assert.match(review, /PhoneAdded: \+1-855-326-1314/);
  assert.match(review, /Outdoor SeatingAdded: Yes/);
  assert.match(review, /CuisinesCoffee Shop → Coffee Shop, Sandwich/);
  // Back from the review keeps everything that was filled in.
  buttonNamed('Back')!.click();
  assert.equal(document.querySelector('.contribute-dialog form'), form);
  assert.deepEqual([phone.value, seating.value, sandwich.checked, comment.value],
    ['+1-855-326-1314', 'yes', true, 'Add seating, sandwiches and the phone number from the sign']);
  form.requestSubmit();
  assert.equal(document.querySelector('.contribute-changes')!.textContent, review);
  buttonNamed('Save to OpenStreetMap')!.click();
  await until(() => requests.some(({ url }) => url.endsWith('/changeset/557/close')), 'the upload');
  const upload = requests.find(({ url }) => url.endsWith('/changeset/557/upload'))!;
  assert.match(upload.body, /<tag k="cuisine" v="coffee_shop;sandwich"\/>/);
  assert.match(upload.body, /<tag k="outdoor_seating" v="yes"\/>/);
  assert.match(upload.body, /<tag k="name" v="Moonbeam"\/>/);
  assert.match(upload.body, /<tag k="phone" v="\+1-855-326-1314"\/>/);
  const create = requests.find(({ url }) => url.endsWith('/changeset/create'))!;
  assert.match(create.body, /k="comment" v="Add seating, sandwiches and the phone number from the sign"/);
  localStorage.clear();
});

test('Suggest an edit offers a Menu link for places that serve food, and checks it is a full address', async () => {
  signIn();
  requests = [];
  const xml = '<osm><node id="13" visible="true" version="1" lat="51.0447" lon="-114.0719"><tag k="amenity" v="restaurant"/>'
    + '<tag k="name" v="Luca"/></node></osm>';
  routes = [
    [/^GET .*\/api\/0\.6\/node\/13$/, () => new Response(xml)],
    [/^PUT .*\/changeset\/create$/, () => new Response('558')],
    [/^POST .*\/changeset\/558\/upload$/, () => new Response('<diffResult/>')],
    [/^PUT .*\/changeset\/558\/close$/, () => new Response('')],
  ];
  const place = { id: 'osm:node/13', osm: 'node/13', name: 'Luca', point: [-114.0719, 51.0447] as [number, number], kind: 'restaurant' };
  contribute.openContribution(place, 'edit');
  await until(() => Boolean(document.querySelector('.contribute-dialog form')), 'the edit form');
  const form = document.querySelector<HTMLFormElement>('.contribute-dialog form')!;
  const menu = [...form.querySelectorAll('label')].find((label) => label.textContent?.startsWith('Menu'))?.querySelector('input');
  assert.ok(menu, 'a restaurant has a Menu field');
  const comment = [...form.querySelectorAll<HTMLInputElement>('input')].find((input) => input.required && input.placeholder.startsWith('For example'))!;
  comment.value = 'Add the menu link from the restaurant\'s own website';
  menu.value = 'example.org/menu';
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  assert.match(document.querySelector('.contribute-status')!.textContent!, /Enter the full menu address, starting with https:\/\//);
  assert.equal(buttonNamed('Save to OpenStreetMap'), undefined);
  menu.value = 'https://example.org/menu';
  form.requestSubmit();
  await until(() => Boolean(buttonNamed('Save to OpenStreetMap')), 'the review');
  assert.match(document.querySelector('.contribute-changes')!.textContent!, /MenuAdded: https:\/\/example\.org\/menu/);
  buttonNamed('Save to OpenStreetMap')!.click();
  await until(() => requests.some(({ url }) => url.endsWith('/changeset/558/close')), 'the upload');
  assert.match(requests.find(({ url }) => url.endsWith('/changeset/558/upload'))!.body, /<tag k="website:menu" v="https:\/\/example\.org\/menu"\/>/);
  localStorage.clear();
});

test('Suggest an edit has no Menu field for places that serve no food', async () => {
  signIn();
  const xml = '<osm><node id="14" visible="true" version="1" lat="51.0447" lon="-114.0719"><tag k="amenity" v="bank"/>'
    + '<tag k="name" v="Corner Bank"/></node></osm>';
  routes = [[/^GET .*\/api\/0\.6\/node\/14$/, () => new Response(xml)]];
  const place = { id: 'osm:node/14', osm: 'node/14', name: 'Corner Bank', point: [-114.0719, 51.0447] as [number, number], kind: 'bank' };
  contribute.openContribution(place, 'edit');
  await until(() => Boolean(document.querySelector('.contribute-dialog form input[type="url"]')), 'the edit form');
  const form = document.querySelector<HTMLFormElement>('.contribute-dialog form')!;
  assert.equal([...form.querySelectorAll('label')].find((label) => label.textContent?.startsWith('Menu')), undefined);
  localStorage.clear();
});

test('each type of place lists its other details apart from the questions it asks', async () => {
  const loaded = await types.loadPlaceTypes();
  const restaurant = loaded.types.find(({ id }) => id === 'amenity/restaurant')!;
  assert.ok(restaurant.more?.includes('reservation'));
  assert.ok(restaurant.more!.length <= 15);
  for (const id of restaurant.fields ?? []) assert.ok(!restaurant.more!.includes(id), `${id} is asked already`);
  for (const id of restaurant.more!) assert.ok(loaded.fields[id], `${id} has its question`);
});

test('Suggest an edit adds a detail that fits the place, and shows the ones it already has as questions', async () => {
  signIn();
  requests = [];
  const xml = '<osm><node id="15" visible="true" version="1" lat="51.0447" lon="-114.0719"><tag k="amenity" v="restaurant"/>'
    + '<tag k="name" v="Kama"/><tag k="air_conditioning" v="yes"/></node></osm>';
  routes = [
    [/^GET .*\/api\/0\.6\/node\/15$/, () => new Response(xml)],
    [/^PUT .*\/changeset\/create$/, () => new Response('559')],
    [/^POST .*\/changeset\/559\/upload$/, () => new Response('<diffResult/>')],
    [/^PUT .*\/changeset\/559\/close$/, () => new Response('')],
  ];
  const place = { id: 'osm:node/15', osm: 'node/15', name: 'Kama', point: [-114.0719, 51.0447] as [number, number], kind: 'restaurant' };
  contribute.openContribution(place, 'edit');
  await until(() => /Add a detail/.test(document.body.textContent ?? ''), 'the detail picker');
  const form = document.querySelector<HTMLFormElement>('.contribute-dialog form')!;
  const labelFor = (text: string) => [...form.querySelectorAll('label')].find((label) => label.textContent?.startsWith(text));
  // The place already has air conditioning, so that shows as a question with its answer and isn't offered again.
  assert.equal(labelFor('Air Conditioning')!.querySelector('select')!.value, 'yes');
  const picker = labelFor('Add a detail')!.querySelector('select')!;
  const offered = [...picker.options].map((option) => option.textContent);
  assert.ok(!offered.includes('Air Conditioning'));
  assert.ok(offered.includes('Reservations'));
  picker.value = 'reservation';
  picker.dispatchEvent(new Event('change'));
  const reservations = labelFor('Reservations')!.querySelector('select')!;
  assert.ok(![...picker.options].some((option) => option.value === 'reservation'), 'a detail is offered once');
  reservations.value = 'recommended';
  const comment = [...form.querySelectorAll<HTMLInputElement>('input')].find((input) => input.required && input.placeholder.startsWith('For example'))!;
  comment.value = 'Reservations recommended, from the sign at the door';
  form.requestSubmit();
  await until(() => Boolean(buttonNamed('Save to OpenStreetMap')), 'the review');
  assert.match(document.querySelector('.contribute-changes')!.textContent!, /ReservationsAdded: Recommended/);
  buttonNamed('Save to OpenStreetMap')!.click();
  await until(() => requests.some(({ url }) => url.endsWith('/changeset/559/close')), 'the upload');
  const upload = requests.find(({ url }) => url.endsWith('/changeset/559/upload'))!.body;
  assert.match(upload, /<tag k="reservation" v="recommended"\/>/);
  assert.match(upload, /<tag k="air_conditioning" v="yes"\/>/);
  localStorage.clear();
});

test('"Report a data problem" from the map menu leaves a note at that spot', async () => {
  requests = [];
  routes = [[/^POST .*\/api\/0\.6\/notes\.json$/, () => new Response(JSON.stringify({ properties: { id: 77 } }))]];
  contribute.reportProblemAt([-114.088021, 51.052824]);
  const dialog = document.querySelector<HTMLDialogElement>('.contribute-dialog')!;
  assert.equal(dialog.querySelector('h2')?.textContent, 'Report a data problem');
  const kind = dialog.querySelector<HTMLSelectElement>('select')!;
  kind.value = 'A road or path is wrong';
  dialog.querySelector<HTMLTextAreaElement>('textarea')!.value = 'This footpath is closed for good.';
  dialog.querySelector<HTMLFormElement>('form')!.requestSubmit();
  await until(() => /Thanks/.test(dialog.textContent ?? ''), 'the thank-you');
  const note = new URLSearchParams(requests.find(({ url }) => url.includes('/notes'))!.body);
  assert.equal(note.get('lat'), '51.0528240');
  assert.equal(note.get('lon'), '-114.0880210');
  assert.match(note.get('text')!, /^A road or path is wrong: This footpath is closed for good\.\n\nLocation: 51\.052824, -114\.088021 \(https:\/\/master\.apis\.dev\.openstreetmap\.org\/#map=19\/51\.052824\/-114\.088021\)/);
  dialog.close();
});
