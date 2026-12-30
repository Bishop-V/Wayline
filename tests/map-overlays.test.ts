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
  const paint = new Map<string, Record<string, unknown>>();
  const attrs = new Set<string>();
  let sky: unknown;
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
    getPaintProperty: (id: string, name: string) => paint.get(id)?.[name],
    setPaintProperty(id: string, name: string, value: unknown) { paint.set(id, { ...paint.get(id), [name]: value }); },
    getProjection: () => undefined, setProjection() {},
    setSky(next?: unknown) { sky = next; },
    getContainer: () => ({ toggleAttribute(name: string, force?: boolean) { if (force) attrs.add(name); else attrs.delete(name); } }),
    setFilter(id: string, filter: unknown) { const layer = find(id) as any; if (layer) layer.filter = filter; },
    getLayoutProperty: (id: string, name: string) => (find(id) as any)?.layout?.[name],
    setLayoutProperty(id: string, name: string, value: unknown) { const layer = find(id) as any; layer.layout = { ...layer.layout, [name]: value }; },
  };
  const overlays = createMapOverlays(map as unknown as MapLibreMap, () => 'light');
  return {
    show: (state: Partial<MapLayerState>) => overlays.set({ ...defaultLayers, ...state }),
    setRailCoverage: (coverage?: Parameters<typeof overlays.setRailCoverage>[0]) => overlays.setRailCoverage(coverage),
    layerFilter: (id: string) => (find(id) as { filter?: unknown } | undefined)?.filter,
    layerLayout: (id: string, name: string) => (find(id) as any)?.layout?.[name],
    layerPaint: (id: string, name: string) => paint.get(id)?.[name],
    hasGlobeAttr: () => attrs.has('data-globe'),
    sky: () => sky,
    shown: () => layers.filter((layer) => layer.layout?.visibility !== 'none').map(({ id }) => id),
  };
}

const lines = ['wayline-layer-transit-metro', 'wayline-layer-biking', 'wayline-layer-biking-lanes'];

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

test('rail coverage masks the basemap transit fallback where mapped rail lines cover the network', () => {
  const map = fakeMap();
  const coverage = {
    type: 'Feature' as const,
    properties: {},
    geometry: {
      type: 'MultiPolygon' as const,
      coordinates: [[[[-114.2, 50.9], [-113.9, 50.9], [-113.9, 51.2], [-114.2, 51.2], [-114.2, 50.9]]]],
    },
  };
  map.show({ transit: true });
  const unfiltered = map.layerFilter('wayline-layer-transit-metro');
  map.setRailCoverage(coverage);
  assert.deepEqual(map.layerFilter('wayline-layer-transit-metro'), ['all', unfiltered, ['!', ['within', coverage]]]);
  map.setRailCoverage(undefined);
  assert.deepEqual(map.layerFilter('wayline-layer-transit-metro'), unfiltered);
});

test('globe mode sets dark space attribute, sky atmosphere, and map-aligned horizon labels', () => {
  const map = fakeMap([
    { id: 'places_country', type: 'symbol', source: 'basemap', 'source-layer': 'places', layout: { 'text-field': 'name' } },
    { id: 'water_label_ocean', type: 'symbol', source: 'basemap', 'source-layer': 'water', layout: { 'text-field': 'name' } },
  ] as LayerSpecification[]);
  map.show({ globe: true });
  assert.equal(map.hasGlobeAttr(), true);
  assert.ok(map.sky());
  assert.equal(map.layerLayout('places_country', 'text-pitch-alignment'), 'map');
  assert.equal(map.layerLayout('water_label_ocean', 'text-pitch-alignment'), 'map');
  map.show({ globe: false });
  assert.equal(map.hasGlobeAttr(), false);
  assert.equal(map.sky(), undefined);
  assert.equal(map.layerLayout('places_country', 'text-pitch-alignment'), 'auto');
});

test('satellite mode styles POI pin labels white with a dark halo and restores them on default', async () => {
  const { pinLayerIds } = await server.ssrLoadModule('/src/map-pin-layer.ts') as typeof import('../src/map-pin-layer.ts');
  const pinLayer = pinLayerIds[1];
  const map = fakeMap([
    { id: pinLayer, type: 'symbol', source: pinLayer, layout: { 'text-field': ['get', 'name'] } },
  ] as LayerSpecification[]);
  map.show({ type: 'satellite' });
  assert.equal(map.layerPaint(pinLayer, 'text-color'), '#ffffff');
  assert.equal(map.layerPaint(pinLayer, 'text-halo-color'), 'rgba(0, 0, 0, 0.85)');
  map.show({ type: 'default' });
  assert.equal(map.layerPaint(pinLayer, 'text-color'), undefined);
});

test('isOutsideCoverage flags zoomed-in views outside regional archives and ignores global or zoomed-out views', async () => {
  const { isOutsideCoverage } = await server.ssrLoadModule('/src/map-overlays.ts') as typeof import('../src/map-overlays.ts');
  const northAmerica = [-170, 14, -50, 84] as const;
  assert.equal(isOutsideCoverage([-0.1, 51.5], 8, northAmerica), true);
  assert.equal(isOutsideCoverage([-0.1, 51.5], 4, northAmerica), false);
  assert.equal(isOutsideCoverage([-114.07, 51.05], 12, northAmerica), false);
  assert.equal(isOutsideCoverage([-0.1, 51.5], 8, [-180, -85, 180, 85]), false);
});
