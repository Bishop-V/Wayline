import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { Review } from '../src/reviews.ts';

let server: ViteDevServer;
let win: Window;
let places: typeof import('../src/places.ts');
let reviews: typeof import('../src/reviews.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  (globalThis as Record<string, unknown>).document = win.document;
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  places = await server.ssrLoadModule('/src/places.ts');
  reviews = await server.ssrLoadModule('/src/reviews.ts');
});

after(async () => {
  await server.close();
  await win.happyDOM.close();
});

test('parseCoordinates accepts decimal degrees, DMS, DDM, and cardinal formats in any city', () => {
  const dec = places.parseCoordinates('41.40338, 2.17403');
  assert.ok(dec);
  assert.ok(Math.abs(dec.point[1] - 41.40338) < 1e-6);
  assert.ok(Math.abs(dec.point[0] - 2.17403) < 1e-6);

  const dms = places.parseCoordinates(`41°24'12.2"N 2°10'26.5"E`);
  assert.ok(dms);
  assert.ok(Math.abs(dms.point[1] - (41 + 24 / 60 + 12.2 / 3600)) < 1e-6);
  assert.ok(Math.abs(dms.point[0] - (2 + 10 / 60 + 26.5 / 3600)) < 1e-6);

  const dmsSouthWest = places.parseCoordinates('33° 52′ 07.7″ S, 151° 12′ 33.5″ W');
  assert.ok(dmsSouthWest);
  assert.ok(dmsSouthWest.point[1] < -33.86 && dmsSouthWest.point[1] > -33.87);
  assert.ok(dmsSouthWest.point[0] < -151.20 && dmsSouthWest.point[0] > -151.21);

  const ddm = places.parseCoordinates(`41°24.203'N 2°10.442'E`);
  assert.ok(ddm);
  assert.ok(Math.abs(ddm.point[1] - (41 + 24.203 / 60)) < 1e-6);
  assert.ok(Math.abs(ddm.point[0] - (2 + 10.442 / 60)) < 1e-6);

  const cardinalDec = places.parseCoordinates('51.0447° N, 114.0719° W');
  assert.ok(cardinalDec);
  assert.ok(Math.abs(cardinalDec.point[1] - 51.0447) < 1e-6);
  assert.ok(Math.abs(cardinalDec.point[0] - (-114.0719)) < 1e-6);

  // Without a comma, as copied from two cells of a table.
  for (const text of ['-33.8568 151.2153', '-33.8568\t151.2153']) {
    assert.deepEqual(places.parseCoordinates(text)?.point, [151.2153, -33.8568]);
  }
});

test('parseCoordinates rejects out-of-range coordinates and malformed strings', () => {
  assert.equal(places.parseCoordinates('91.0, 0.0'), undefined);
  assert.equal(places.parseCoordinates('45.0, 181.0'), undefined);
  assert.equal(places.parseCoordinates(`41°65'00"N 2°10'00"E`), undefined);
  assert.equal(places.parseCoordinates(`41°24'70"N 2°10'00"E`), undefined);
  assert.equal(places.parseCoordinates(`41°24'12"E 2°10'26"N`), undefined);
  assert.equal(places.parseCoordinates('not coordinates'), undefined);
  // Two whole numbers could be anything, such as a house and its street.
  assert.equal(places.parseCoordinates('12 34'), undefined);
  assert.equal(places.parseCoordinates('91.5 10.5'), undefined);
});

test('sortReviews orders reviews by newest, highest rating, and lowest rating', () => {
  const sample: Review[] = [
    { signature: 'a', rating: 60, issued: 1000, license: 'CC-BY-4.0' },
    { signature: 'b', rating: 100, issued: 500, license: 'CC-BY-4.0' },
    { signature: 'c', rating: 20, issued: 2000, license: 'CC-BY-4.0' },
    { signature: 'd', issued: 1500, license: 'CC-BY-4.0' },
  ];
  assert.deepEqual(reviews.sortReviews(sample, 'newest').map((r) => r.signature), ['c', 'd', 'a', 'b']);
  assert.deepEqual(reviews.sortReviews(sample, 'highest').map((r) => r.signature), ['b', 'a', 'c', 'd']);
  assert.deepEqual(reviews.sortReviews(sample, 'lowest').map((r) => r.signature), ['c', 'a', 'b', 'd']);
});

test('reviewSummary calculates average and 5-to-1 star buckets and ignores missing or invalid ratings', () => {
  const empty = reviews.reviewSummary([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.average, undefined);
  assert.deepEqual(empty.buckets, [
    { stars: 5, count: 0, share: 0 },
    { stars: 4, count: 0, share: 0 },
    { stars: 3, count: 0, share: 0 },
    { stars: 2, count: 0, share: 0 },
    { stars: 1, count: 0, share: 0 },
  ]);

  const unratedOnly = reviews.reviewSummary([
    { signature: 'u1', opinion: 'Nice park', license: 'CC-BY-4.0' },
    { signature: 'u2', rating: Number.NaN, license: 'CC-BY-4.0' },
    { signature: 'u3', rating: -5, license: 'CC-BY-4.0' },
    { signature: 'u4', rating: 120, license: 'CC-BY-4.0' },
  ]);
  assert.equal(unratedOnly.count, 0);
  assert.equal(unratedOnly.average, undefined);

  const mixed = reviews.reviewSummary([
    { signature: 'a', rating: 100, license: 'CC-BY-4.0' },
    { signature: 'b', rating: 80, license: 'CC-BY-4.0' },
    { signature: 'c', rating: 60, license: 'CC-BY-4.0' },
    { signature: 'd', rating: 20, license: 'CC-BY-4.0' },
    { signature: 'e', rating: 0, license: 'CC-BY-4.0' },
    { signature: 'f', license: 'CC-BY-4.0' },
  ]);
  assert.equal(mixed.count, 5);
  assert.equal(mixed.average, 2.6);
  assert.deepEqual(mixed.buckets.map((b) => [b.stars, b.count]), [
    [5, 1],
    [4, 1],
    [3, 1],
    [2, 0],
    [1, 2],
  ]);
  const shareSum = mixed.buckets.reduce((sum, b) => sum + b.share, 0);
  assert.ok(Math.abs(shareSum - 1) < 1e-9);
});

const cafe = { id: 'cafe', osm: 'node/42', name: 'Example Café', point: [2.17, 41.4] as [number, number], kind: 'cafe' };

function answering(status: number, body: unknown, seen: string[] = []): typeof fetch {
  return async (input) => {
    seen.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  };
}

test('placeReviews reads a place\'s reviews from this site\'s Wayline server', async () => {
  const seen: string[] = [];
  const answer = {
    source: { id: 'maps.example.org', name: 'Example maps' },
    id: 'osm:node:42',
    summary: { average: 4, count: 1, stars: [] },
    reviews: [
      { signature: 'new', rating: 80, opinion: 'Good coffee', nickname: 'Sam', issued: '2026-12-01T10:00:00Z', license: 'CC-BY-4.0', url: 'https://mangrove.reviews/list?signature=new', kid: 'pem-sam' },
      { signature: 'unrated', rating: null, opinion: 'Quiet in the mornings', nickname: null, issued: null, license: 'CC-BY-SA-4.0', url: 'https://mangrove.reviews/list?signature=unrated' },
      { signature: 'other-licence', rating: 40, license: 'CC0-1.0', url: 'https://mangrove.reviews/list?signature=other-licence' },
    ],
    write_url: 'https://mangrove.reviews/search',
    attribution: [],
  };
  const found = await reviews.placeReviews(cafe, { fetch: answering(200, answer, seen) });
  assert.match(seen.at(-1)!, /\/api\/wayline\/v1\/places\/osm%3Anode%3A42\/reviews$/);
  assert.deepEqual(found, [
    { signature: 'new', license: 'CC-BY-4.0', rating: 80, opinion: 'Good coffee', nickname: 'Sam', issued: Date.parse('2026-12-01T10:00:00Z') / 1000, kid: 'pem-sam' },
    { signature: 'unrated', license: 'CC-BY-SA-4.0', opinion: 'Quiet in the mornings' },
  ]);
});

test('placeReviews falls back to the site\'s prepared reviews when the server has none for the place', async () => {
  const notFound = { type: '/api/wayline/v1/problems/not-found', title: 'Not found', status: 404 };
  const prepared = { 'node/42': [{ signature: 'prepared', rating: 60, license: 'CC-BY-4.0' }] };
  const before = globalThis.fetch;
  globalThis.fetch = answering(200, prepared);
  try {
    const found = await reviews.placeReviews(cafe, { fetch: answering(404, notFound) });
    assert.deepEqual(found.map((review: Review) => review.signature), ['prepared']);
  } finally {
    globalThis.fetch = before;
  }
});

test('placeReviews says so when the server fails, and has none when the server knows of none', async () => {
  const problem = (slug: string, status: number) => ({ type: '/api/wayline/v1/problems/' + slug, title: slug, status });
  const other = { ...cafe, id: 'osm:node:43', osm: 'node/43' };
  await assert.rejects(reviews.placeReviews(other, { fetch: answering(502, problem('upstream-unavailable', 502)) }));
  assert.deepEqual(await reviews.placeReviews(other, { fetch: answering(404, problem('not-found', 404)) }), []);
});

test('a review this page just wrote, changed or took down shows straight away', () => {
  const place = { ...cafe, id: 'osm:node:77', osm: 'node/77' };
  const listed: Review[] = [
    { signature: 'old', license: 'CC-BY-4.0', rating: 60 },
    { signature: 'theirs', license: 'CC-BY-4.0', rating: 100 },
  ];
  assert.deepEqual(reviews.withRecentChanges(place, listed), listed);
  reviews.noteReviewChange(place, { removed: 'old', added: { signature: 'edited', license: 'CC-BY-4.0', rating: 80 } });
  assert.deepEqual(reviews.withRecentChanges(place, listed).map((review: Review) => review.signature), ['edited', 'theirs']);
  // Once the server lists the change itself, it isn't shown twice.
  assert.deepEqual(reviews.withRecentChanges(place, [{ signature: 'edited', license: 'CC-BY-4.0', rating: 80 }, listed[1]])
    .map((review: Review) => review.signature), ['edited', 'theirs']);
  reviews.noteReviewChange(place, { removed: 'edited' });
  assert.deepEqual(reviews.withRecentChanges(place, listed).map((review: Review) => review.signature), ['theirs']);
});
