import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultDistanceUnits,
  formatDistanceValue,
  onDistanceUnitsChange,
  parseDistanceUnitPreference,
  readDistanceUnitPreference,
  resolveDistanceUnits,
  saveDistanceUnitPreference,
} from '../src/distance-units.ts';
import { extractCuisineOptions, formatCuisineLabel, placeCuisines } from '../src/cuisine-filter.ts';

test('distance units parse, format, and notify listeners cleanly', () => {
  assert.equal(parseDistanceUnitPreference('miles'), 'miles');
  assert.equal(parseDistanceUnitPreference('imperial'), 'miles');
  assert.equal(parseDistanceUnitPreference('metric'), 'kilometers');
  assert.equal(parseDistanceUnitPreference('unknown'), 'auto');
  assert.equal(resolveDistanceUnits('auto'), defaultDistanceUnits);
  assert.equal(resolveDistanceUnits('miles'), 'miles');
  assert.equal(resolveDistanceUnits('kilometers'), 'kilometers');

  assert.equal(formatDistanceValue(450, 'kilometers'), '450 m');
  assert.equal(formatDistanceValue(2450, 'kilometers'), '2.5 km');
  assert.equal(formatDistanceValue(100, 'miles'), '328 ft');
  assert.equal(formatDistanceValue(1609.344 * 2.5, 'miles'), '2.5 mi');

  const events: string[] = [];
  const off = onDistanceUnitsChange((units, pref) => events.push(`${pref}:${units}`));
  try {
    saveDistanceUnitPreference('miles');
    saveDistanceUnitPreference('kilometers');
    saveDistanceUnitPreference('auto');
  } finally {
    off();
  }
  assert.deepEqual(events, ['miles:miles', 'kilometers:kilometers', `auto:${defaultDistanceUnits}`]);
  assert.equal(readDistanceUnitPreference(), 'auto');
});

test('extractCuisineOptions dynamically extracts and ranks cuisines from any city OSM tags', () => {
  assert.equal(formatCuisineLabel('ice_cream'), 'Ice cream');
  assert.equal(formatCuisineLabel('middle_eastern'), 'Middle eastern');
  assert.deepEqual(placeCuisines('pizza; italian ; pizza; yes'), ['pizza', 'italian']);

  const options = extractCuisineOptions([
    { cuisine: 'pizza;italian' },
    { cuisine: 'pizza' },
    { cuisine: 'japanese;sushi' },
    { cuisine: 'italian' },
    { cuisine: 'vietnamese' },
    {},
  ]);
  assert.deepEqual(options.map((o) => [o.value, o.label, o.count]), [
    ['italian', 'Italian', 2],
    ['pizza', 'Pizza', 2],
    ['japanese', 'Japanese', 1],
    ['sushi', 'Sushi', 1],
    ['vietnamese', 'Vietnamese', 1],
  ]);
});
