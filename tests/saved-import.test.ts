import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// Places read from files saved elsewhere.
let server: ViteDevServer;
let win: Window;
let files: typeof import('../src/saved-import.ts');
let lists: typeof import('../src/saved-lists.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'DOMParser']) {
    Object.defineProperty(globals, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  files = await server.ssrLoadModule('/src/saved-import.ts') as typeof files;
  lists = await server.ssrLoadModule('/src/saved-lists.ts') as typeof lists;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

function read(text: string) {
  const result = files.readPlacesFile(text, 1000);
  if ('error' in result) assert.fail(result.error);
  return result;
}
const spots = (text: string) => read(text).entries.map(({ place }) => [place.name, ...place.point]);

test('a list exported from Wayline comes back with its names, notes, map features and dates', () => {
  const list = {
    id: 'x', name: 'Walks', description: '', icon: 'star', color: '#000000', shown: true,
    entries: [{ place: { id: 'osm:node/7', name: 'Miradouro', kind: 'viewpoint', point: [-9.13, 38.72] as [number, number], address: 'Largo 1' }, savedAt: 86_400_000, note: 'Sunset' }],
  };
  const found = read(JSON.stringify(lists.listGeoJSON(list)));
  assert.equal(found.name, 'Walks');
  assert.deepEqual(found.entries, [{ place: { id: 'osm:node/7', name: 'Miradouro', point: [-9.13, 38.72], kind: 'viewpoint', osm: 'node/7', address: 'Largo 1' }, savedAt: 86_400_000, note: 'Sunset' }]);
});

test("Google Takeout's saved places are read, and those with no position are counted", () => {
  const takeout = { type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [139.7454, 35.6586] }, properties: { date: '2024-05-01T10:00:00Z', location: { name: 'Tower', address: '4-2-8' } } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: { google_maps_url: 'http://maps.google.com/?q=-33.8568,151.2153', Title: 'Opera' } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: { google_maps_url: 'http://maps.google.com/?cid=123' } },
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [[1, 2], [3, 4]] }, properties: {} },
  ] };
  assert.deepEqual(spots(JSON.stringify(takeout)), [['Tower', 139.7454, 35.6586], ['Opera', 151.2153, -33.8568]]);
  assert.equal(read(JSON.stringify(takeout)).unplaced, 2);
});

test('a Takeout CSV list keeps names and notes and skips rows that only link somewhere', () => {
  const csv = '\uFEFFTitle,Note,URL,Comment\r\n,,,\r\n"Café, the old one","Says ""cash only""","https://www.google.com/maps/search/48.8584,+2.2945",\r\nMuseum,,https://www.google.com/maps/place/Museum/data=!4m2!3m1!1s0x0,\r\n';
  const found = read(csv);
  assert.deepEqual(found.entries.map(({ place, note }) => [place.name, note, ...place.point]), [['Café, the old one', 'Says "cash only"', 2.2945, 48.8584]]);
  assert.equal(found.unplaced, 1);
});

test('GPX waypoints and KML placemarks are read as text', () => {
  const gpx = '<?xml version="1.0"?><gpx version="1.1"><metadata><name>Trip</name></metadata><wpt lat="-22.95" lon="-43.21"><name>Summit</name><desc>Go early</desc></wpt></gpx>';
  assert.equal(read(gpx).name, 'Trip');
  assert.deepEqual(spots(gpx), [['Summit', -43.21, -22.95]]);
  const kml = '<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Picks</name><Placemark><name>Market</name>'
    // The test's DOM can't read CDATA, so the web page in the description is escaped here.
    + '<description>&lt;img src=x onerror=alert(1)&gt;Fish &lt;b&gt;stalls&lt;/b&gt;</description><Point><coordinates>31.2357,30.0444,0</coordinates></Point></Placemark>'
    + '<Placemark><name>A walk</name></Placemark></Document></kml>';
  const found = read(kml);
  assert.equal(found.name, 'Picks');
  assert.equal(found.unplaced, 1);
  assert.deepEqual(found.entries.map(({ place, note }) => [place.name, note]), [['Market', 'Fish stalls']]);
});

test('repeats are saved once, and a very long file is cut off', () => {
  const rows = Array.from({ length: 2003 }, (_, index) => `Spot ${index},${(index / 1000).toFixed(3)},10`);
  const found = read('name,latitude,longitude\n' + rows.join('\n') + '\nSpot 1,0.001,10');
  assert.equal(found.entries.length, files.maxImportPlaces);
  assert.equal(found.dropped, 3);
  assert.equal(found.repeats, 1);
});

test('a file that is broken or of another kind says so', () => {
  const error = (text: string) => (files.readPlacesFile(text) as { error: string }).error;
  assert.equal(error('{"type":"FeatureCollection","features":['), files.fileErrors.broken);
  assert.equal(error('name,lat,lon\n"unclosed,1,2'), files.fileErrors.broken);
  assert.equal(error('<!DOCTYPE kml [<!ENTITY a "aaaa">]><kml/>'), files.fileErrors.broken);
  assert.equal(error('<?xml version="1.0"?>\n<!-- note --> <!doctype kml><kml/>'), files.fileErrors.broken);
  const started = Date.now();
  files.readPlacesFile('<!--' + '--><!--'.repeat(5000) + '<?' + '?><?'.repeat(5000));
  assert.ok(Date.now() - started < 3000);
  assert.equal(error('<html><body>Hello</body></html>'), files.fileErrors.kind);
  assert.equal(error('PK\u0003\u0004rest'), files.fileErrors.kind);
  assert.equal(error(''), files.fileErrors.empty);
  assert.equal(error('{"a":1}'), files.fileErrors.empty);
  assert.equal(error('just some words'), files.fileErrors.empty);
});

test('importing makes a new list and leaves the others as they are', () => {
  const state = lists.readSavedLists(null, []);
  const before = JSON.stringify(state.lists);
  const made = lists.importList(state, 'From a file', read('name,lat,lon\nPier,51.5,-0.1').entries);
  assert.equal(made.list?.entries.length, 1);
  assert.equal(JSON.stringify(made.state.lists.slice(0, state.lists.length)), before);
});

test('translated CSV columns, placeholder comments, a wide header and a web page in a description are read', () => {
  const german = read('Titel,Notiz,URL,Tags\nSchönes Café,lecker,"https://www.google.com/maps/search/48.10000,11.50000",\n');
  assert.deepEqual(german.entries.map(({ place, note }) => [place.name, note]), [['Schönes Café', 'lecker']]);
  const takeout = { features: [{ geometry: { type: 'Point', coordinates: [0, 0] }, properties: {
    google_maps_url: 'http://maps.google.com/?q=48.1,11.5', Title: 'My spot', Location: { 'Business Name': '' },
    Comment: 'No location information is available for this saved place',
  } }] };
  assert.deepEqual(read(JSON.stringify(takeout)).entries.map(({ place, note }) => [place.name, note]), [['My spot', undefined]]);
  const wide = 'url' + ','.repeat(40_000) + '\n' + 'a\n'.repeat(40_000);
  const started = Date.now();
  files.readPlacesFile(wide);
  assert.ok(Date.now() - started < 3000);
  const kml = '<?xml version="1.0"?><kml><Document><Placemark><name>A</name><description>&lt;!DOCTYPE html&gt;x</description>'
    + '<Point><coordinates>1,2</coordinates></Point></Placemark></Document></kml>';
  assert.equal(read(kml).entries.length, 1);
});

test('an import stops short of what synced lists can hold', () => {
  const state = lists.readSavedLists(null, []);
  const many = Array.from({ length: lists.maxSavedPlaces + 1 }, (_, index) => ({
    place: { id: 'p' + index, name: 'p', kind: 'place', point: [1, 2] as [number, number] }, savedAt: 1,
  }));
  assert.equal(lists.importList(state, 'Too many', many).list, undefined);
  assert.equal(lists.allSavedPlaces(lists.importList(state, 'Fits', many.slice(1)).state).length, lists.maxSavedPlaces);
});
