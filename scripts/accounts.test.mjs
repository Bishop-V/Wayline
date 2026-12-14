import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { createAccounts, hashPassword, openAccountStore, verifyPassword } from './accounts.mjs';

const settings = {
  database: ':memory:',
  osmWebsite: 'https://osm.example',
  osmApi: 'https://api.osm.example',
  osmClientId: 'client',
  secureCookies: false,
};
const osmUsers = new Map([['code-ada', { id: 101, display_name: 'Ada' }], ['code-bo', { id: 202, display_name: 'Bo' }]]);
const exchanges = [];

async function fakeOsm(url, init = {}) {
  if (url === settings.osmWebsite + '/oauth2/token') {
    const form = new URLSearchParams(String(init.body));
    exchanges.push(Object.fromEntries(form));
    const code = form.get('code');
    if (!osmUsers.has(code) || form.get('client_id') !== 'client') return new Response('{}', { status: 400 });
    return Response.json({ access_token: 'token-' + code });
  }
  if (url === settings.osmApi + '/api/0.6/user/details.json') {
    const code = String(init.headers.Authorization).replace('Bearer token-', '');
    return Response.json({ user: osmUsers.get(code) });
  }
  return new Response('', { status: 404 });
}

let server;
let origin;
before(async () => {
  const handler = createAccounts(await openAccountStore(':memory:'), settings, fakeOsm);
  server = createServer((request, response) => { void handler(request, response); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
});
after(() => server.close());

/** A browser with its own cookie jar. */
function browser() {
  let cookie = '';
  return async function call(path, body, headers = {}) {
    const response = await fetch(origin + '/api/account/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = response.headers.get('set-cookie');
    if (set) {
      assert.match(set, /HttpOnly/);
      assert.doesNotMatch(set, /Path=/);
      const value = set.split(';')[0];
      cookie = value.endsWith('=') ? '' : value;
    }
    return { status: response.status, body: await response.json(), header: response.headers.get('x-wayline-accounts') };
  };
}

const osm = (code, extra = {}) => ({
  code, verifier: 'verifier', redirectUri: 'https://maps.example/wayline/osm-login.html', server: settings.osmApi, ...extra,
});

test('passwords are hashed with a salt and checked', async () => {
  const hash = await hashPassword('correct horse battery');
  assert.match(hash, /^scrypt\$15\$8\$1\$/);
  assert.notEqual(hash, await hashPassword('correct horse battery'));
  assert.equal(await verifyPassword('correct horse battery', hash), true);
  assert.equal(await verifyPassword('wrong horse battery', hash), false);
  assert.equal(await verifyPassword('anything', 'not a hash'), false);
});

test('a Wayline account can be created, signed out of and signed back into', async () => {
  const call = browser();
  assert.deepEqual((await call('me')).body, { account: null });
  assert.equal((await call('register', { username: 'x', password: 'long enough password' })).status, 400);
  assert.equal((await call('register', { username: 'carmen', password: 'short' })).status, 400);
  const created = await call('register', { username: 'Carmen', password: 'long enough password' });
  assert.equal(created.status, 200);
  assert.equal(created.header, '1');
  assert.equal(created.body.account.username, 'Carmen');
  assert.equal(created.body.account.osm, null);
  assert.equal((await call('me')).body.account.username, 'Carmen');
  assert.equal((await browser()('register', { username: 'carmen', password: 'another long password' })).status, 409);
  await call('sign-out', {});
  assert.equal((await call('me')).body.account, null);
  assert.equal((await call('sign-in', { username: 'carmen', password: 'wrong password!!' })).status, 401);
  assert.equal((await call('sign-in', { username: 'nobody', password: 'long enough password' })).status, 401);
  const back = await call('sign-in', { username: 'CARMEN', password: 'long enough password' });
  assert.equal(back.status, 200);
  assert.equal(back.body.account.username, 'Carmen');
});

test('requests from other sites are refused', async () => {
  const call = browser();
  await call('register', { username: 'dana', password: 'long enough password' });
  const response = await fetch(origin + '/api/account/sign-out', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(response.status, 403);
  assert.equal((await call('sign-out', {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await call('me')).body.account.username, 'dana');
});

test('signing in with OpenStreetMap alone makes an OpenStreetMap-only account, which can become a full one', async () => {
  const call = browser();
  const first = await call('osm', osm('code-ada'));
  assert.equal(first.status, 200);
  assert.equal(first.body.token, 'token-code-ada');
  assert.deepEqual(first.body.user, { id: 101, name: 'Ada' });
  assert.equal(first.body.account.username, null);
  assert.deepEqual(first.body.account.osm, { id: 101, name: 'Ada' });
  assert.equal(exchanges.at(-1).redirect_uri, 'https://maps.example/wayline/osm-login.html');
  assert.equal(exchanges.at(-1).code_verifier, 'verifier');
  const id = first.body.account.id;

  // Signing in again on another device finds the same account.
  const other = browser();
  assert.equal((await other('osm', osm('code-ada'))).body.account.id, id);

  // An OpenStreetMap-only account can't drop its only way in.
  assert.equal((await call('osm/unlink', {})).status, 400);

  const ported = await call('credentials', { username: 'ada', password: 'long enough password' });
  assert.equal(ported.status, 200);
  assert.equal(ported.body.account.id, id);
  assert.equal(ported.body.account.username, 'ada');
  assert.deepEqual(ported.body.account.osm, { id: 101, name: 'Ada' });
  assert.equal((await call('credentials', { username: 'ada2', password: 'long enough password' })).status, 409);

  // Both ways in now reach the same account.
  const fresh = browser();
  assert.equal((await fresh('sign-in', { username: 'ada', password: 'long enough password' })).body.account.id, id);
  assert.equal((await browser()('osm', osm('code-ada'))).body.account.id, id);
});

test('a Wayline account can link OpenStreetMap, folding in an OpenStreetMap-only account', async () => {
  const osmOnly = browser();
  const before = await osmOnly('osm', osm('code-bo'));
  assert.equal(before.body.account.username, null);

  const call = browser();
  const { body } = await call('register', { username: 'bodhi', password: 'long enough password' });
  const linked = await call('osm', osm('code-bo', { link: true }));
  assert.equal(linked.status, 200);
  assert.equal(linked.body.linkError, undefined);
  assert.equal(linked.body.account.id, body.account.id);
  assert.deepEqual(linked.body.account.osm, { id: 202, name: 'Bo' });
  // The old OpenStreetMap-only account and its sessions are gone; OpenStreetMap now signs in to the full account.
  assert.equal((await osmOnly('me')).body.account, null);
  assert.equal((await browser()('osm', osm('code-bo'))).body.account.id, body.account.id);

  // An OpenStreetMap account already on a full account can't be taken by another.
  const thief = browser();
  await thief('register', { username: 'thief', password: 'long enough password' });
  const refused = await thief('osm', osm('code-bo', { link: true }));
  assert.equal(refused.status, 200);
  assert.match(refused.body.linkError, /another Wayline account/);
  assert.equal(refused.body.account.osm, null);

  // Signing in to OpenStreetMap for editing, without asking to link, leaves the account alone.
  const editing = await thief('osm', osm('code-ada'));
  assert.equal(editing.body.token, 'token-code-ada');
  assert.equal(editing.body.account.osm, null);

  const unlinked = await call('osm/unlink', {});
  assert.equal(unlinked.body.account.osm, null);
  assert.equal((await browser()('osm', osm('code-bo'))).body.account.username, null);
});

test('a sign-in on another OpenStreetMap server is left to the browser', async () => {
  const before = exchanges.length;
  const result = await browser()('osm', osm('code-ada', { server: 'https://master.apis.dev.openstreetmap.org' }));
  assert.equal(result.status, 400);
  assert.equal(result.body.fallback, true);
  assert.equal(exchanges.length, before);
  assert.equal((await browser()('osm', osm('bad-code'))).status, 502);
  assert.equal((await browser()('osm', osm('code-ada', { redirectUri: 'https://evil.example/steal' }))).status, 400);
});

test('changing the password signs out other devices, and accounts can be deleted', async () => {
  const laptop = browser();
  const phone = browser();
  await laptop('register', { username: 'erin', password: 'first long password' });
  await phone('sign-in', { username: 'erin', password: 'first long password' });
  assert.equal((await laptop('password', { current: 'wrong password!!', password: 'second long password' })).status, 403);
  assert.equal((await laptop('password', { current: 'first long password', password: 'second long password' })).status, 200);
  assert.equal((await phone('me')).body.account, null);
  assert.equal((await laptop('me')).body.account.username, 'erin');
  assert.equal((await laptop('delete', { password: 'first long password' })).status, 403);
  assert.equal((await laptop('delete', { password: 'second long password' })).status, 200);
  assert.equal((await laptop('me')).body.account, null);
  assert.equal((await phone('sign-in', { username: 'erin', password: 'second long password' })).status, 401);
});
