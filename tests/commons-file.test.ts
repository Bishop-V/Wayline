import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileDescriptionPage } from '../src/commons-file.ts';

const details = {
  description: 'The front entrance',
  date: '2026-12-01',
  author: 'Example',
  categories: ['Libraries'],
  place: { name: 'Central Library', point: [-123.12, 49.28] as [number, number], osm: 'way/123', wikidata: 'Q42' },
};

test('the file page links to no other website, so new Commons accounts are not asked for a CAPTCHA', () => {
  const page = fileDescriptionPage(details);
  assert.doesNotMatch(page, /https?:\/\//);
  assert.doesNotMatch(page, /OpenStreetMap/);
});

test('the file page still links the place on Wikidata and gives its location', () => {
  const page = fileDescriptionPage(details);
  assert.match(page, /Place: \[\[d:Q42\|Q42\]\]/);
  assert.match(page, /\{\{Object location\|49\.28\|-123\.12\}\}/);
});

test('a place with no Wikidata item gets no Place line', () => {
  const page = fileDescriptionPage({ ...details, place: { ...details.place, wikidata: undefined } });
  assert.doesNotMatch(page, /Place:/);
});
