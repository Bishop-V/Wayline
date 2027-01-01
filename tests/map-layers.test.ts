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

test('air quality readings stay far enough apart to differ, down to one up close', () => {
  assert.deepEqual(layers.airGrid([-130, 25, -60, 55], 1440, 900), { columns: 7, rows: 5 });
  // About 45 by 28 km around Paris, then a few streets.
  assert.deepEqual(layers.airGrid([2.05, 48.73, 2.66, 48.98], 1440, 900), { columns: 2, rows: 1 });
  assert.deepEqual(layers.airGrid([2.34, 48.85, 2.36, 48.86], 1440, 900), { columns: 1, rows: 1 });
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

test('air quality legend scale follows the map centre in Paris and Vancouver', async () => {
  assert.equal(await layers.aqiScaleAt([2.35, 48.86]), 'european');
  assert.equal(await layers.aqiScaleAt([-123.12, 49.28]), 'us');
});

test('travel time asks Valhalla for one area around the chosen place', () => {
  const request = layers.isochroneRequest([-0.1276, 51.5072], 'WALK', 15);
  assert.equal(request.costing, 'pedestrian');
  assert.deepEqual(request.contours, [{ time: 15 }]);
  assert.deepEqual(request.locations, [{ lon: -0.1276, lat: 51.5072 }]);
  assert.equal(layers.isochroneRequest([0, 0], 'CAR', 30).costing, 'auto');
});

test('fetchTravelTimeArea asks the Wayline API first, falls back on 404/unreachable, and surfaces outside-coverage', async () => {
  const seen: string[] = [];
  const feature = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [] }, properties: { contour: 15 } };
  const area = await layers.fetchTravelTimeArea([-0.1276, 51.5072], 'WALK', 15, undefined, async (input) => {
    seen.push(String(input));
    return Response.json({
      type: 'FeatureCollection',
      source: { server: 'maps.example.org', name: 'Example' },
      providers: [],
      features: [feature],
    });
  });
  assert.equal(seen.length, 1);
  assert.match(seen[0], /\/api\/wayline\/v1\/isochrones$/);
  assert.equal(area.features.length, 1);

  const fallbackSeen: string[] = [];
  const fallback = await layers.fetchTravelTimeArea([-0.1276, 51.5072], 'CAR', 30, undefined, async (input) => {
    const url = String(input);
    fallbackSeen.push(url);
    if (url.endsWith('/api/wayline/v1/isochrones')) {
      return Response.json(
        { type: '/api/wayline/v1/problems/module-disabled', title: 'Off', status: 404 },
        { status: 404 },
      );
    }
    return Response.json({ type: 'FeatureCollection', features: [feature] });
  });
  assert.equal(fallbackSeen.length, 2);
  assert.match(fallbackSeen[0], /\/api\/wayline\/v1\/isochrones$/);
  assert.match(fallbackSeen[1], /\/api\/valhalla\/isochrone$/);
  assert.equal(fallback.features.length, 1);

  const outsideSeen: string[] = [];
  await assert.rejects(
    layers.fetchTravelTimeArea([0, 0], 'WALK', 15, undefined, async (input) => {
      outsideSeen.push(String(input));
      return Response.json(
        { type: '/api/wayline/v1/problems/outside-coverage', title: 'Outside', status: 422 },
        { status: 422 },
      );
    }),
    (error: unknown) => error instanceof Error && error.message === 'outside',
  );
  assert.equal(outsideSeen.length, 1);
});

test('the street-level layer is called Street photos, and an old saved choice carries over', () => {
  const choice = layers.detailChoices.find((detail) => detail.id === 'streetPhotos');
  assert.equal(choice?.label, 'Street photos');
  for (const detail of layers.detailChoices) assert.doesNotMatch(detail.label, /street ?view/i);
  const old = layers.readLayerState({ streetView: true });
  assert.equal(old.streetPhotos, choice?.available);
});

test('regional transit legend only shows when transit is on inside coverage with configured lines', () => {
  assert.equal(layers.showRegionalTransitLegend(true, true, true), true);
  assert.equal(layers.showRegionalTransitLegend(true, true, false), false);
  assert.equal(layers.showRegionalTransitLegend(true, false, true), false);
  assert.equal(layers.showRegionalTransitLegend(false, true, true), false);
});

test('map details panel uses a compact 4-column grid and hides the quick row on narrow screens', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../src/map-layers.css', import.meta.url), 'utf8');
  assert.match(css, /\.layer-tile-grid\s*\{[^}]*grid-template-columns:\s*repeat\(4,/);
  assert.match(css, /@media\s*\(pointer:\s*coarse\),\s*\(max-width:\s*600px\)\s*\{[^}]*\.map-layer-quick\s*\{\s*display:\s*none;/);
  assert.match(css, /\.map-layer-quick\s*\{[^}]*max-width:\s*calc\(100vw/);
});
