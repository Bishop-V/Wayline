import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  keyMetadata, makeReviewKey, maximumOpinion, newReview, placeSubject, publicKeyPem, reviewClient, reviewDeletion, reviewEdit,
  reviewerPage, signPayload, submitReview, readKeyFile, keyFile, mapCompleteKey,
} from '../src/mangrove.ts';

test('a new review key is a P-256 private key marked the way Mangrove marks one', async () => {
  const key = await makeReviewKey();
  assert.equal(key.kty, 'EC');
  assert.equal(key.crv, 'P-256');
  assert.equal(key.metadata, keyMetadata);
  for (const part of [key.x, key.y, key.d]) assert.match(part, /^[A-Za-z0-9_-]{43}$/);
});

test('the reviewer is named by the public key as one line of PEM', async () => {
  const key = await makeReviewKey();
  const pem = await publicKeyPem(key);
  assert.match(pem, /^-----BEGIN PUBLIC KEY-----MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE[A-Za-z0-9+/]+=*-----END PUBLIC KEY-----$/);
  assert.equal(await publicKeyPem(key), pem);
  assert.notEqual(await publicKeyPem(await makeReviewKey()), pem);
});

const fromBase64Url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const decode = (part: string) => JSON.parse(new TextDecoder().decode(fromBase64Url(part))) as Record<string, unknown>;

test('a review is signed as a JWT that the reviewer’s public key checks', async () => {
  const key = await makeReviewKey();
  const payload = newReview(placeSubject('Café Estrela', [-9.1601, 38.7101]), { stars: 4, opinion: '  Good coffee  ' }, 'ada', 'node/11');
  const jwt = await signPayload(key, payload);
  const [header, body, signature] = jwt.split('.');
  const head = decode(header);
  assert.equal(head.alg, 'ES256');
  assert.equal(head.kid, await publicKeyPem(key));
  assert.deepEqual(JSON.parse(String(head.jwk)), { kty: 'EC', crv: 'P-256', x: key.x, y: key.y });
  const sent = decode(body);
  assert.equal(sent.sub, 'geo:38.710100,-9.160100?q=Caf%C3%A9%20Estrela&u=30');
  assert.equal(sent.rating, 80);
  assert.equal(sent.opinion, 'Good coffee');
  assert.deepEqual(sent.metadata, { client_id: reviewClient, nickname: 'ada', osm_id: 'node/11' });
  const publicKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: key.x, y: key.y },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, fromBase64Url(signature),
    new TextEncoder().encode(`${header}.${body}`)));
});

test('edits and deletions point at the review they change', () => {
  const edit = reviewEdit('abc', { stars: 2, opinion: '' }, 'ada');
  assert.equal(edit.sub, 'urn:maresi:abc');
  assert.equal(edit.action, 'edit');
  assert.equal(edit.rating, 40);
  assert.equal('opinion' in edit, false);
  // A review signed without a name, brought from elsewhere, stays without one.
  assert.equal('nickname' in reviewEdit('abc', { stars: 2, opinion: '' }).metadata, false);
  assert.deepEqual(Object.keys(reviewDeletion('abc')).sort(), ['action', 'iat', 'sub']);
  assert.equal(reviewDeletion('abc').action, 'delete');
  assert.equal(newReview('geo:1,2', { stars: 5, opinion: 'x'.repeat(600) }, 'ada').opinion?.length, maximumOpinion);
});

test('a review sent to Mangrove answers its signature, and a refusal says why', async () => {
  let asked = '';
  const taking = (async (url: string, init?: RequestInit) => {
    asked = `${init?.method} ${url}`;
    return new Response('true', { status: 200 });
  }) as typeof fetch;
  assert.equal(await submitReview('a.b.sig', { fetch: taking }), 'sig');
  assert.equal(asked, 'PUT https://api.mangrove.reviews/submit/a.b.sig');
  const refusing = (async () => new Response(JSON.stringify('Duplicate review'), { status: 400 })) as typeof fetch;
  await assert.rejects(submitReview('a.b.sig', { fetch: refusing }), /Mangrove said: Duplicate review/);
});

test('a reviewer’s page on Mangrove is found by public key', () => {
  assert.equal(reviewerPage('-----BEGIN PUBLIC KEY-----AB+/=-----END PUBLIC KEY-----'),
    'https://mangrove.reviews/list?kid=-----BEGIN%20PUBLIC%20KEY-----AB%2B%2F%3D-----END%20PUBLIC%20KEY-----');
});

test('a key file is read only when it is a Mangrove key, and written back the same way', async () => {
  const key = await makeReviewKey();
  assert.deepEqual(readKeyFile(keyFile(key)), key);
  assert.throws(() => readKeyFile('{}'), /isn’t a Mangrove key file/);
  assert.throws(() => readKeyFile('not json'), /isn’t a Mangrove key file/);
  assert.throws(() => readKeyFile(JSON.stringify({ ...key, metadata: undefined })), /isn’t a Mangrove key file/);
});

test('a MapComplete reviewer is found in OpenStreetMap preferences, whole or in parts', async () => {
  const key = await makeReviewKey();
  const text = keyFile(key);
  assert.deepEqual(mapCompleteKey({ 'mapcomplete-mangroveidentity': text }), key);
  const parts = [text.slice(0, 200), text.slice(200)];
  assert.deepEqual(mapCompleteKey({
    'mapcomplete-mangroveidentity': '',
    'mapcomplete-mangroveidentity-combined-length': '2',
    'mapcomplete-mangroveidentity-combined-0': parts[0],
    'mapcomplete-mangroveidentity-combined-1': parts[1],
  }), key);
  assert.equal(mapCompleteKey({ 'mapcomplete-theme': 'cyclofix' }), undefined);
});
