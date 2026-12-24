import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let live: typeof import('../src/commons-live.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  globals.document = win.document;
  globals.localStorage = win.localStorage;
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  live = await server.ssrLoadModule('/src/commons-live.ts');
});

after(async () => {
  await server.close();
  await win.happyDOM.close();
});

const cafe = { id: 'cafe', osm: 'node/42', wikidata: 'Q1000' };
const photo = (name: string) => ({
  url: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/${name}/960px-${name}`,
  page: `https://commons.wikimedia.org/wiki/File:${name}`,
  author: 'Sam',
  license: 'CC BY-SA 4.0',
  license_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
  taken: '2025-06',
});

function answering(status: number, body: unknown, seen: string[] = []): typeof fetch {
  return async (input) => {
    seen.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
}

test('place photos come from this site\'s Wayline server, leaving out ones already shown', async () => {
  const seen: string[] = [];
  const answer = {
    source: { id: 'maps.example.org', name: 'Example maps' },
    id: 'osm:node:42',
    photos: [photo('Front.jpg'), photo('Inside.jpg'), { ...photo('Old.jpg'), author: null, license: 'Public domain', license_url: null, taken: null }],
    attribution: [],
  };
  const known = [{ url: 'https://upload.wikimedia.org/x.jpg', source: 'https://commons.wikimedia.org/wiki/File:Inside.jpg', author: 'Sam', license: 'CC0' }];
  const before = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('the browser asked Wikidata or Commons itself');
  };
  try {
    const found = await live.liveCommonsPhotos(cafe, undefined, known, undefined, answering(200, answer, seen));
    assert.match(seen[0], /\/api\/wayline\/v1\/places\/osm%3Anode%3A42\/photos$/);
    assert.deepEqual(found.map((shown) => shown.source), [
      'https://commons.wikimedia.org/wiki/File:Front.jpg',
      'https://commons.wikimedia.org/wiki/File:Old.jpg',
    ]);
    assert.deepEqual(found[0], {
      url: photo('Front.jpg').url,
      source: photo('Front.jpg').page,
      author: 'Sam',
      license: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      taken: '2025-06',
    });
    assert.equal(found[1].author, '');
    assert.equal(found[1].licenseUrl, undefined);
  } finally {
    globalThis.fetch = before;
  }
});

test('place photos are looked up in the browser when the server can\'t say', async () => {
  const notFound = { type: '/api/wayline/v1/problems/not-found', title: 'Not found', status: 404 };
  const asked: string[] = [];
  const before = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(new URL(String(input)).host);
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    const found = await live.liveCommonsPhotos(cafe, undefined, [], undefined, answering(404, notFound));
    assert.deepEqual(found, []);
    assert.ok(asked.includes('www.wikidata.org'), `asked ${asked.join(', ')}`);
  } finally {
    globalThis.fetch = before;
  }
});

test('a place with no Wikidata item leads with the photo the server has for it', async () => {
  const shop = { id: 'osm:node/77', osm: 'node/77' };
  const answer = { source: { id: 'maps.example.org', name: 'Example maps' }, id: 'osm:node:77', photos: [photo('Shopfront.jpg')], attribution: [] };
  const before = globalThis.fetch;
  globalThis.fetch = answering(200, answer);
  try {
    const cover = await live.liveCoverPhotos(shop);
    assert.deepEqual(cover.map((shown) => shown.source), ['https://commons.wikimedia.org/wiki/File:Shopfront.jpg']);
    // The strip leaves out the photo already at the top.
    assert.deepEqual(await live.liveCommonsPhotos(shop, undefined, cover, undefined, answering(200, answer)), []);
  } finally {
    globalThis.fetch = before;
  }
});

test('a named area shows photographs only, from the server and from Commons', async () => {
  const names = ['Skyline.jpg', 'Jobs_by_city.png', 'Old_town_map.jpg', 'Flag_of_Atlantis.jpg', 'Harbour.jpeg'];
  const city = { id: 'city', osm: 'node/7', kind: 'city' };
  const fromServer = await live.liveCommonsPhotos(city, undefined, [], undefined,
    answering(200, { source: { id: 'maps.example.org', name: 'Example maps' }, id: 'osm:node:7', photos: names.map(photo), attribution: [] }));
  const kept = ['https://commons.wikimedia.org/wiki/File:Skyline.jpg', 'https://commons.wikimedia.org/wiki/File:Harbour.jpeg'];
  assert.deepEqual(fromServer.map((shown) => shown.source), kept);

  const page = (name: string) => ({ title: 'File:' + name.replaceAll('_', ' '), imageinfo: [{
    thumburl: photo(name).url, descriptionurl: photo(name).page,
    extmetadata: { LicenseShortName: { value: 'CC0' } },
  }] });
  const limits: string[] = [];
  const before = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const limit = url.searchParams.get('gsrlimit');
    if (limit) limits.push(limit);
    return Response.json(url.searchParams.get('action') === 'wbgetentities'
      ? { entities: {} }
      : { query: { pages: url.searchParams.get('gsrsearch') ? names.map(page) : [] } });
  };
  try {
    const direct = await live.liveCommonsPhotos({ kind: 'country', wikidata: 'Q1000' }, undefined, []);
    assert.deepEqual(direct.map((shown) => shown.source), kept);
    assert.deepEqual(limits, ['40']);
  } finally {
    globalThis.fetch = before;
  }
});
