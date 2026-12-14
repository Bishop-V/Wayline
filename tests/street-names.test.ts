import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExpression } from '@maplibre/maplibre-gl-style-spec';
import { shortStreetName, shortStreetNameExpression, withShortStreetNames } from '../src/street-names.ts';

// Google Maps labels, as drawn over northwest Calgary and in other English-speaking cities.
const examples: [string, string][] = [
  ['53 Street NW', '53 St NW'],
  ['Varsity Drive NW', 'Varsity Dr NW'],
  ['40 Avenue NW', '40 Ave NW'],
  ['Trans-Canada Highway', 'Trans-Canada Hwy'],
  ['Sarcee Trail W', 'Sarcee Trl W'],
  ['Patina Drive SW', 'Patina Dr SW'],
  ['Bowness Road NW', 'Bowness Rd NW'],
  ['John Laurie Boulevard', 'John Laurie Blvd'],
  ['Silver Springs Gate NW', 'Silver Springs Gate NW'],
  ['Park Avenue South', 'Park Ave S'],
  ['East 42nd Street', 'E 42nd St'],
  ['North Lamar Boulevard', 'N Lamar Blvd'],
  ['Avenue Road', 'Avenue Rd'],
  ['Highway 1 West', 'Hwy 1 W'],
  ['Highway 2', 'Hwy 2'],
  ['Memorial Drive Northeast', 'Memorial Dr NE'],
  ['Avenue N', 'Avenue N'],
  ['North Road', 'North Rd'],
  ['Street', 'Street'],
  ['Main Street East', 'Main St E'],
  ['Bow River Pathway', 'Bow River Pathway'],
  ['Avenue of the Americas', 'Avenue of the Americas'],
  ['', ''],
];

test('road names shorten the way Google Maps labels them', () => {
  for (const [name, label] of examples) assert.equal(shortStreetName(name), label, name);
});

test('the map style expression shortens names exactly like the 2D map', () => {
  const parsed = createExpression(shortStreetNameExpression(['get', 'name']), 'layers[0].layout.text-field');
  assert.equal(parsed.result, 'success', JSON.stringify(parsed.value));
  if (parsed.result !== 'success') return;
  for (const [name] of examples) {
    const value = parsed.value.evaluate({ zoom: 15 }, { type: 'LineString', properties: { name } } as never);
    assert.equal(value, shortStreetName(name), name);
  }
});

test('only the English name in a road label is shortened', () => {
  const english = ['coalesce', ['get', 'name:en'], ['get', 'pgf:name'], ['get', 'name']];
  const field = ['format', english, {}, '\n', {}, ['get', 'name2'], {}, '\n', {}, ['get', 'name:en'], {}];
  const shortened = withShortStreetNames(field) as unknown[];
  assert.deepEqual(shortened.slice(0, 2), ['let', 'streetName']);
  assert.deepEqual(shortened[3], ['format', ['var', 'streetName'], {}, '\n', {}, ['get', 'name2'], {}, '\n', {},
    ['case', ['has', 'name:en'], ['var', 'streetName'], ['get', 'name:en']], {}]);
});

test('road labels in the map style draw the short name', () => {
  const field = withShortStreetNames(['format', ['coalesce', ['get', 'name:en'], ['get', 'pgf:name'], ['get', 'name']], {}]);
  const parsed = createExpression(field, 'layers[0].layout.text-field', { type: 'formatted' } as never);
  assert.equal(parsed.result, 'success', JSON.stringify(parsed.value));
  if (parsed.result !== 'success') return;
  const label = (properties: Record<string, string>) => String(parsed.value.evaluate({ zoom: 15 }, { type: 'LineString', properties } as never));
  assert.equal(label({ name: '53 Street NW' }), '53 St NW');
  assert.equal(label({ name: 'Chemin Sainte-Foy', 'name:en': 'Sainte-Foy Road' }), 'Sainte-Foy Rd');
});
