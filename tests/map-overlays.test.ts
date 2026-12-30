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
function fakeMap(extraLayers: LayerSpecification[] = []) {
  const layers = [
    { id: 'background', type: 'background' },
    { id: 'water', type: 'fill', source: 'basemap', 'source-layer': 'water' },
    { id: 'roads', type: 'line', source: 'basemap', 'source-layer': 'roads' },
    { id: 'route', type: 'line', source: 'route' },
    { id: 'names', type: 'symbol', source: 'basemap', 'source-layer': 'places', layout: { 'text-field': 'name' } },
    ...extraLayers.map((layer) => ({ ...layer, ...(layer.layout ? { layout: { ...layer.layout } } : {}) })),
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

const lines = ['wayline-layer-transit-metro', 'wayline-layer-biking'];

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

test('bike parking micro-details show only when biking mode is enabled', () => {
  const bikeLayers = [
    { id: 'micro_bike_parking_area', type: 'fill', source: 'micro-details', layout: { visibility: 'none' } },
    { id: 'micro_bike_parking_area_edge', type: 'line', source: 'micro-details', layout: { visibility: 'none' } },
    { id: 'micro_bike_parking_line', type: 'line', source: 'micro-details', layout: { visibility: 'none' } },
    { id: 'micro_bike_parking', type: 'symbol', source: 'micro-details', layout: { visibility: 'none' } },
  ] as LayerSpecification[];
  const bikeIds = bikeLayers.map(({ id }) => id);
  const shownBike = (shown: string[]) => bikeIds.filter((id) => shown.includes(id));
  const map = fakeMap(bikeLayers);

  map.show({});
  assert.deepEqual(shownBike(map.shown()), []);

  map.show({ biking: true });
  assert.deepEqual(shownBike(map.shown()), bikeIds);

  map.show({ biking: false });
  assert.deepEqual(shownBike(map.shown()), []);

  map.show({ type: 'satellite', biking: false, labels: true });
  assert.deepEqual(shownBike(map.shown()), []);

  map.show({ type: 'satellite', biking: true, labels: true });
  assert.deepEqual(shownBike(map.shown()), ['micro_bike_parking']);

  map.show({ type: 'satellite', biking: true, labels: false });
  assert.deepEqual(shownBike(map.shown()), []);
});

test('transit lines start at a city’s own zoom, not where they would cover its name', async () => {
  const { overlay } = await server.ssrLoadModule('/src/map-overlay-style.ts') as typeof import('../src/map-overlay-style.ts');
  for (const { spec } of overlay('transit', 'light')!.layers) assert.equal(spec.minzoom, 10, spec.id);
});

test('the transit layer colours running metro and tram track only', async () => {
  const { overlay } = await server.ssrLoadModule('/src/map-overlay-style.ts') as typeof import('../src/map-overlay-style.ts');
  const { featureFilter } = await import('@maplibre/maplibre-gl-style-spec');
  for (const theme of ['light', 'dark'] as const) {
    for (const { spec } of overlay('transit', theme)!.layers) {
      const { filter } = featureFilter((spec as { filter: never }).filter, 'layers[0].filter');
      const draws = (properties: Record<string, string>) => filter({ zoom: 16 }, { type: 2, properties });
      assert.equal(draws({ kind: 'rail', kind_detail: 'tram' }), true, spec.id);
      assert.equal(draws({ kind: 'rail', kind_detail: 'light_rail', service: 'yard' }), false, spec.id);
      assert.equal(draws({ kind: 'rail', kind_detail: 'rail' }), false, spec.id);
    }
  }
});

test('toggling biking or transit does not rewrite basemap symbol paint properties or clone style repeatedly', () => {
  const layers = [
    { id: 'background', type: 'background' },
    { id: 'water', type: 'fill', source: 'basemap', 'source-layer': 'water' },
    { id: 'roads', type: 'line', source: 'basemap', 'source-layer': 'roads' },
    { id: 'names', type: 'symbol', source: 'basemap', 'source-layer': 'places', layout: { 'text-field': 'name' } },
  ] as LayerSpecification[];
  const sources = new Map<string, object>();
  const find = (id: string) => layers.find((layer) => layer.id === id);
  let styleCalls = 0;
  let paintWrites = 0;
  const map = {
    style: {}, on() {}, isStyleLoaded: () => true,
    getStyle: () => { styleCalls += 1; return { layers }; },
    getLayer: find,
    addLayer(layer: LayerSpecification, before?: string) {
      const at = layers.findIndex(({ id }) => id === before);
      layers.splice(at < 0 ? layers.length : at, 0, { ...layer });
    },
    removeLayer(id: string) { layers.splice(layers.findIndex((layer) => layer.id === id), 1); },
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, source: object) => sources.set(id, source),
    removeSource: (id: string) => sources.delete(id),
    getPaintProperty: () => undefined,
    setPaintProperty() { paintWrites += 1; },
    getProjection: () => undefined,
    setProjection() {},
    getLayoutProperty: (id: string, name: string) => (find(id) as any)?.layout?.[name],
    setLayoutProperty(id: string, name: string, value: unknown) {
      const layer = find(id) as any;
      layer.layout = { ...layer.layout, [name]: value };
    },
  };
  const overlays = createMapOverlays(map as unknown as MapLibreMap, () => 'light');
  overlays.set({ ...defaultLayers });
  const initialPaintWrites = paintWrites;
  styleCalls = 0;
  overlays.set({ ...defaultLayers, biking: true });
  overlays.set({ ...defaultLayers, biking: true, transit: true });
  assert.equal(paintWrites, initialPaintWrites);
  assert.equal(styleCalls, 2);
});
