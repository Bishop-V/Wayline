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
});

test('parseCoordinates rejects out-of-range coordinates and malformed strings', () => {
  assert.equal(places.parseCoordinates('91.0, 0.0'), undefined);
  assert.equal(places.parseCoordinates('45.0, 181.0'), undefined);
  assert.equal(places.parseCoordinates(`41°65'00"N 2°10'00"E`), undefined);
  assert.equal(places.parseCoordinates(`41°24'70"N 2°10'00"E`), undefined);
  assert.equal(places.parseCoordinates(`41°24'12"E 2°10'26"N`), undefined);
  assert.equal(places.parseCoordinates('not coordinates'), undefined);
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
