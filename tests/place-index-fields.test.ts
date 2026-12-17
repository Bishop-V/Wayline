import assert from 'node:assert/strict';
import test from 'node:test';
import { normalize, normalizeAddress, oneEdit } from '../src/place-index-fields.ts';

test('normalize folds case, diacritics, apostrophes, and punctuation', () => {
  assert.equal(normalize('  Café d’Arcy’s!  '), 'cafe darcys');
  assert.equal(normalize('North-West, 42'), 'north west 42');
});

test('normalizeAddress standardizes ordinals, street abbreviations, and directions', () => {
  assert.equal(normalizeAddress('123rd Main St.'), '123 main street');
  assert.equal(normalizeAddress('8 Northeast Ave'), '8 ne avenue');
});

test('oneEdit matches a single insertion, deletion, substitution, or transposition', () => {
  assert.equal(oneEdit('resturant', 'restaurant'), true);
  assert.equal(oneEdit('restaurant', 'resturant'), true);
  assert.equal(oneEdit('cafe', 'case'), true);
  assert.equal(oneEdit('form', 'from'), true);
});

test('oneEdit rejects short words, numeric edits, and multiple edits', () => {
  assert.equal(oneEdit('cat', 'cut'), false);
  assert.equal(oneEdit('main1', 'main2'), false);
  assert.equal(oneEdit('restaurant', 'restoration'), false);
});
