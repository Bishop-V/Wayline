import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// OpenStreetMap keeps both names of a street in one tag: "8 Avenue SW;Stephen Avenue".
let server: ViteDevServer;
let details: typeof import('../src/osm-details.ts');

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  details = await server.ssrLoadModule('/src/osm-details.ts') as typeof details;
});
after(() => server?.close());

test('an address on a street with two names shows the first', () => {
  const fields = details.placeFieldsFromTags({
    name: 'Corner Cafe', 'addr:housenumber': '118', 'addr:street': '8 Avenue SW;Stephen Avenue', 'addr:city': 'Calgary',
  });
  assert.equal(fields.address, '118 8 Avenue SW, Calgary');
  assert.equal(fields.street, '8 Avenue SW');
});
