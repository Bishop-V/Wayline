import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptLanguage, featureName, mapLabelLanguage, visitorLanguage } from '../src/language.ts';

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

test('map labels use the visitor’s language when the basemap has it, else English', () => {
  const supported = ['en', 'fr', 'de', 'zh-Hans', 'zh-Hant'];
  assert.equal(visitorLanguage(['fr-CA']), 'fr');
  assert.equal(mapLabelLanguage(supported, ['fr-CA', 'en']), 'fr');
  assert.equal(mapLabelLanguage(supported, ['eu', 'de']), 'de');
  assert.equal(mapLabelLanguage(supported, ['zh-TW']), 'zh-Hant');
  assert.equal(mapLabelLanguage(supported, ['zh-CN']), 'zh-Hans');
  assert.equal(mapLabelLanguage(supported, ['eu']), 'en');
  assert.equal(mapLabelLanguage(supported, []), 'en');
});

test('a map feature is named as its label draws it', () => {
  assert.equal(featureName({ name: 'München', 'name:en': 'Munich', 'name:fr': 'Munich (fr)' }, 'fr'), 'Munich (fr)');
  assert.equal(featureName({ name: 'München', 'name:en': 'Munich' }, 'fr'), 'Munich');
  assert.equal(featureName({ name: 'München' }, 'fr'), 'München');
  assert.equal(featureName({ name: 3 }, 'en'), undefined);
  assert.equal(featureName(undefined, 'en'), undefined);
});
