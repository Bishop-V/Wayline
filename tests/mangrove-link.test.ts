import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
import { makeReviewKey, publicKeyPem } from '../src/mangrove.ts';

const server = await createServer({
  root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true },
});
after(() => server.close());
const { claimIdentity, didKey, findIdentity, identityPage, linkedIdentity, mangroveAccountPage } = await server
  .ssrLoadModule('/src/mangrove-link.ts') as typeof import('../src/mangrove-link.ts');

// The key in the example of Mangrove's API documentation, and the did:key its own library makes of it.
const documented = { x: 'Do6mN4kY6YFhpvF0u3hfVWD1RnDElPweX3U3KiUAx0c', y: 'VXhSzwJninUGNyeWoGN1bKZx6Naf8B_YW2et6j2wq-o' };
const did = 'did:plc:abcdefghijklmnopqrstuvwx';

/** Answers one request, and keeps what was asked. */
function answering(body: BodyInit, status = 200) {
  const asked: { url: string; method: string }[] = [];
  const stub = (async (url: string, init?: RequestInit) => {
    asked.push({ url, method: init?.method ?? 'GET' });
    return new Response(body, { status });
  }) as typeof fetch;
  return { asked, fetch: stub };
}

test('a review key is written as a did:key the way Mangrove writes it', () => {
  assert.equal(didKey(documented), 'did:key:zDnaeRQnuwwmMnRRKfXfxVf4MpVEXP942zZRSj7umwAeG7wQz');
});

test('the account page opens with the public key to add, and nothing private', async () => {
  const key = await makeReviewKey();
  const page = new URL(mangroveAccountPage(key));
  assert.equal(page.origin + page.pathname, 'https://signer.mangrove.reviews/manage');
  assert.equal(page.search, '');
  assert.deepEqual([...new URLSearchParams(page.hash.slice(1))], [['add_key', didKey(key)]]);
  assert.ok(!page.href.includes(key.d));
  assert.equal(mangroveAccountPage(), 'https://signer.mangrove.reviews/manage');
});

test('Mangrove says which identity a key is linked to', async () => {
  const pem = await publicKeyPem(await makeReviewKey());
  const linked = answering(JSON.stringify({ count: 3, credibility: 0, did }));
  assert.equal(await linkedIdentity(pem, linked), did);
  assert.equal(linked.asked[0].url, `https://api.mangrove.reviews/issuer/${encodeURIComponent(pem)}`);
  assert.equal(await linkedIdentity(pem, answering(JSON.stringify({ count: 3, did: null }))), undefined);
  await assert.rejects(linkedIdentity(pem, answering('', 500)));
});

test('an identity is read from what someone pastes, without asking Mangrove', async () => {
  const none = answering('', 500);
  for (const pasted of [did, `  ${did}\n`, `Identity ${did}`, identityPage(did), `https://mangrove.reviews/list?did=${did}&x=1`]) {
    assert.equal(await findIdentity(pasted, none), did);
  }
  assert.equal(await findIdentity('did:web:example.org:people:ada', none), 'did:web:example.org:people:ada');
  assert.equal(none.asked.length, 0);
});

test('a handle or a page is looked up at Mangrove, and anything else is turned down', async () => {
  const known = answering(JSON.stringify({ did, aliases: [] }));
  assert.equal(await findIdentity('@ada.example.org', known), did);
  assert.equal(await findIdentity('https://example.org/~ada/', known), did);
  assert.deepEqual(known.asked.map(({ url }) => url), [
    'https://api.mangrove.reviews/identity/ada.example.org', 'https://api.mangrove.reviews/identity/example.org%2F~ada',
  ]);
  await assert.rejects(findIdentity('nobody.example.org', answering('Not found', 404)), /doesn’t know that identity/);
  const none = answering('');
  for (const pasted of ['ada', 'did:plc:short', 'two words.']) await assert.rejects(findIdentity(pasted, none), /doesn’t know that identity/);
  assert.equal(none.asked.length, 0);
});

test('the claim is signed by the review key and names the identity', async () => {
  const key = await makeReviewKey();
  const mangrove = answering('true');
  await claimIdentity(key, did, mangrove);
  assert.equal(mangrove.asked[0].method, 'PUT');
  const [header, payload] = mangrove.asked[0].url.split('/').at(-1)!.split('.')
    .slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<string, unknown>);
  assert.equal(header.kid, await publicKeyPem(key));
  assert.ok(!JSON.stringify(header).includes(key.d));
  assert.deepEqual(Object.keys(payload).sort(), ['action', 'iat', 'metadata', 'sub']);
  assert.equal(payload.sub, did);
  assert.equal(payload.action, 'identity');
});

test('a refused claim says what to do, or what Mangrove said', async () => {
  const key = await makeReviewKey();
  await assert.rejects(claimIdentity(key, did, answering(`The DID document of ${did} does not list the signing key zDn`, 400)),
    /doesn’t list Wayline’s key \(ending in \w{6}\) yet\. Add it on your Mangrove account page/);
  await assert.rejects(claimIdentity(key, did, answering('Identity claims are not enabled on this server', 400)),
    /It said: Identity claims are not enabled/);
  await assert.rejects(claimIdentity(key, did, { fetch: (async () => { throw new TypeError('offline'); }) as typeof fetch }), /couldn’t be reached/);
});
