import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { LayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { MapLayerState } from '../src/map-layers.ts';

let server: ViteDevServer;
let defaultLayers: MapLayerState;
let createMapOverlays: typeof import('../src/map-overlays.ts').createMapOverlays;

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  ({ defaultLayers } = await server.ssrLoadModule('/src/map-layers.ts') as typeof import('../src/map-layers.ts'));
  ({ createMapOverlays } = await server.ssrLoadModule('/src/map-overlays.ts') as typeof import('../src/map-overlays.ts'));
});
after(() => server.close());

/** Just enough of a map to see which layers there are, in which order, and which of them show. */
function fakeMap() {
  const layers = [
    { id: 'background', type: 'background' },
    { id: 'water', type: 'fill', source: 'basemap', 'source-layer': 'water' },
    { id: 'roads', type: 'line', source: 'basemap', 'source-layer': 'roads' },
    { id: 'route', type: 'line', source: 'route' },
    { id: 'names', type: 'symbol', source: 'basemap', 'source-layer': 'places', layout: { 'text-field': 'name' } },
  ] as LayerSpecification[];
  const sources = new Map<string, object>();
  const find = (id: string) => layers.find((layer) => layer.id === id);
  const map = {
    style: {}, on() {}, isStyleLoaded: () => true, getStyle: () => ({ layers }), getLayer: find,
    addLayer(layer: LayerSpecification, before?: string) {
      const at = layers.findIndex(({ id }) => id === before);
      layers.splice(at < 0 ? layers.length : at, 0, { ...layer });
    },
    removeLayer(id: string) { layers.splice(layers.findIndex((layer) => layer.id === id), 1); },
    getSource: (id: string) => sources.get(id), addSource: (id: string, source: object) => sources.set(id, source),
    removeSource: (id: string) => sources.delete(id),
    getPaintProperty: () => undefined, setPaintProperty() {}, getProjection: () => undefined, setProjection() {},
    getLayoutProperty: (id: string, name: string) => (find(id) as any)?.layout?.[name],
    setLayoutProperty(id: string, name: string, value: unknown) { const layer = find(id) as any; layer.layout = { ...layer.layout, [name]: value }; },
  };
  const overlays = createMapOverlays(map as unknown as MapLibreMap, () => 'light');
  return {
    show: (state: Partial<MapLayerState>) => overlays.set({ ...defaultLayers, ...state }),
    shown: () => layers.filter((layer) => layer.layout?.visibility !== 'none').map(({ id }) => id),
  };
}

const lines = ['wayline-layer-transit-casing', 'wayline-layer-transit-rail', 'wayline-layer-transit-metro', 'wayline-layer-biking'];

test('transit and biking lines draw over the satellite pictures, whichever is turned on first', () => {
  const map = fakeMap();
  const overSatellite = () => {
    const shown = map.shown();
    assert.deepEqual(shown.slice(0, 2), ['background', 'wayline-layer-satellite']);
    assert.deepEqual(shown.slice(2, -2).sort(), [...lines].sort());
    assert.deepEqual(shown.slice(-2), ['route', 'names']);
  };
  map.show({ transit: true, biking: true });
  map.show({ transit: true, biking: true, type: 'satellite' });
  overSatellite();
  map.show({ type: 'satellite' });
  map.show({ transit: true, biking: true, type: 'satellite' });
  overSatellite();
  map.show({});
  assert.deepEqual(map.shown(), ['background', 'water', 'roads', 'route', 'names']);
});

test('transit lines start at a city’s own zoom, not where they would cover its name', async () => {
  const { overlay } = await server.ssrLoadModule('/src/map-overlay-style.ts') as typeof import('../src/map-overlay-style.ts');
  for (const { spec } of overlay('transit', 'light')!.layers) assert.equal(spec.minzoom, 10, spec.id);
});

test('plain railways stay quiet in the transit layer: no white casing, and yards only close in', async () => {
  const { overlay } = await server.ssrLoadModule('/src/map-overlay-style.ts') as typeof import('../src/map-overlay-style.ts');
  const { featureFilter } = await import('@maplibre/maplibre-gl-style-spec');
  for (const theme of ['light', 'dark'] as const) {
    const layers = overlay('transit', theme)!.layers.map(({ spec }) => spec as { id: string; filter: never });
    const draws = (id: string, zoom: number, properties: Record<string, string>) => featureFilter(
      layers.find((layer) => layer.id.endsWith(id))!.filter, 'layers[0].filter').filter({ zoom }, { type: 2, properties });
    const main = { kind: 'rail', kind_detail: 'rail' }, yard = { ...main, service: 'yard' };
    const tram = { kind: 'rail', kind_detail: 'tram' };
    assert.ok(draws('transit-rail', 12, main) && !draws('transit-casing', 12, main));
    assert.ok(!draws('transit-rail', 12, yard) && draws('transit-rail', 14, yard));
    assert.ok(draws('transit-casing', 12, tram) && draws('transit-metro', 12, tram));
  }
});
