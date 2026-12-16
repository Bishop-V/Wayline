import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let layers: typeof import('../src/map-layers.ts');

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  layers = await server.ssrLoadModule('/src/map-layers.ts') as typeof layers;
});
after(() => server.close());

test('saved layer choices keep only what this server can show', () => {
  const state = layers.readLayerState({ type: 'satellite', transit: true, traffic: true, labels: false, junk: 1 });
  assert.equal(state.type, 'satellite');
  assert.equal(state.transit, true);
  // There is no free live traffic source, so it never comes back on.
  assert.equal(state.traffic, false);
  assert.equal(state.labels, false);
  assert.deepEqual(layers.readLayerState('nonsense'), layers.defaultLayers);
});

test('terrain and satellite switch each other off, as in Google Maps', () => {
  const satellite = layers.chooseType(layers.defaultLayers, 'satellite');
  const terrain = layers.toggleDetail(satellite, 'terrain');
  assert.equal(terrain.type, 'default');
  assert.equal(terrain.terrain, true);
  assert.equal(layers.chooseType(terrain, 'satellite').terrain, false);
});

test('the Layers button picture uses the tile under the map centre anywhere in the world', () => {
  for (const point of [[-123.12, 49.28], [139.69, 35.68], [-58.38, -34.6], [18.42, -33.92]] as [number, number][]) {
    const tile = layers.tileAt(point, 10);
    assert.ok(tile.x >= 0 && tile.x < 1024 && tile.y >= 0 && tile.y < 1024);
  }
  assert.match(layers.satellitePreview([139.69, 35.68], 12) ?? '', /^https:\/\//);
});

test('air quality samples cover the whole view, wherever it is', () => {
  const grid = layers.sampleGrid([2.2, 48.8, 2.5, 48.95], 3, 2);
  assert.equal(grid.length, 6);
  for (const [lon, lat] of grid) assert.ok(lon > 2.2 && lon < 2.5 && lat > 48.8 && lat < 48.95);
  assert.equal(layers.aqiBand(42).label, 'Good');
  assert.equal(layers.aqiBand(35, 'european').label, 'Fair');
});

test('air quality asks this site\'s server and picks European AQI in Europe, US AQI elsewhere', async () => {
  const originalFetch = globalThis.fetch;
  const asked: URL[] = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    asked.push(url);
    assert.equal(url.pathname, '/api/wayline/v1/air-quality');
    assert.equal(url.searchParams.get('lat'), '48.860,51.050,35.680');
    assert.equal(url.searchParams.get('lon'), '2.350,-114.070,139.690');
    const reading = { european_aqi: 35, us_aqi: 75 };
    return new Response(JSON.stringify({
      source: { server: 'maps.example.org', name: 'Example' },
      provider: { name: 'Open-Meteo', url: 'https://open-meteo.com/', licence: 'CC-BY-4.0' },
      readings: [{ lat: 48.85, lon: 2.35, ...reading }, { lat: 51.05, lon: -114.05, ...reading }, { lat: 35.7, lon: 139.7, ...reading }],
    }), { headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const readings = await layers.airQualityAt([[2.35, 48.86], [-114.07, 51.05], [139.69, 35.68]], undefined, 'https://maps.example.org/');
    assert.equal(asked.length, 1);
    assert.deepEqual(readings, [
      { point: [2.35, 48.86], aqi: 35, scale: 'european' },
      { point: [-114.07, 51.05], aqi: 75, scale: 'us' },
      { point: [139.69, 35.68], aqi: 75, scale: 'us' },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('air quality goes to the provider when this site has no Wayline server yet', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/api/wayline/')) return new Response('Not found', { status: 404 });
    assert.equal(url.searchParams.get('current'), 'european_aqi,us_aqi');
    return new Response(JSON.stringify([
      { current: { european_aqi: 35, us_aqi: 75 } },
      { current: { european_aqi: 35, us_aqi: null } },
    ]), { headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const readings = await layers.airQualityAt([[2.35, 48.86], [-123.12, 49.28]], undefined, 'https://maps.example.org/');
    assert.deepEqual(readings, [{ point: [2.35, 48.86], aqi: 35, scale: 'european' }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('air quality legend scale follows the map centre in Paris and Vancouver', () => {
  assert.equal(layers.aqiScaleAt([2.35, 48.86]), 'european');
  assert.equal(layers.aqiScaleAt([-123.12, 49.28]), 'us');
});

test('travel time asks Valhalla for one area around the chosen place', () => {
  const request = layers.isochroneRequest([-0.1276, 51.5072], 'WALK', 15);
  assert.equal(request.costing, 'pedestrian');
  assert.deepEqual(request.contours, [{ time: 15 }]);
  assert.deepEqual(request.locations, [{ lon: -0.1276, lat: 51.5072 }]);
  assert.equal(layers.isochroneRequest([0, 0], 'CAR', 30).costing, 'auto');
});

test('the street-level layer is called Street photos, and an old saved choice carries over', () => {
  const choice = layers.detailChoices.find((detail) => detail.id === 'streetPhotos');
  assert.equal(choice?.label, 'Street photos');
  for (const detail of layers.detailChoices) assert.doesNotMatch(detail.label, /street ?view/i);
  const old = layers.readLayerState({ streetView: true });
  assert.equal(old.streetPhotos, choice?.available);
});
