import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let osmLogo: typeof import('../src/osm-logo.ts');

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node']) {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  }
  server = await createServer({
    logLevel: 'silent',
    server: { middlewareMode: true },
    appType: 'custom',
  });
  osmLogo = await server.ssrLoadModule('/src/osm-logo.ts') as typeof import('../src/osm-logo.ts');
});

after(async () => {
  await server?.close();
  await win?.close();
});

test('osmButtonLogo builds a decorative 20px OpenStreetMap image', () => {
  const img = osmLogo.osmButtonLogo();
  assert.equal(img.tagName, 'IMG');
  assert.equal(img.className, 'osm-button-logo');
  assert.equal(img.alt, '');
  assert.equal(img.width, 20);
  assert.equal(img.height, 20);
  assert.ok(img.src.length > 0);
});

test('prepending osmButtonLogo keeps the logo before the button label', () => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'primary-button';
  button.textContent = 'Sign in with OpenStreetMap';
  button.prepend(osmLogo.osmButtonLogo());

  assert.equal(button.firstElementChild?.tagName, 'IMG');
  assert.equal(button.firstElementChild?.getAttribute('alt'), '');
  assert.equal(button.textContent, 'Sign in with OpenStreetMap');
});
