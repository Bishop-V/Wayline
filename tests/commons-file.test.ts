import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commonsUploadPage, fileDescriptionPage, localIsoDate } from '../src/commons-file.ts';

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

test("Commons' own upload page opens with the place's name, address, Wikidata item and category", () => {
  const place = { name: 'Café & Bar 東京', address: '1 + 2 Rue de l’Été', point: [139.7, 35.6] as [number, number], wikidata: 'Q42' };
  const href = commonsUploadPage(place, 'Category:Cafés in Tokyo');
  assert.ok(href.startsWith('https://commons.wikimedia.org/wiki/Special:UploadWizard?caption=Caf%C3%A9+%26+Bar+%E6%9D%B1%E4%BA%AC&'), href);
  const url = new URL(href);
  assert.deepEqual([...url.searchParams], [
    ['caption', 'Café & Bar 東京'],
    ['description', 'Café & Bar 東京, 1 + 2 Rue de l’Été\n\nPlace: [[d:Q42|Q42]]'],
    ['categories', 'Cafés in Tokyo'],
  ]);
});

test("a place without a Wikidata item or category fills in only its name on Commons' upload page", () => {
  const url = new URL(commonsUploadPage({ name: 'Kiosk {{Delete}} [[x|y]]', point: [36.8, -1.3], wikidata: 'not an item' }));
  assert.deepEqual([...url.searchParams], [['caption', 'Kiosk Delete x y'], ['description', 'Kiosk Delete x y']]);
});

test('a photo without a date of its own gets the day on this device, not the day in UTC', () => {
  const zone = process.env.TZ;
  try {
    process.env.TZ = 'America/Edmonton';
    assert.equal(localIsoDate(Date.parse('2026-12-27T03:30:00Z')), '2026-12-26');
    process.env.TZ = 'Asia/Taipei';
    assert.equal(localIsoDate(Date.parse('2026-12-26T18:00:00Z')), '2026-12-27');
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});
