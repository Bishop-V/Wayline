import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountName, firstLetter, letterColour, pictureAddress } from '../src/account-picture-rules.ts';

test('an account goes by its username, or its OpenStreetMap name', () => {
  assert.equal(accountName({ username: 'Phobos-Tau', osm: { id: 1, name: 'Phobos Tau' } }), 'Phobos-Tau');
  assert.equal(accountName({ username: null, osm: { id: 1, name: 'Phobos Tau' } }), 'Phobos Tau');
  assert.equal(accountName({ username: null, osm: null }), '');
});

test('the letter is the first character of the name, in capitals, in any script', () => {
  assert.equal(firstLetter('phobos'), 'P');
  assert.equal(firstLetter('  émile'), 'É');
  assert.equal(firstLetter('Ørsted'), 'Ø');
  assert.equal(firstLetter('東京'), '東');
  assert.equal(firstLetter('नमस्ते'), 'न');
  assert.equal(firstLetter('👩‍🚀 crew'), '👩‍🚀');
  assert.equal(firstLetter('ßtraße'), 'S');
  assert.equal(firstLetter('   '), '?');
});

test('an account keeps one letter colour', () => {
  assert.equal(letterColour(7), letterColour(7));
  assert.equal(letterColour(-7), letterColour(7));
  assert.notEqual(letterColour(1), letterColour(2));
  assert.match(letterColour(3), /^hsl\(\d+ 55% 32%\)$/);
});

test('only https picture addresses load', () => {
  assert.equal(pictureAddress('https://www.openstreetmap.org/rails/active_storage/x.png'), 'https://www.openstreetmap.org/rails/active_storage/x.png');
  assert.equal(pictureAddress('http://example.org/x.png'), null);
  assert.equal(pictureAddress('javascript:alert(1)'), null);
  assert.equal(pictureAddress('data:image/png;base64,AAAA'), null);
  assert.equal(pictureAddress('not a url'), null);
  assert.equal(pictureAddress(42), null);
  assert.equal(pictureAddress(undefined), null);
});
