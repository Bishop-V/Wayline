import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// Account settings whose code doesn't arrive, as without a connection: the panel says so and offers to try again.

let server: ViteDevServer;
let win: Window;
let arrives = false;
/** Waits for the panel to get there, however busy the machine is. */
async function until(done: () => unknown) {
  for (let tries = 0; tries < 600 && !done(); tries++) await new Promise((resolve) => setTimeout(resolve, 50));
}

before(async () => {
  win = new Window({ url: 'https://wayline.test/wayline/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'history', 'localStorage', 'sessionStorage', 'BroadcastChannel', 'HTMLElement',
    'Element', 'Node', 'Event', 'SVGElement', 'FormData', 'Image', 'getComputedStyle', 'requestAnimationFrame']) {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  }
  globalThis.fetch = (async (input: RequestInfo | URL) => String(input).includes('/api/account/me')
    ? new Response(JSON.stringify({ account: { id: 3, username: 'tester', hasPassword: true, osm: null, picture: 'letter' } }),
      { headers: { 'Content-Type': 'application/json', 'X-Wayline-Accounts': '1' } })
    : new Response('', { status: 404 })) as typeof fetch;
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'silent',
    server: { middlewareMode: true },
    plugins: [{
      name: 'settings-go-missing',
      enforce: 'pre',
      load(id) {
        if (!arrives && id.endsWith('/src/account-settings.ts')) throw new TypeError('Failed to fetch dynamically imported module');
      },
    }],
  });
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

test('settings that didn’t load take “Loading…” away and load on a second try', async () => {
  const { setupAccount } = await server.ssrLoadModule('/src/account.ts') as typeof import('../src/account.ts');
  document.body.innerHTML = '<button id="top"></button><dialog><h2 id="account-title"></h2><button class="account-back"></button>'
    + '<div class="account-body"></div><p class="account-status"></p></dialog>';
  const dialog = document.querySelector('dialog')!;
  const { toggle } = setupAccount(dialog, document.querySelector<HTMLButtonElement>('#top')!);
  await until(() => !document.querySelector<HTMLElement>('#top')!.hidden && document.querySelector('#top')!.classList.contains('signed-in'));
  toggle();
  dialog.querySelector<HTMLButtonElement>('.account-manage')!.click();
  await until(() => dialog.querySelector('.account-status')!.textContent);
  const body = dialog.querySelector('.account-body')!;
  const status = dialog.querySelector('.account-status')!;
  assert.equal(status.textContent, 'Account settings didn’t load. Check your connection and try again.');
  assert.equal(body.textContent, 'Try again');
  arrives = true;
  body.querySelector('button')!.click();
  await until(() => body.querySelector('.account-settings-section'));
  assert.equal(status.textContent, '');
  assert.ok(body.querySelector('.account-settings-section'), body.textContent ?? '');
});
