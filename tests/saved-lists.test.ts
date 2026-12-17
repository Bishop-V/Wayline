import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Place } from '../src/places.ts';

// Saved lists: several named lists kept in this browser, with the places saved before lists existed kept safe.
let server: ViteDevServer;
let lists: typeof import('../src/saved-lists.ts');

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  lists = await server.ssrLoadModule('/src/saved-lists.ts') as typeof lists;
});
after(() => server?.close());

const place = (id: string, name: string, point: [number, number], extra: Partial<Place> = {}): Place =>
  ({ id, name, kind: 'cafe', point, ...extra });
const lisbon = place('node/1', 'Café A Brasileira', [-9.1424, 38.7107], { osm: 'node/1', address: 'Rua Garrett 120' });
const tokyo = place('node/2', 'Shibuya Station', [139.7016, 35.658], { kind: 'station' });
const nairobi = place('pin:-1.28,36.82', 'Dropped pin', [36.82, -1.28], { kind: 'Coordinates' });

test('a first visit starts the starter lists and moves earlier saved places into Saved places', () => {
  const state = lists.readSavedLists(null, [lisbon, tokyo, lisbon, { bad: true }], 1000);
  assert.deepEqual(state.lists.map((list) => list.name), ['Favourites', 'Want to go', 'Trips', 'Saved places']);
  const saved = state.lists.find((list) => list.starter === 'saved')!;
  assert.deepEqual(saved.entries.map((entry) => entry.place.name), ['Café A Brasileira', 'Shibuya Station']);
  assert.ok(state.lists.every((list) => list.shown));
});

test('kept lists are read back, and a starter list that went missing comes back', () => {
  const kept = {
    version: 1,
    lists: [
      { id: 'saved', starter: 'saved', name: 'My spots', description: ' near home ', icon: '🌮', color: '#123456', shown: false, entries: [{ place: tokyo, savedAt: 5 }] },
      { id: 'list-x', name: '  Coffee  ', icon: 'not-an-icon', color: 'red', entries: [lisbon, lisbon] },
      { id: 'list-y', name: '', entries: [] },
    ],
  };
  // Places from before lists are ignored once lists are kept, so a removed place doesn't come back.
  const state = lists.readSavedLists(kept, [nairobi]);
  assert.deepEqual(state.lists.map((list) => list.name), ['Favourites', 'Want to go', 'Trips', 'My spots', 'Coffee']);
  const mine = lists.listById(state, 'saved')!;
  assert.equal(mine.icon, '🌮');
  assert.equal(mine.description, 'near home');
  assert.equal(mine.shown, false);
  const coffee = lists.listById(state, 'list-x')!;
  assert.equal(coffee.icon, 'bookmark');
  assert.match(coffee.color, /^#[0-9a-f]{6}$/);
  assert.equal(coffee.entries.length, 1);
});

test('a place can be on several lists, and saving again takes it off', () => {
  let state = lists.readSavedLists(null, []);
  state = lists.togglePlace(state, 'favourites', lisbon, 1);
  state = lists.togglePlace(state, 'want-to-go', lisbon, 2);
  state = lists.togglePlace(state, 'want-to-go', tokyo, 3);
  assert.deepEqual(lists.listsWith(state, lisbon).map((list) => list.id), ['favourites', 'want-to-go']);
  // Newest first.
  assert.deepEqual(lists.listById(state, 'want-to-go')!.entries.map((entry) => entry.place.name), ['Shibuya Station', 'Café A Brasileira']);
  // The same OpenStreetMap feature under another id is the same place.
  state = lists.togglePlace(state, 'favourites', { ...lisbon, id: 'pois:123' });
  assert.deepEqual(lists.listsWith(state, lisbon).map((list) => list.id), ['want-to-go']);
  assert.deepEqual(lists.allSavedPlaces(state).map((item) => item.name), ['Shibuya Station', 'Café A Brasileira']);
});

test('places can be reordered and removed', () => {
  let state = lists.readSavedLists(null, [lisbon, tokyo, nairobi]);
  state = lists.movePlace(state, 'saved', nairobi, -1);
  assert.deepEqual(lists.listById(state, 'saved')!.entries.map((entry) => entry.place.id), ['node/1', 'pin:-1.28,36.82', 'node/2']);
  const unchanged = lists.movePlace(state, 'saved', lisbon, -1);
  assert.deepEqual(unchanged, state);
  state = lists.removePlace(state, 'saved', lisbon);
  assert.deepEqual(lists.listById(state, 'saved')!.entries.map((entry) => entry.place.id), ['pin:-1.28,36.82', 'node/2']);
});

test('people make, edit and delete their own lists; starter lists can be renamed but stay', () => {
  let state = lists.readSavedLists(null, []);
  assert.equal(lists.createList(state, '   ').list, undefined);
  const made = lists.createList(state, 'Ramen in town', '🍜');
  assert.ok(made.list);
  state = made.state;
  const id = made.list.id;
  state = lists.editList(state, id, { name: 'Ramen', description: 'Late night', icon: 'utensils', shown: false });
  assert.deepEqual(
    (({ name, description, icon, shown }) => ({ name, description, icon, shown }))(lists.listById(state, id)!),
    { name: 'Ramen', description: 'Late night', icon: 'utensils', shown: false },
  );
  // A blank name or an unknown icon leaves the old one.
  state = lists.editList(state, id, { name: ' ', icon: 'nope' });
  assert.equal(lists.listById(state, id)!.name, 'Ramen');
  assert.equal(lists.listById(state, id)!.icon, 'utensils');
  state = lists.editList(state, 'favourites', { name: 'Loved' });
  assert.equal(lists.listById(state, 'favourites')!.name, 'Loved');
  state = lists.deleteList(lists.deleteList(state, id), 'favourites');
  assert.equal(lists.listById(state, id), undefined);
  assert.ok(lists.listById(state, 'favourites'));
});

test('an icon is one of the drawn icons or a single emoji', () => {
  assert.equal(lists.emojiIcon('🍜'), '🍜');
  assert.equal(lists.emojiIcon(' 🇯🇵 '), '🇯🇵');
  assert.equal(lists.emojiIcon('👩🏽‍💻'), '👩🏽‍💻');
  assert.equal(lists.emojiIcon('🍜🍣'), undefined);
  assert.equal(lists.emojiIcon('A'), undefined);
  assert.ok(lists.validIcon('heart'));
  assert.ok(!lists.validIcon('<svg>'));
});

test('places on shown lists get the first shown list\'s icon, once each', () => {
  let state = lists.readSavedLists(null, [tokyo]);
  state = lists.togglePlace(state, 'favourites', tokyo);
  state = lists.togglePlace(state, 'trips', lisbon);
  state = lists.editList(state, 'trips', { shown: false });
  const shown = lists.shownSavedPlaces(state);
  assert.deepEqual(shown.map(({ place, mark }) => [place.name, mark.list]), [['Shibuya Station', 'Favourites']]);
  assert.ok('icon' in shown[0].mark.glyph);
  state = lists.editList(state, 'favourites', { icon: '⭐' });
  assert.deepEqual(lists.shownSavedPlaces(state)[0].mark.glyph, { character: '⭐' });
});

test('a list exports as GeoJSON with names, OpenStreetMap links and when each was saved', () => {
  let state = lists.readSavedLists(null, []);
  state = lists.togglePlace(state, 'want-to-go', lisbon, Date.UTC(2026, 11, 17));
  state = lists.editList(state, 'want-to-go', { description: 'Next trip' });
  const list = lists.listById(state, 'want-to-go')!;
  const geojson = lists.listGeoJSON(list);
  assert.equal(geojson.name, 'Want to go');
  assert.equal(geojson.description, 'Next trip');
  assert.deepEqual(geojson.features[0].geometry.coordinates, [-9.1424, 38.7107]);
  assert.deepEqual(geojson.features[0].properties, {
    name: 'Café A Brasileira', kind: 'cafe', address: 'Rua Garrett 120', osm: 'https://www.openstreetmap.org/node/1', saved: '2026-12-17T00:00:00.000Z',
  });
  assert.equal(lists.listFileName(list), 'want-to-go.geojson');
  assert.equal(lists.listFileName({ ...list, name: 'Cafés à Lisboa!' }), 'cafes-a-lisboa.geojson');
});
