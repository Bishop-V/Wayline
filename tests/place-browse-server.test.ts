import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let places: typeof import('../src/places.ts');
const asked: string[] = [];
let more = false;
const realFetch = globalThis.fetch;

const answer = {
  source: { id: 'maps.example.org', name: 'Example Maps', url: 'https://maps.example.org/' },
  more: false,
  attribution: [],
  places: [
    { id: 'osm:node:10', name: 'Café Estrela', kind: 'cafe', lat: 38.71, lon: -9.16, opening_hours: '24/7', cuisine: ['coffee_shop', 'portuguese'] },
    { id: 'osm:way:20', name: 'Harbour Park', kind: 'park', lat: 38.72, lon: -9.152 },
    { id: 'pois:3', name: 'Not from OpenStreetMap', kind: 'cafe', lat: 38.71, lon: -9.16 },
  ],
};

// What the server's name search finds: one place to eat and one shop, both named after a cuisine.
const named = [
  { id: 'osm:node:30', type: 'place', name: 'Vegan Corner', kind: 'restaurant', lat: 38.712, lon: -9.161 },
  { id: 'osm:node:31', type: 'place', name: 'Vegan Supply', kind: 'supermarket', lat: 38.712, lon: -9.162 },
];

const details = {
  source: answer.source, id: 'osm:node:10', name: 'Café Estrela', other_names: ['Estrela'], kind: 'cafe', lat: 38.71, lon: -9.16,
  areas: [], contact: { phones: ['+351 21 000 0000'] }, cuisine: ['coffee_shop'], tags: {}, attribution: [],
};

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  globals.document = win.document;
  globals.localStorage = win.localStorage;
  // The site has no place files; its server lists the places.
  globals.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/api/wayline/v1/places?')) return json(200, { ...answer, more });
    if (url.includes('/api/wayline/v1/search?')) return json(200, { source: answer.source, results: named });
    if (url.includes('/api/wayline/v1/places/osm%3Anode%3A10') || url.includes('/api/wayline/v1/places/osm:node:10')) return json(200, details);
    return json(404, {});
  };
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  places = await server.ssrLoadModule('/src/places.ts');
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
  await win.happyDOM.close();
});

test('reads a place from the server\'s list as the app keeps places', () => {
  assert.deepEqual(places.summaryPlace(answer.places[0]), {
    id: 'osm:node/10', name: 'Café Estrela', kind: 'cafe', point: [-9.16, 38.71], osm: 'node/10',
    openingHours: '24/7', cuisine: 'coffee_shop;portuguese',
  });
  assert.equal(places.summaryPlace(answer.places[2]), undefined);
});

test('browses the server\'s places when the site has no place list', async () => {
  const found = await places.browseCandidates({ category: 'coffee' }, [-9.16, 38.71]);
  assert.deepEqual(found.map((place) => place.name), ['Café Estrela']);
  const request = new URL(asked.find((url) => url.includes('/api/wayline/v1/places?'))!);
  const [west, south, east, north] = request.searchParams.get('bbox')!.split(',').map(Number);
  assert.ok(west < -9.16 && east > -9.16 && south < 38.71 && north > 38.71, request.href);
  assert.ok(east - west <= 2 && north - south <= 2, request.href);
  assert.match(request.searchParams.get('kind')!, /\bcafe\b/);
});

test('opens a shared place from the server when the site has no place list', async () => {
  const place = await places.findPlaceByReference('node/10');
  assert.equal(place?.name, 'Café Estrela');
  assert.deepEqual(place?.point, [-9.16, 38.71]);
  assert.equal(place?.phone, '+351 21 000 0000');
  assert.equal(await places.findPlaceByReference('node/99'), undefined);
});

test('the map\'s pins come from the server a grid cell at a time', async () => {
  const index = await places.poiPlaceIndex();
  assert.equal(index.hasPlaces, false);
  const arrived = new Promise<void>((resolve) => index.subscribe?.(resolve));
  index.want?.([[-9.19, 38.705], [-9.155, 38.745]], 16);
  assert.deepEqual(index.cell('-184:774'), []);
  await arrived;
  assert.equal(index.hasPlaces, true);
  assert.deepEqual(index.cell('-184:774').map(({ place }) => place.name), ['Café Estrela', 'Harbour Park']);
  assert.ok(asked.some((url) => url.includes('bbox=-9.2000000%2C38.7000000%2C-9.1500000%2C38.7500000') || url.includes('bbox=-9.2000000,38.7000000,-9.1500000,38.7500000')), asked.join('\n'));
});

test('says which lists left places out for unknown hours, or did not reach the whole area', async () => {
  const around = { bounds: [[-9.3, 38.6], [-9, 38.8]] as [[number, number], [number, number]] };
  const listed = [...answer.places];
  try {
    const known = await places.browseCandidates({ category: 'coffee', openNow: true }, [-9.16, 38.71], around);
    assert.equal(places.unknownHoursBrowse.has(known), false);
    assert.equal(places.partialBrowse.has(known), false);

    answer.places.push({ id: 'osm:node:30', name: 'Map Café', kind: 'cafe', lat: 38.711, lon: -9.161 } as typeof listed[number]);
    Object.assign(answer, { partial: true });
    const open = await places.browseCandidates({ category: 'coffee', openNow: true }, [-9.16, 38.71], around);
    assert.deepEqual(open.map((place) => place.name), ['Café Estrela']);
    assert.equal(places.unknownHoursBrowse.has(open), true);
    assert.equal(places.partialBrowse.has(open), true);

    answer.places.push({ id: 'osm:node:31', name: 'Night Café', kind: 'cafe', lat: 38.711, lon: -9.162, opening_hours: '24/7' } as typeof listed[number]);
    const allDay = await places.browseCandidates({ category: 'coffee', allDay: true }, [-9.16, 38.71], around);
    assert.deepEqual(allDay.map((place) => place.name).sort(), ['Café Estrela', 'Night Café']);
    assert.equal(places.unknownHoursBrowse.has(allDay), true);
    assert.equal(places.noHoursBrowse.has(allDay), false);
  } finally {
    answer.places.splice(0, answer.places.length, ...listed);
    delete (answer as { partial?: boolean }).partial;
  }
});

test('a shared link to a stop the server has no data for opens as the stop', async () => {
  (globalThis as Record<string, unknown>).DOMParser = win.DOMParser;
  const before = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/0.6/node/77')) {
      return new Response('<osm><node id="77" lat="49.2259" lon="-123.0038" timestamp="2026-05-01T10:00:00Z">'
        + '<tag k="highway" v="bus_stop"/><tag k="name" v="Station Loop"/></node></osm>', { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  try {
    const place = await places.sharedPlaceByReference('node/77', [-123, 49.22]);
    assert.deepEqual([place?.name, place?.kind, place?.id, place?.point], ['Station Loop', 'bus_stop', 'osm:node/77', [-123.0038, 49.2259]]);
    assert.equal(await places.sharedPlaceByReference('node/78', [-123, 49.22]), undefined);
  } finally {
    globalThis.fetch = before;
  }
});

test('a shared link to a boundary with no place tag opens as an area, without the mapper’s note', async () => {
  (globalThis as Record<string, unknown>).DOMParser = win.DOMParser;
  const before = globalThis.fetch;
  const boundary = (id: number, level: number) => new Response(
    `<osm><relation id="${id}" timestamp="2026-05-01T10:00:00Z"><tag k="boundary" v="administrative"/>`
    + `<tag k="admin_level" v="${level}"/><tag k="name" v="Northland"/><tag k="description" v="Code is XX-1, see the wiki"/>`
    + '</relation></osm>', { status: 200 });
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/0.6/relation/88')) return boundary(88, 3);
    if (url.includes('/api/0.6/relation/89')) return boundary(89, 2);
    return new Response('{}', { status: 404 });
  };
  try {
    const place = await places.sharedPlaceByReference('relation/88', [25, 60]);
    assert.equal(place?.kind, 'administrative');
    const { ownDescription } = await server.ssrLoadModule('/src/place-description.ts');
    assert.equal(ownDescription(place!), undefined);
    const { boundaryLookup } = await server.ssrLoadModule('/src/admin-areas.ts');
    assert.match(boundaryLookup(place!)!.url.href, /lookup\?.*osm_ids=R88/);
    const country = await places.sharedPlaceByReference('relation/89', [25, 60]);
    assert.equal(country?.kind, 'country');
    assert.equal(ownDescription(country!), undefined);
  } finally {
    globalThis.fetch = before;
  }
});

test('a kind of food is a search where the server lists places, among the places that serve food', async () => {
  const { parseBrowseQuery, loadBrowseTerms } = await server.ssrLoadModule('/src/place-search.ts') as typeof import('../src/place-search.ts');
  const terms = await loadBrowseTerms();
  for (const words of ['portuguese food', 'Portuguese restaurants', 'portuguese']) {
    assert.equal(parseBrowseQuery(words, terms)?.cuisine, 'portuguese', words);
  }
  assert.equal(parseBrowseQuery('vegan food near me', terms)?.cuisine, 'vegan');
  // A word a letter away from a kind of food is still a name.
  assert.equal(parseBrowseQuery('vegas', terms), undefined);
  // So is a town that is also something to eat.
  assert.equal(parseBrowseQuery('sandwich', terms), undefined);
  assert.equal(parseBrowseQuery('burgers', terms)?.cuisine, 'burger');
  asked.length = 0;
  const found = await places.browseCandidates({ cuisine: 'portuguese' }, [-9.16, 38.71]);
  assert.deepEqual(found.map((place) => place.name), ['Café Estrela']);
  const request = new URL(asked.find((url) => url.includes('/api/wayline/v1/places?'))!);
  assert.match(request.searchParams.get('kind')!, /\brestaurant\b/);
});

test('a place named after the cuisine is found, though the server\'s list says nothing of what it cooks', async () => {
  const found = await places.browseCandidates({ cuisine: 'vegan' }, [-9.16, 38.71]);
  assert.deepEqual(found.map((place) => place.name), ['Vegan Corner']);
  const request = new URL(asked.find((url) => url.includes('/api/wayline/v1/search?'))!);
  // The most the server takes.
  assert.ok(Number(request.searchParams.get('limit')) <= 20, request.href);
});

test('a name may say the cuisine in the plural', () => {
  assert.ok(places.namedAfter({ name: 'Golden Noodles', kind: 'restaurant' }, 'noodle'));
  assert.ok(!places.namedAfter({ name: 'Golden Noodles', kind: 'supermarket' }, 'noodle'));
  assert.ok(!places.namedAfter({ name: 'Noodlehaus', kind: 'restaurant' }, 'noodle'));
});

test('a full list from the server is not taken to hold every place of a cuisine', async () => {
  more = true;
  try {
    assert.ok(places.partialBrowse.has(await places.browseCandidates({ cuisine: 'thai' }, [-9.16, 38.71])));
    assert.ok(!places.partialBrowse.has(await places.browseCandidates({ category: 'coffee' }, [-9.16, 38.71])));
  } finally {
    more = false;
  }
});
