import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptLanguage, visitorLanguage } from '../src/language.ts';

test('the visitor’s language is the first usable code in the browser’s list', () => {
  assert.equal(visitorLanguage(['fr-CA', 'en']), 'fr');
  assert.equal(visitorLanguage(['DE_de']), 'de');
  assert.equal(visitorLanguage(['zh-Hant-TW']), 'zh');
  assert.equal(visitorLanguage(['*', 'x-pirate', 'es']), 'es');
  assert.equal(visitorLanguage(['ast']), 'ast');
});

test('with no usable language, Wayline asks for English', () => {
  assert.equal(visitorLanguage([]), 'en');
  assert.equal(visitorLanguage(['', 'evil.example.org/']), 'en');
});

test('other services are asked for the visitor’s language, then English', () => {
  assert.equal(acceptLanguage('fr'), 'fr,en');
  assert.equal(acceptLanguage('en'), 'en');
});
