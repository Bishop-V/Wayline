import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keyMetadata, makeReviewKey, publicKeyPem } from '../src/mangrove.ts';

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
