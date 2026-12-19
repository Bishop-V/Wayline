import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseOsmReference, normalize, normalizeAddress, oneEdit, placeCell } from '../src/place-index-fields.ts';

test('decodes OSM references from indexed place ids', () => {
  assert.equal(baseOsmReference('pois:' + (2 * 2 ** 44 + 123)), 'way/123');
  assert.equal(baseOsmReference('places:' + (2 ** 44 + 42)), 'node/42');
  assert.equal(baseOsmReference('pois:5'), undefined);
  assert.equal(baseOsmReference('node/5'), undefined);
});

test('maps coordinates to place cells', () => {
  assert.equal(placeCell(51.0447), 1020);
  assert.equal(placeCell(-114.0719), -2282);
});

test('normalizes place names without dropping non-Latin letters', () => {
  assert.equal(normalize("Tim Hortons' Café — 17th Ave"), 'tim hortons cafe 17th ave');
  assert.equal(normalize('東京駅'), '東京駅');
});

test('normalizes address ordinals and street names', () => {
  assert.equal(normalizeAddress('123 17th Ave SW'), '123 17 avenue sw');
  assert.equal(normalizeAddress('5 Main St Northwest'), '5 main street nw');
});

test('matches words that differ by one edit', () => {
  for (const [word, token] of [
    ['cafe', 'cafe'],
    ['cofee', 'coffee'],
    ['coffe', 'cofef'],
    ['pizza', 'pizzza'],
    ['bakery', 'bakers'],
    ['bakery', 'bkaery'],
  ]) {
    assert.equal(oneEdit(word, token), true, `${word} / ${token}`);
  }
});
