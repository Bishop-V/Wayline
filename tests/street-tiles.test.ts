import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';

type StreetTiles = typeof import('../src/street-tiles.ts');
type MapStyle = typeof import('../src/map-style.ts');
const realFetch = globalThis.fetch;
let server: ViteDevServer;

before(() => { (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/wayline/' }; });
beforeEach(async () => {
  // Each test is a page that has just opened, of a site built for a Wayline server.
  await server?.close();
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true }, define: { 'import.meta.env.WAYLINE_SERVER_DATA': 'true' },
  });
});
after(async () => { globalThis.fetch = realFetch; await server.close(); });

const answer = (status: number, body: string) => {
  const asked: string[] = [];
  globalThis.fetch = async (url) => { asked.push(String(url)); return new Response(body, { status }); };
  return asked;
};

test('the map draws the streets the server worked out, bridges over the ground and the lowest first', async () => {
  const { mapStyle } = await server.ssrLoadModule('/src/map-style.ts') as MapStyle;
  for (const theme of ['light', 'dark'] as const) {
    const style = mapStyle(theme);
    assert.deepEqual(validateStyleMin(style).map(({ message }) => message), []);
    const at = (id: string) => {
      const index = style.layers.findIndex((layer) => layer.id === id);
      assert.notEqual(index, -1, id);
      return index;
    };
    assert.ok(at('street_road') > at('roads_major'));
    assert.ok(at('street_sidewalk') > at('street_road'));
    assert.ok(at('street_bridge_0') > at('street_sidewalk') && at('street_bridge_1') > at('street_bridge_edge_0'));
    // The browser works nothing out: no source waits for its shapes.
    assert.deepEqual(Object.keys(style.sources).filter((id) => /corner|curb|clear/.test(id)), []);
  }
});

test('the phone apps keep drawing streets from the basemap alone', async () => {
  const { mapStyle } = await server.ssrLoadModule('/src/map-style.ts') as MapStyle;
  assert.ok(!('streets' in mapStyle('light', { webPins: false, lazyDetails: false }).sources));
});

test('a server without street tiles leaves the streets to the browser', async () => {
  for (const [status, body] of [[404, 'not found'], [200, '<!doctype html>']] as const) {
    const asked = answer(status, body);
    const { followStreetTiles, hasStreetTiles } = await server.ssrLoadModule('/src/street-tiles.ts') as StreetTiles;
    assert.ok(hasStreetTiles());
    await new Promise<void>((resolve) => { followStreetTiles(resolve); });
    assert.match(asked[0], /\/maps\/streets\/tiles\.json$/);
    assert.ok(!hasStreetTiles());
    const { mapStyle } = await server.ssrLoadModule('/src/map-style.ts') as MapStyle;
    const style = mapStyle('light');
    assert.ok(!('streets' in style.sources) && style.layers.some(({ id }) => id === 'street_corners'));
    server.moduleGraph.invalidateAll();
  }
});
