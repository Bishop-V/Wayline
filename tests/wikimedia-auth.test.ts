import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let auth: typeof import('../src/wikimedia-auth.ts');

before(async () => {
  // The module reads the page address when it loads.
  (globalThis as { document?: unknown }).document ??= { baseURI: 'https://maps.example.org/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  auth = await server.ssrLoadModule('/src/wikimedia-auth.ts') as typeof auth;
});
after(() => server.close());

const answer = (status: number, type?: string) => ({ status, headers: new Headers(type ? { 'Content-Type': type } : {}) });

test('the older sign-in route is tried only when the server could not have used the code', () => {
  // No server, a server without this site's Wikimedia app, or a proxy that couldn't reach it.
  assert.equal(auth.needsLegacyRoute(undefined), true);
  assert.equal(auth.needsLegacyRoute(answer(404, 'application/problem+json')), true);
  assert.equal(auth.needsLegacyRoute(answer(502, 'text/html')), true);
  assert.equal(auth.needsLegacyRoute(answer(503, 'text/html')), true);
  // A site without the server answers with the web app's own page.
  assert.equal(auth.needsLegacyRoute(answer(200, 'text/html')), true);
});

test('an answer from the server stands, even when it is an error', () => {
  assert.equal(auth.needsLegacyRoute(answer(200, 'application/json')), false);
  assert.equal(auth.needsLegacyRoute(answer(400, 'application/problem+json')), false);
  // The server may already have spent the one-time code.
  assert.equal(auth.needsLegacyRoute(answer(500, 'text/html')), false);
  assert.equal(auth.needsLegacyRoute(answer(504, 'text/html')), false);
});
