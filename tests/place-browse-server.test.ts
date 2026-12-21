import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let places: typeof import('../src/places.ts');
const asked: string[] = [];
const realFetch = globalThis.fetch;

const answer = {
  source: { id: 'maps.example.org', name: 'Example Maps', url: 'https://maps.example.org/' },
  more: false,
  attribution: [],
  places: [
    { id: 'osm:node:10', name: 'Café Estrela', kind: 'cafe', lat: 38.71, lon: -9.16, opening_hours: '24/7', cuisine: ['coffee_shop', 'portuguese'] },
    { id: 'osm:way:20', name: 'Harbour Park', kind: 'park', lat: 38.72, lon: -9.15 },
    { id: 'pois:3', name: 'Not from OpenStreetMap', kind: 'cafe', lat: 38.71, lon: -9.16 },
  ],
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
    return url.includes('/api/wayline/v1/places?') ? json(200, answer) : json(404, {});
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
