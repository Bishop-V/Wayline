import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { areaKinds, preparePlaceOverviews } from '../scripts/prepare-overviews.mjs';

// Countries, regions, cities and other named areas are described by Wikipedia only, in any part of the world.
let server: ViteDevServer;
let descriptions: typeof import('../src/place-description.ts');
let details: typeof import('../src/osm-details.ts');
let admin: typeof import('../src/admin-areas.ts');

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  descriptions = await server.ssrLoadModule('/src/place-description.ts') as typeof descriptions;
  details = await server.ssrLoadModule('/src/osm-details.ts') as typeof details;
  admin = await server.ssrLoadModule('/src/admin-areas.ts') as typeof admin;
});
after(() => server?.close());

const remark = 'ISO3166-2 code is CN-71 or CN-TW, but not use by Taiwan Government, and the territory size is not the same as China think';
const extract = 'Taiwan is an island country in East Asia.';
const taiwan = () => ({
  id: 'places:1', name: 'Taiwan', kind: 'country', point: [121, 23.7] as [number, number],
  ...details.placeFieldsFromTags({ description: remark, wikidata: 'Q865' }),
});
const none = async () => undefined;

/** Answers Wikidata and Wikipedia; `article` is the title of the entity's English article, when it has one. */
async function withWikimedia<T>(article: string | undefined, run: () => Promise<T>) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.includes('/page/summary/')) return Response.json({ extract });
    return Response.json({ entities: { Q865: {
      descriptions: { en: { value: 'country in East Asia' } },
      sitelinks: article ? { enwiki: { title: article } } : {},
    } } });
  }) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test('a country shows its Wikipedia text, not the description tag', async () => {
  const place = taiwan();
  assert.equal(place.description, remark);
  assert.equal(descriptions.ownDescription(place), undefined);
  const overview = await withWikimedia('Taiwan', () => descriptions.findOverview(place, none, (id) => admin.liveOverview(id, 'en')));
  assert.equal(overview?.project, 'Wikipedia');
  assert.equal(overview?.text, extract);
});

test('an area with no Wikipedia article has no description', async () => {
  const prepared = async () => ({ project: 'Wikivoyage' as const, url: 'https://en.wikivoyage.org/wiki/Taiwan', text: 'Visit.' });
  const overview = await withWikimedia(undefined, () => descriptions.findOverview(taiwan(), prepared, (id) => admin.liveOverview(id, 'en')));
  assert.equal(overview, undefined);
});

test('a shop or a trail keeps its own description', async () => {
  for (const kind of ['bakery', 'trailhead', 'park']) {
    const place = { ...taiwan(), kind };
    assert.equal(descriptions.ownDescription(place), remark, kind);
    assert.equal(await descriptions.findOverview(place, () => assert.fail(), () => assert.fail()), undefined);
  }
});

test('the app and the data preparation agree on what is an area', () => {
  for (const kind of areaKinds) assert.equal(descriptions.isNamedArea({ ...taiwan(), kind }), true, kind);
});

test('prepared overviews take an area from Wikipedia only', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'overviews-'));
  const original = globalThis.fetch;
  // Q1 has an article, a travel guide and a description; Q2 only the last two.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'www.wikidata.org') {
      const entity = (title: string, article: boolean) => ({
        descriptions: { en: { value: 'a place' } },
        sitelinks: { enwikivoyage: { title }, ...(article ? { enwiki: { title } } : {}) },
      });
      return Response.json({ entities: { Q1: entity('One', true), Q2: entity('Two', false) } });
    }
    const pages = url.searchParams.get('titles')!.split('|').map((title) => ({
      ns: 0, title, extract: url.hostname, pageprops: { wikibase_item: title === 'One' ? 'Q1' : 'Q2' },
    }));
    return Response.json({ query: { pages } });
  }) as typeof fetch;
  try {
    const output = join(folder, 'place-overviews.json');
    await preparePlaceOverviews([
      { kind: 'locality', wikidata: 'Q1', description: remark }, { kind: 'locality', wikidata: 'Q2' },
    ], output);
    const overviews = JSON.parse(await readFile(output, 'utf8'));
    assert.deepEqual(Object.keys(overviews), ['Q1']);
    assert.equal(overviews.Q1.project, 'Wikipedia');
  } finally {
    globalThis.fetch = original;
    await rm(folder, { recursive: true, force: true });
  }
});

test('a linked country tagged only as a boundary is a named area', async () => {
  const globals = globalThis as { DOMParser?: unknown; fetch: typeof fetch };
  const original = globals.fetch;
  const win = new Window();
  globals.DOMParser = win.DOMParser;
  globals.fetch = (async () => new Response('<osm><relation id="7" version="1" visible="true">'
    + `<tag k="name" v="Example Land"/><tag k="boundary" v="administrative"/><tag k="admin_level" v="2"/><tag k="description" v="${remark}"/>`
    + '</relation></osm>')) as typeof fetch;
  try {
    const place = await details.liveOsmPlace('relation/7', [121, 23.7]);
    assert.equal(place?.kind, 'country');
    assert.equal(descriptions.ownDescription(place!), undefined);
  } finally {
    globals.fetch = original;
    delete globals.DOMParser;
    await win.happyDOM.close();
  }
});
