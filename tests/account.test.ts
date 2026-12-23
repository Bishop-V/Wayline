import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// The account panel and its requests, against a fake accounts service. Nothing here changes behaviour; it pins it.

let server: ViteDevServer;
let win: Window;
let api: typeof import('../src/account-api.ts');
let panel: typeof import('../src/account.ts');
let originalFetch: typeof globalThis.fetch;

type Sent = { path: string; method: string; body: string };
const fake = {
  accounts: true,
  online: true,
  signedIn: null as null | Record<string, unknown>,
  sent: [] as Sent[],
};
const password = 'correct horse battery';
const account = (username: string) => ({ id: 3, username, hasPassword: true, osm: null, createdAt: '2026-12-01T00:00:00Z', picture: 'letter' });

async function answer(path: string, method: string, body: string): Promise<Response> {
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
    status, headers: { 'Content-Type': 'application/json', 'X-Wayline-Accounts': '1' },
  });
  if (!fake.accounts) return new Response('Not found', { status: 404 });
  const values = body ? JSON.parse(body) as Record<string, string> : {};
  if (path === 'me') return json({ account: fake.signedIn });
  if (path === 'sign-in') {
    if (values.password !== password) return json({ error: 'That username and password don’t match.' }, 401);
    fake.signedIn = account(values.username);
    return json({ account: fake.signedIn });
  }
  if (path === 'register') {
    if (values.username === 'taken') return json({ error: 'That username is taken.' }, 409);
    fake.signedIn = account(values.username);
    return json({ account: fake.signedIn });
  }
  if (path === 'sign-out') {
    fake.signedIn = null;
    return json({ account: null });
  }
  return json({ error: 'Not here' }, 404);
}

before(async () => {
  win = new Window({ url: 'https://wayline.test/wayline/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage', 'sessionStorage', 'BroadcastChannel', 'HTMLElement',
    'Element', 'Node', 'Event', 'SVGElement', 'FormData', 'Image', 'getComputedStyle', 'requestAnimationFrame']) {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  }
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const address = new URL(String(input instanceof Request ? input.url : input));
    const marker = '/api/account/';
    if (!address.pathname.includes(marker)) return new Response('', { status: 404 });
    if (!fake.online) throw new TypeError('Failed to fetch');
    const path = address.pathname.slice(address.pathname.indexOf(marker) + marker.length);
    const body = typeof init.body === 'string' ? init.body : '';
    fake.sent.push({ path: address.pathname + address.search, method: init.method ?? 'GET', body });
    return await answer(path, init.method ?? 'GET', body);
  }) as typeof fetch;
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  api = await server.ssrLoadModule('/src/account-api.ts') as typeof api;
  panel = await server.ssrLoadModule('/src/account.ts') as typeof panel;
});

after(async () => {
  globalThis.fetch = originalFetch;
  await server?.close();
  await win?.happyDOM.close();
});

beforeEach(() => {
  fake.accounts = true;
  fake.online = true;
  fake.signedIn = null;
  fake.sent = [];
  win.localStorage.clear();
  win.sessionStorage.clear();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function mount() {
  const doc = win.document;
  doc.body.innerHTML = `<div id="app"></div><button id="account-button" hidden></button>
    <dialog id="account" class="account"><div class="dialog-head"><button type="button" class="account-back" hidden></button>
    <h2 id="account-title">Account</h2></div><div class="account-body"></div><p class="account-status" role="status"></p></dialog>`;
  const dialog = doc.getElementById('account') as unknown as HTMLDialogElement;
  const topButton = doc.getElementById('account-button') as unknown as HTMLButtonElement;
  const open = panel.setupAccount(dialog, topButton);
  const body = dialog.querySelector('.account-body')!;
  const status = dialog.querySelector('.account-status')!;
  return { dialog, topButton, open, body, status };
}

function fill(form: Element, values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) {
    (form.querySelector(`input[name="${name}"]`) as HTMLInputElement).value = value;
  }
  form.dispatchEvent(new win.Event('submit', { cancelable: true, bubbles: true }) as unknown as Event);
}

test('requests: signed out, accounts switched off and a lost connection', async () => {
  assert.equal(await api.currentAccount(), null);
  fake.accounts = false;
  assert.equal(await api.currentAccount(), undefined);
  fake.accounts = true;
  fake.online = false;
  assert.equal(await api.currentAccount(), undefined);
  await assert.rejects(api.signInWithPassword('ash', password), (error: unknown) =>
    error instanceof api.AccountError && error.status === 0 && /could not be reached/.test(error.message));
});

test('requests: a wrong password is refused with the server’s words', async () => {
  await assert.rejects(api.signInWithPassword('ash', 'wrong password'), (error: unknown) =>
    error instanceof api.AccountError && error.status === 401 && error.message === 'That username and password don’t match.');
});

test('requests: a change is a POST of JSON, and accounts going away says so', async () => {
  await api.signInWithPassword('ash', password);
  const sent = fake.sent.at(-1)!;
  assert.equal(sent.method, 'POST');
  assert.equal(sent.path, '/api/account/sign-in');
  assert.deepEqual(JSON.parse(sent.body), { username: 'ash', password });
  fake.accounts = false;
  await assert.rejects(api.signOutOfAccount(), (error: unknown) => error instanceof api.AccountError && error.status === 404);
});

test('panel: signed out shows Sign in, and signing in shows the account menu', async () => {
  const { topButton, open, body, dialog } = mount();
  await settle();
  assert.equal(topButton.hidden, false);
  assert.equal(topButton.getAttribute('aria-label'), 'Sign in');
  open();
  await settle();
  assert.equal(dialog.open, true);
  const form = body.querySelector('form.account-form')!;
  assert.ok(form.querySelector('input[name="current"][type="password"][autocomplete="current-password"]'));
  fill(form, { username: 'ash', current: password });
  await settle();
  assert.equal(topButton.getAttribute('aria-label'), 'Account: ash');
  assert.equal(body.querySelector('.account-card-handle')?.textContent, '@ash');
  assert.ok(body.querySelector('.account-manage'));
});

test('panel: a password never reaches the page address or storage', async () => {
  const { open, body } = mount();
  await settle();
  open();
  await settle();
  fill(body.querySelector('form.account-form')!, { username: 'ash', current: password });
  await settle();
  assert.ok(!win.location.href.includes('horse'));
  for (const store of [win.localStorage, win.sessionStorage]) {
    for (let index = 0; index < store.length; index++) {
      assert.ok(!store.getItem(store.key(index)!)!.includes('horse'), `password in storage under ${store.key(index)}`);
    }
  }
  for (const sent of fake.sent) assert.ok(!sent.path.includes('horse'), 'password in a request address');
});

test('panel: a wrong password shows the server’s words and lets the form be used again', async () => {
  const { open, body, status } = mount();
  await settle();
  open();
  await settle();
  const form = body.querySelector('form.account-form') as HTMLFormElement;
  fill(form, { username: 'ash', current: 'wrong password' });
  await settle();
  assert.equal(status.textContent, 'That username and password don’t match.');
  assert.equal(form.inert, false);
  assert.equal(fake.signedIn, null);
});

test('panel: creating an account that is taken says so', async () => {
  const { open, body, status } = mount();
  await settle();
  open();
  await settle();
  [...body.querySelectorAll('button')].find((node) => node.textContent === 'Create an account')!.click();
  const form = body.querySelector('form.account-form')!;
  assert.ok(form.querySelector('input[name="password"][autocomplete="new-password"]'));
  fill(form, { username: 'taken', password });
  await settle();
  assert.equal(status.textContent, 'That username is taken.');
  fill(form, { username: 'fresh', password });
  await settle();
  assert.equal(body.querySelector('.account-card-handle')?.textContent, '@fresh');
});

test('panel: with accounts switched off, the account button stays hidden', async () => {
  fake.accounts = false;
  const { topButton } = mount();
  await settle();
  assert.equal(topButton.hidden, true);
});

test('panel: a lost connection says so', async () => {
  const { open, body, status } = mount();
  await settle();
  open();
  await settle();
  fake.online = false;
  fill(body.querySelector('form.account-form')!, { username: 'ash', current: password });
  await settle();
  assert.equal(status.textContent, 'Wayline could not be reached. Check your connection.');
});

test('panel: signing out closes the menu and shows Sign in again', async () => {
  fake.signedIn = account('ash');
  const { topButton, open, body, dialog } = mount();
  await settle();
  assert.equal(topButton.getAttribute('aria-label'), 'Account: ash');
  open();
  await settle();
  [...body.querySelectorAll('button')].find((node) => node.textContent?.trim() === 'Sign out')!.click();
  await settle();
  assert.equal(fake.signedIn, null);
  assert.equal(dialog.open, false);
  assert.equal(topButton.getAttribute('aria-label'), 'Sign in');
  assert.ok(fake.sent.some((sent) => sent.path === '/api/account/sign-out' && sent.method === 'POST'));
});
