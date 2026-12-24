import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { placeRecord } from '../scripts/prepare-places.mjs';

let server: ViteDevServer;
let win: Window;
let routes: [RegExp, () => Response][] = [];
let places: typeof import('../src/places.ts');
let osmDetails: typeof import('../src/osm-details.ts');
let presentation: typeof import('../src/place-presentation.ts');

const tileNode = (id: number) => 2 ** 44 + id;
const tokyo: [number, number] = [139.7016, 35.658];

const osmNode = (id: number, tags: Record<string, string>) => new Response(
  `<osm><node id="${id}" version="2" visible="true" timestamp="2026-12-01T10:00:00Z" lat="35.658" lon="139.7016">`
  + Object.entries(tags).map(([k, v]) => `<tag k="${k}" v="${v}"/>`).join('') + '</node></osm>',
  { headers: { 'Content-Type': 'application/xml' } },
);

let originalFetch: typeof globalThis.fetch;

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage', 'sessionStorage', 'DOMParser', 'XMLSerializer',
    'HTMLElement', 'Element', 'Node', 'Event']) {
    if ((win as unknown as Record<string, unknown>)[key] !== undefined) {
      Object.defineProperty(globals, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
    }
  }
  originalFetch = globalThis.fetch;
  globals.fetch = async (input: string | URL, init: RequestInit = {}) => {
    const requestUrl = String(input);
    const method = init.method ?? 'GET';
    const route = routes.find(([pattern]) => pattern.test(`${method} ${requestUrl}`));
    return route ? route[1]() : new Response('not found', { status: 404 });
  };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  places = await server.ssrLoadModule('/src/places.ts') as typeof places;
  osmDetails = await server.ssrLoadModule('/src/osm-details.ts') as typeof osmDetails;
  presentation = await server.ssrLoadModule('/src/place-presentation.ts') as typeof presentation;
});

after(async () => {
  globalThis.fetch = originalFetch;
  await server?.close();
  await win?.happyDOM.close();
});

beforeEach(() => {
  routes = [];
  win.document.body.replaceChildren();
});

test('live OSM details and catalog records extract matching practicalDetails in any city', async () => {
  const tags = {
    amenity: 'cafe',
    name: 'Kissa',
    outdoor_seating: 'yes',
    internet_access: 'wlan',
    reservation: 'no',
  };
  const catalogPlace = placeRecord({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: tokyo },
    properties: { '@type': 'node', '@id': 501, ...tags },
  });
  const liveFields = osmDetails.placeFieldsFromTags(tags);
  assert.deepEqual(catalogPlace?.practicalDetails, liveFields.practicalDetails);

  routes.push([/GET .*\/api\/0\.6\/node\/501$/, () => osmNode(501, tags)]);
  const loaded = await places.placeDetails({
    id: 'pois:' + tileNode(501),
    name: 'Kissa',
    point: tokyo,
    kind: 'cafe',
    source: 'map',
  });
  assert.deepEqual(loaded.practicalDetails, liveFields.practicalDetails);
});

test('renderGoodToKnow shows the section for >= 2 facts and omits it for 1 fact', () => {
  const fullPanel = document.createElement('div');
  presentation.renderGoodToKnow(fullPanel, {
    id: 'osm:node/501',
    name: 'Kissa',
    point: tokyo,
    kind: 'cafe',
    practicalDetails: {
      outdoorSeating: 'yes',
      wifi: 'wlan',
      reservation: 'no',
    },
  }, 'good-to-know-test');

  const section = fullPanel.querySelector('section.detail-good-to-know');
  assert.ok(section);
  const heading = section.querySelector('h3');
  assert.equal(heading?.textContent, 'Good to know');
  assert.ok(!/know before you go/i.test(section.textContent ?? ''));
  const rows = [...section.querySelectorAll('.detail-info-row')];
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.ok(row.querySelector('svg.lucide'));
  }
  assert.deepEqual(
    rows.map((row) => row.textContent),
    ['Reservations not accepted', 'Outdoor seating', 'Wi-Fi available'],
  );

  const singleFactPanel = document.createElement('div');
  presentation.renderGoodToKnow(singleFactPanel, {
    id: 'osm:node/502',
    name: 'Solo Fact Cafe',
    point: tokyo,
    kind: 'cafe',
    practicalDetails: { outdoorSeating: 'yes' },
  }, 'good-to-know-single');
  assert.equal(singleFactPanel.querySelector('.detail-good-to-know'), null);
});

test('result rows put a separator only between parts that are shown', () => {
  const line = document.createElement('span');
  presentation.setMetadataParts(line, ['Café', '', undefined, presentation.wheelchairBadge('no'), '12 Main Street']);
  assert.equal(line.textContent, 'Café · 12 Main Street');
  presentation.setMetadataParts(line, ['', false, 'Fourth Avenue']);
  assert.equal(line.textContent, 'Fourth Avenue');
  presentation.setMetadataParts(line, ['Café', presentation.wheelchairBadge('yes')]);
  assert.equal(line.childNodes.length, 3);
  assert.equal(line.textContent, 'Café · ');
  assert.ok(line.querySelector('.place-accessibility-badge'));
});

test('a wider search area grows around its middle and stops at the edges of the world', () => {
  const view: [[number, number], [number, number]] = [[10, 20], [12, 22]];
  assert.deepEqual(places.widenBounds(view, 1), view);
  assert.deepEqual(places.widenBounds(view, 4), [[7, 17], [15, 25]]);
  const world = places.widenBounds(view, 4 ** 10);
  assert.deepEqual(world, [[-180, -85], [180, 85]]);
  assert.ok(places.coversWorld(world));
  assert.ok(!places.coversWorld(view));
});

test('an empty view lists the nearest matches beyond it, nearest first, and gives up at the edges of the world', async () => {
  const view: [[number, number], [number, number]] = [[10, 20], [10.01, 20.01]];
  const make = (id: string, point: [number, number]) => ({ id, name: id, kind: 'laundry', point });
  // One match just past the first wider area, one in the corner of the next, and one a little closer than that corner.
  const all = [make('far', [10.5, 20.5]), make('corner', [10.07, 20.07]), make('edge', [10.005, 20.09])];
  const searched: number[] = [];
  const find = async ([[west, south], [east, north]]: [[number, number], [number, number]]) => {
    searched.push(east - west);
    return all.filter(({ point: [lon, lat] }) => lon >= west && lon <= east && lat >= south && lat <= north);
  };
  const nearest = await places.nearestBeyond(view, find, 2);
  assert.deepEqual(nearest.map(({ id }) => id), ['edge', 'corner']);
  // It stops one step after the first match instead of searching the world.
  assert.equal(searched.length, 3);

  let steps = 0;
  assert.deepEqual(await places.nearestBeyond(view, async () => { steps++; return []; }), []);
  assert.ok(steps > 3 && steps < 20);
});

test('the nearest matches beyond an empty view stay within the reach given', async () => {
  const view: [[number, number], [number, number]] = [[-123, 49], [-122.9, 49.1]];
  // About 600 km east of the view.
  const far = { id: 'far', name: 'far', kind: 'restaurant', point: [-114.07, 51.05] as [number, number] };
  const find = async ([[west, south], [east, north]]: [[number, number], [number, number]]) =>
    [far].filter(({ point: [lon, lat] }) => lon >= west && lon <= east && lat >= south && lat <= north);
  assert.deepEqual(await places.nearestBeyond(view, find, 12, 50_000), []);
  assert.deepEqual((await places.nearestBeyond(view, find)).map(({ id }) => id), ['far']);
});

test('matches beyond the view can be listed nearest first from where the person is', () => {
  const make = (id: string, point: [number, number]) => ({ id, name: id, kind: 'laundry', point });
  const listed = [make('west', [151.1, -33.9]), make('east', [151.3, -33.9])];
  assert.deepEqual(places.nearestFirst(listed, [151.4, -33.9]).map(({ id }) => id), ['east', 'west']);
  assert.deepEqual(listed.map(({ id }) => id), ['west', 'east']);
});
