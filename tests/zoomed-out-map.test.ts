import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import type { LayerSpecification } from 'maplibre-gl';

// The zoomed-out map: highways between towns from the main roads archive, and town names without a dot.
let servers: ViteDevServer[] = [];
let withArchive: typeof import('../src/map-style.ts');
let without: typeof import('../src/map-style.ts');

async function load(mainRoads: string | null) {
  const server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
    define: { 'import.meta.env.WAYLINE_MAIN_ROADS': JSON.stringify(mainRoads) },
  });
  servers.push(server);
  return server.ssrLoadModule('/src/map-style.ts') as Promise<typeof import('../src/map-style.ts')>;
}

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  withArchive = await load('main-roads.pmtiles?v=1');
  without = await load(null);
});
after(() => Promise.all(servers.map((server) => server.close())));

const byId = (layers: LayerSpecification[], id: string) => layers.find((layer) => layer.id === id);

test('city and town names draw centred, with no dot', () => {
  for (const module of [withArchive, without]) {
    const locality = byId(module.mapStyle('light').layers, 'places_locality');
    assert.equal(locality?.type, 'symbol');
    if (locality?.type !== 'symbol') return;
    assert.equal(locality.layout?.['icon-image'], undefined);
    assert.deepEqual(locality.layout?.['text-variable-anchor'], ['center']);
    assert.equal(locality.layout?.['text-radial-offset'], undefined);
  }
});

test('with the main roads archive, highways draw from it zoomed out and from the basemap closer in', () => {
  for (const theme of ['light', 'dark'] as const) {
    const style = withArchive.mapStyle(theme);
    assert.deepEqual(validateStyleMin(style).map(({ message }) => message), []);
    const source = style.sources[withArchive.mainRoadsSource];
    assert.equal(source?.type, 'vector');
    assert.ok(source?.type === 'vector' && source.url?.startsWith('pmtiles://') && source.url.includes('main-roads.pmtiles'));
    const handover = withArchive.overviewHighwayZoom;
    for (const id of ['roads_highway', 'roads_highway_casing_early', 'roads_major', 'roads_major_casing_early']) {
      const index = style.layers.findIndex((layer) => layer.id === id);
      const overview = style.layers[index - 1];
      assert.equal(overview?.id, id + '_overview', id + ' draws right after its zoomed-out copy');
      assert.ok('source' in overview && overview.source === withArchive.mainRoadsSource);
      assert.equal(overview.maxzoom, handover);
      assert.equal(overview.minzoom, 4, id + ' waits until past the world view');
      // Same look on both sides of the handover.
      assert.deepEqual(overview.paint, style.layers[index].paint);
      assert.equal(style.layers[index].minzoom, handover);
    }
    // No other basemap main road, bridge or tunnel draws over the archive's roads zoomed out.
    for (const layer of style.layers) {
      if (!/^roads_(?:(?:tunnels|bridges)_)?(?:major|highway)/.test(layer.id) || layer.id.endsWith('_overview')) continue;
      if (layer.type !== 'line') continue;
      assert.ok((layer.minzoom ?? 0) >= handover, layer.id + ' starts at ' + layer.minzoom);
    }
  }
});

test('without the archive, the basemap draws every road as before, and main-road bridges no longer wait for zoom 12', () => {
  const style = without.mapStyle('light');
  assert.equal(style.sources[without.mainRoadsSource], undefined);
  assert.ok(!style.layers.some((layer) => layer.id.endsWith('_overview')));
  assert.equal(byId(style.layers, 'roads_highway')?.minzoom, 4);
  assert.equal(byId(style.layers, 'roads_bridges_major')?.minzoom, without.overviewHighwayZoom);
});

test('the map reads the main roads archive up to the zoom the server stage writes', async () => {
  const source = await readFile(new URL('../server/crates/wayline-build/src/stages/main_roads.rs', import.meta.url), 'utf8');
  const maxZoom = source.match(/pub const MAX_ZOOM: u8 = (\d+);/);
  assert.ok(maxZoom);
  assert.equal(withArchive.mainRoadsMaxZoom, Number(maxZoom[1]));
});

test('at zoom 6 a shield gives way to every name, an island or a lake included', () => {
  // MapLibre places from the top of the stack first, so the layer under a name's layer yields to it.
  const stack = withArchive.mapStyle('light').layers.map((layer) => layer.id);
  assert.ok(stack.includes('roads_shields_province'));
  for (const name of ['earth_label_islands', 'water_label_lakes', 'places_locality', 'places_region']) {
    assert.ok(stack.indexOf('roads_shields_province') < stack.indexOf(name), name);
  }
  assert.ok(!without.mapStyle('light').layers.some((layer) => layer.id === 'roads_shields_province'));
});
