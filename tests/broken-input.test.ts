// Broken files and pasted text, made from a seed: each reader has to answer or refuse, never fail some other way or
// take a long time. The server's side of this is tests/broken-input/server.mjs.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { damage, pick, random, seed, value, words } from './broken-input/generate.mjs';

type Loaded = typeof import('../src/address.ts') & typeof import('../src/embed-code.ts') & typeof import('../src/mangrove.ts')
  & typeof import('../src/map-links.ts') & typeof import('../src/place-hours.ts') & typeof import('../src/place-search.ts')
  & typeof import('../src/places.ts') & typeof import('../src/route-link.ts') & typeof import('../src/saved-import.ts')
  & typeof import('../src/saved-lists.ts');

let server: ViteDevServer;
let win: Window;
const app = {} as Loaded;

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  // For GPX and KML files.
  Object.assign(globalThis, { document: win.document, DOMParser: win.DOMParser });
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  const names = ['address', 'embed-code', 'mangrove', 'map-links', 'place-hours', 'place-search', 'places', 'route-link', 'saved-import', 'saved-lists'];
  for (const name of names) Object.assign(app, await server.ssrLoadModule(`/src/${name}.ts`));
});

after(async () => {
  await server.close();
  await win.happyDOM.close();
});

const geoJson = JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'Pier' }, geometry: { type: 'Point', coordinates: [1, 2] } }] });
const csv = 'name,latitude,longitude,note\nPier,2,1,"a, b"\n';
const gpx = '<?xml version="1.0"?><gpx><wpt lat="2" lon="1"><name>Pier</name></wpt></gpx>';
const links = ['#stop=1,2&stop=3,4&mode=bike', '#map=12/1.5/2.5', 'geo:1,2?q=3,4(Pier)', 'https://www.openstreetmap.org/#map=12/1.5/2.5',
  'https://www.openstreetmap.org/?mlat=1&mlon=2', '1.5, 2.5', '1°30′N 2°15′E', 'Mo-Fr 09:00-17:00; Sa 10:00-14:00; PH off'];
const key = JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'a'.repeat(43), y: 'b'.repeat(43), d: 'c'.repeat(43), metadata: 'Mangrove private key' });

const text = () => (random(3) === 0 ? words() : damage(pick([geoJson, csv, gpx, key, ...links])));

const readers: Record<string, () => unknown> = {
  readPlacesFile: () => app.readPlacesFile(random(4) ? text() : JSON.stringify({ type: 'FeatureCollection', features: value(0, ['type', 'geometry', 'coordinates', 'properties', 'name']) })),
  readSavedLists: () => app.readSavedLists(random(2) ? value(0, ['lists', 'id', 'name', 'entries', 'place', 'point', 'lat', 'lon']) : text(), value()),
  readMapLink: () => app.readMapLink(text()),
  parseRouteLink: () => app.parseRouteLink(text()),
  parseAddress: () => app.parseAddress(text()),
  parseAccountAddress: () => app.parseAccountAddress(text()),
  parseMapHash: () => app.parseMapHash(text()),
  parseCoordinates: () => app.parseCoordinates(text()),
  parseBrowseQuery: () => app.parseBrowseQuery(text()),
  parseWeeklyHours: () => app.parseWeeklyHours(text()),
  readKeyFile: () => {
    try {
      return app.readKeyFile(text());
    } catch (error) {
      // The one refusal it gives.
      assert.match((error as Error).message, /isn’t a Mangrove key file/);
    }
  },
};

for (const [name, read] of Object.entries(readers)) {
  test(`${name} takes broken input`, () => {
    for (let round = 0; round < 1500; round++) {
      const started = performance.now();
      assert.doesNotThrow(read, `seed ${seed}, round ${round}`);
      const took = performance.now() - started;
      assert.ok(took < 1000, `seed ${seed}, round ${round} took ${Math.round(took)} ms`);
    }
  });
}
