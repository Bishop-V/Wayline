import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let createPlaceHover: typeof import('../src/map-place-preview.ts').createPlaceHover;
let originalFetch: typeof globalThis.fetch;

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event']) {
    if ((win as unknown as Record<string, unknown>)[key] !== undefined) {
      Object.defineProperty(globals, key, {
        value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true,
      });
    }
  }
  originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('not found', { status: 404 });
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  const module = await server.ssrLoadModule('/src/map-place-preview.ts') as typeof import('../src/map-place-preview.ts');
  createPlaceHover = module.createPlaceHover;
});

after(async () => {
  globalThis.fetch = originalFetch;
  await server?.close();
  await win?.happyDOM.close();
});

test('the map hover preview shows an available price level and omits it when unavailable', async () => {
  const previewFor = async (priceLevel?: 1 | 2 | 3 | 4) => {
    const shell = document.createElement('main');
    const searchDock = document.createElement('div');
    shell.append(searchDock);
    document.body.append(shell);
    const preview = createPlaceHover({
      shell,
      searchDock,
      showDetails: () => {},
      directionsTo: () => {},
      saveButton: () => document.createElement('button'),
      openingHoursLabel: () => undefined,
    });
    const trigger = document.createElement('button');
    trigger.matches = (selector: string) => selector === ':hover';
    shell.append(trigger);
    const place = { id: 'pin:price-level', name: 'Cafe', point: [0, 0] as [number, number], kind: 'cafe', priceLevel };
    preview.show(place, trigger, trigger);
    await new Promise((resolve) => setTimeout(resolve, 220));
    const metadata = shell.querySelector('.map-preview-meta')?.textContent ?? '';
    preview.hide();
    return metadata;
  };

  assert.equal(await previewFor(3), 'Café · $$$');
  assert.equal(await previewFor(), 'Café');
});
