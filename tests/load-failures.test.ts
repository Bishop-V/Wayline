import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { browserPage } from './helpers/browser-page.ts';

// A part of the app that doesn't arrive, with a fake server answering for the page as it is now.

const page = browserPage();
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
let failures: typeof import('../src/stale-build.ts');
let reloads = 0;
let address: { hash: string };

const built = (name: string) => `<script type="module" crossorigin src="./assets/${name}.js"></script>`;
/** The site now serves this build's page, while the tab still runs the one in `tab`. */
function site(serving: string, tab = 'main-first') {
  document.head.innerHTML = built(tab);
  page.routes = [[/^GET \/wayline\//, () => new Response(built(serving))]];
}
const fail = async (message = 'Failed to fetch dynamically imported module: /assets/gone.js') => {
  failures.partFailed(new TypeError(message));
  await settle();
};
const line = () => document.querySelector('[data-stale]');

beforeEach(async () => {
  failures ??= await page.load('/src/stale-build.ts');
  reloads = 0;
  address = { hash: '#q=cafe' };
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: Object.assign(address, { pathname: '/wayline/', search: '', href: 'http://127.0.0.1/wayline/#q=cafe', reload: () => { reloads++; } }),
  });
  Object.defineProperty(globalThis, 'history', { configurable: true, value: { state: null, replaceState() {} } });
  sessionStorage.clear();
  localStorage.clear();
  document.head.replaceChildren();
});

test('a page from before an update reloads by itself', async () => {
  site('main-second');
  await fail();
  assert.equal(reloads, 1);
  assert.equal(line(), null);
});

test('it never reloads twice away from the same build', async () => {
  site('main-second');
  await fail();
  await fail();
  assert.equal(reloads, 1);
  assert.equal(line()?.querySelector('p')?.textContent, 'Wayline has been updated.');
  line()!.querySelector('button')!.click();
  assert.equal(reloads, 2, 'the person can still ask for it');
  // Two builds served side by side don't send the tab round in circles either.
  site('main-first', 'main-second');
  await fail();
  assert.equal(reloads, 3, 'one reload away from the second build');
  site('main-second');
  await fail();
  assert.equal(reloads, 3);
});

test('without a connection nothing reloads', async () => {
  document.head.innerHTML = built('main-first');
  page.routes = [[/./, () => { throw new TypeError('Failed to fetch'); }]];
  await fail();
  assert.equal(reloads, 0);
  assert.equal(line(), null);
});

test('nothing reloads while the page is current', async () => {
  site('main-first');
  await fail();
  assert.equal(reloads, 0);
  assert.equal(line(), null);
});

test('text someone has written is kept, and a line offers the reload', async () => {
  for (const html of [
    '<textarea></textarea>',
    '<form><input name="username"></form>',
  ]) {
    document.body.innerHTML = html;
    const field = document.querySelector<HTMLInputElement>('textarea, input')!;
    field.value = 'A lovely little place';
    sessionStorage.clear();
    site('main-second');
    await fail();
    assert.equal(reloads, 0, html);
    assert.ok(line(), html);
    assert.equal(field.value, 'A lovely little place');
  }
});

test('typing, editing, reviewing and guidance put the reload off', async () => {
  for (const [html, focus] of [
    ['<input type="search">', 'input'],
    ['<div class="editor"></div>', ''],
    ['<form class="detail-review-form"></form>', ''],
  ]) {
    document.body.innerHTML = html;
    if (focus) document.querySelector<HTMLElement>(focus)!.focus();
    sessionStorage.clear();
    site('main-second');
    await fail();
    assert.equal(reloads, 0, html);
    assert.ok(line(), html);
  }
  document.body.replaceChildren();
  document.documentElement.classList.add('navigating');
  site('main-second');
  await fail();
  assert.equal(reloads, 0, 'guided on a route');
  document.documentElement.classList.remove('navigating');
});

test('the trip boxes, which the address brings back, don’t stop a reload', async () => {
  document.body.innerHTML = '<form id="route-form"><input id="route-from"></form>';
  document.querySelector('input')!.value = 'Main station';
  site('main-second');
  await fail();
  assert.equal(reloads, 1);
});

test('a stylesheet that didn’t arrive is asked for again on a retry', async () => {
  site('main-first');
  document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" href="/assets/settings.css">');
  const failed = document.querySelector('link')!;
  await fail('Unable to preload CSS for /assets/settings.css');
  window.dispatchEvent(new window.Event('wayline:retry'));
  const links = document.querySelectorAll('link[href="/assets/settings.css"]');
  assert.equal(links.length, 1);
  assert.notEqual(links[0], failed);
});
