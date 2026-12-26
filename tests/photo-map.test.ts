import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let photoMap: typeof import('../src/photo-map.ts');

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/', width: 1200, height: 800 });
  for (const key of ['window', 'document', 'location', 'localStorage']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  photoMap = await server.ssrLoadModule('/src/photo-map.ts') as typeof photoMap;
});

after(async () => {
  await server?.close();
  await win.happyDOM.close();
});

test('photoMapStyle keeps only the basemap source and its layers for light and dark themes', () => {
  for (const theme of ['light', 'dark'] as const) {
    const style = photoMap.photoMapStyle(theme);
    assert.deepEqual(Object.keys(style.sources), ['basemap']);
    assert.ok(style.layers.length > 0);
    for (const layer of style.layers) {
      assert.ok(layer.type === 'background' || ('source' in layer && layer.source === 'basemap'),
        `unexpected layer ${layer.id} in photo map style`);
    }
  }
});

test('drawPhotoMap returns false when no 2D canvas context is available', async () => {
  const canvas = { getContext: () => null } as unknown as HTMLCanvasElement;
  assert.equal(await photoMap.drawPhotoMap(canvas, [0, 0], 'light'), false);
});
