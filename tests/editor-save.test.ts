import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let api: typeof import('../src/osm-api.ts');
let requests = 0;

function install(target: Record<string, unknown>) {
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage', 'sessionStorage']) {
    if (target[key] !== undefined) Object.defineProperty(globals, key, { value: target[key], configurable: true, writable: true });
  }
}

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/?osm=live' });
  install(win as unknown as Record<string, unknown>);
  (globalThis as Record<string, unknown>).fetch = async () => {
    requests++;
    return new Response('unexpected request');
  };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  api = await server.ssrLoadModule('/src/osm-api.ts') as typeof api;
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

test('the full map editor cannot upload edits to the live server', async () => {
  assert.equal(api.testServer, false);
  assert.throws(() => api.uploadEdits(() => '', 'test edit', false), /only save on the OpenStreetMap test server/i);
  assert.equal(requests, 0);
});
