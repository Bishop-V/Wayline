import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import type { components } from '../clients/typescript/schema';
import { answer, words } from '../src/offline-answers.ts';
import type { Question, SavedArea } from '../src/offline-answers.ts';
import { openDatabase } from '../src/offline-db.ts';

// Search and place pages from two saved areas in different countries, as the data build writes them: the fixtures come
// from server/crates/wayline-build/tests/packs.rs.
type Schemas = components['schemas'];
const bounds = { nairobi: [36.72, -1.39, 36.92, -1.19], bern: [7.34, 46.85, 7.54, 47.05] };
let areas: SavedArea[];
let bytesRead = 0;

before(async () => {
  const sqlite3 = await sqlite3InitModule();
  areas = Object.entries(bounds).map(([id, edges]) => {
    const file = new Uint8Array(gunzipSync(readFileSync(new URL(`./fixtures/${id}.sqlite.gz`, import.meta.url))));
    const { rows } = openDatabase(sqlite3, id, file.length, (offset, length) => {
      bytesRead += length;
      return file.slice(offset, offset + length);
    });
    return { bounds: edges, rows };
  });
});

const ask = <T>(path: string, rest: Omit<Question, 'path'> = {}, from = areas) => answer(from, { path: '/api/wayline/v1/' + path, ...rest }) as T;
const search = (q: string, query = {}, path = 'search') => ask<Schemas['SearchResults']>(path, { query: { q, ...query } }).results;
const names = (results: { name: string }[]) => results.map(({ name }) => name);

test('each area is searched with the words the server would match', () => {
  assert.deepEqual(names(search('java')), ['Java Corner']);
  assert.deepEqual(names(search('barengraben')), ['Café Bärengraben'], 'without accents');
  assert.deepEqual(names(search('CAFÉ', { lat: '46.9', lon: '7.4' })), ['Café Bärengraben', 'Java Corner'], 'by what it is, the near one first');
  assert.deepEqual(names(search('cafe', { lat: '-1.3', lon: '36.8' })), ['Java Corner', 'Café Bärengraben']);
  assert.deepEqual(names(search('7 muller street bern')), ['7 Müller Street']);
  assert.deepEqual(search('jav'), [], 'a whole word when searching');
  assert.deepEqual(names(search('jav', {}, 'search/suggest')), ['Java Corner'], 'the start of one while typing');
  assert.deepEqual(names(search('ber', {}, 'search/suggest'))[0], 'Bern');
  for (const odd of ['', '  ', '"', 'java" OR "bern', '*', 'NEAR(', "'; drop"]) assert.ok(Array.isArray(search(odd)), odd);
  assert.equal(search('main', { limit: '1' }).length, 1);
});

test('a result says what it is and where, as the server does', () => {
  const [java] = search('java corner');
  assert.deepEqual(java, {
    id: 'osm:node:1', type: 'place', name: 'Java Corner', kind: 'cafe', lat: -1.29, lon: 36.83, areas: ['Nairobi', 'Kenya'], found_in: 'index',
  });
  const [bern] = search('bern');
  assert.deepEqual([bern.type, bern.id, bern.areas], ['area', 'osm:way:2001', ['Switzerland']]);
});

test('a place page has its details, and a place in no saved area is not made up', () => {
  const place = ask<Schemas['PlaceDetails']>('places/{id}', { params: { id: 'osm:node:2' } });
  assert.equal(place.name, 'Café Bärengraben');
  assert.equal(place.opening_hours, 'Mo-Fr 08:00-18:00');
  assert.equal(place.time_zone, 'Europe/Zurich');
  assert.deepEqual(place.areas.map(({ name, level }) => [name, level]), [['Bern', 8], ['Switzerland', 2]]);
  assert.equal(place.tags.amenity, 'cafe');
  assert.ok(!('wheelchair' in place), 'nothing is said about what isn’t known');
  assert.equal(ask('places/{id}', { params: { id: 'osm:node:999' } }), undefined);
});

test('the places in a view come from the areas it touches', () => {
  const inside = (bbox: string, rest = {}) => ask<Schemas['PlacesInArea'] | undefined>('places', { query: { bbox, ...rest } });
  assert.deepEqual(names(inside('7.40,46.90,7.50,47.00')!.places).sort(), ['Bern', 'Café Bärengraben']);
  assert.deepEqual(names(inside('7.40,46.90,7.50,47.00', { kind: 'cafe,bar' })!.places), ['Café Bärengraben']);
  const one = inside('7.40,46.90,7.50,47.00', { limit: '1' })!;
  assert.deepEqual([one.places.length, one.more], [1, true]);
  assert.equal(inside('0,0,1,1'), undefined, 'an area that isn’t saved is unknown, not empty');
});

test('an area has its outline only when all of it is saved', () => {
  const bern = ask<Schemas['AreaDetails']>('areas/{id}', { params: { id: 'osm:way:2001' } });
  assert.deepEqual([bern.name, bern.level, bern.outline?.coordinates[0][0].length], ['Bern', 8, 5]);
  assert.equal(ask<Schemas['AreaDetails']>('areas/{id}', { params: { id: 'osm:way:2001' }, query: { outline: 'false' } }).outline, undefined);
  const country = ask<Schemas['AreaDetails']>('areas/{id}', { params: { id: 'osm:way:2000' } });
  assert.deepEqual([country.name, country.outline], ['Switzerland', undefined]);
});

test('only the asked-for part of a file is read, and other questions are left to the server', () => {
  assert.ok(bytesRead > 0);
  const before = bytesRead;
  search('java');
  assert.equal(bytesRead, before, 'what was read lately is kept');
  assert.equal(ask('weather'), undefined);
  assert.deepEqual(words('Café “Über” 24/7 北京'), ['cafe', 'uber', '24', '7', '北京']);
});
