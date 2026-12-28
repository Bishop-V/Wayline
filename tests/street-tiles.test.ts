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

test('street tiles come from the server, with its version in their address', async () => {
  const asked: string[] = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    return new Response(String(url).endsWith('tiles.json') ? '{"version":"abc"}' : 'tile');
  };
  const { serveStreetTiles } = await server.ssrLoadModule('/src/street-tiles.ts') as StreetTiles;
  const { config } = await import('maplibre-gl');
  serveStreetTiles();
  const { data } = await config.REGISTERED_PROTOCOLS.streets({ url: 'streets://10354/22427' }, new AbortController());
  assert.equal(new TextDecoder().decode(data as ArrayBuffer), 'tile');
  assert.match(asked[1], /\/maps\/streets\/16\/10354\/22427\.pbf\?v=abc$/);
});

test('a street tile worked out on the device takes every basemap tile whose streets reach it', async () => {
  const { streetSources } = await server.ssrLoadModule('/src/device-streets.ts') as typeof import('../src/device-streets.ts');
  // It lies in the north-west quarter of its basemap tile, so streets reach it from the tiles north and west too.
  const { tiles, bounds: [west, south, east, north] } = streetSources(10354, 22426);
  assert.deepEqual(tiles, [[5176, 11212], [5176, 11213], [5177, 11212], [5177, 11213]]);
  // 60 metres around it at the least.
  const [width, height] = [360 / 65536, 0.0036];
  assert.ok(east - west > width + 2 * 60 / 73_000 && north - south > height + 2 * 60 / 111_000);
});
