import { createExpression, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// The rail lines file was renamed; servers whose data was built before still have the old name.
let server: ViteDevServer;
let win: Window;
let rail: typeof import('../src/rail-lines.ts');
let railLayout: typeof import('../src/rail-line-layout.ts');

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  Object.defineProperty(globalThis, 'location', { value: win.location, configurable: true, writable: true });
  for (const [key, value] of [['window', win], ['document', win.document]] as const) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  rail = await server.ssrLoadModule('/src/rail-lines.ts') as typeof rail;
  railLayout = await server.ssrLoadModule('/src/rail-line-layout.ts') as typeof railLayout;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

const lines = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { colour: '#ffcd00' }, geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } }] };

function fakeServer(files: string[]) {
  const asked: string[] = [];
  const fetcher = (async (input: string | URL) => {
    const url = String(input);
    asked.push(url.slice(url.lastIndexOf('/') + 1));
    return files.some((file) => url.endsWith('/maps/' + file))
      ? new Response(JSON.stringify(lines), { headers: { 'Content-Type': 'application/geo+json' } })
      : new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { asked, fetcher };
}

test('rail lines come from the new file name', async () => {
  const { asked, fetcher } = fakeServer(['rail-lines.geojson', 'ctrain.geojson']);
  assert.deepEqual(await rail.loadRailLines(fetcher), lines);
  assert.deepEqual(asked, ['rail-lines.geojson']);
});

test('rail lines fall back to the old name on a server with older data', async () => {
  const { asked, fetcher } = fakeServer(['ctrain.geojson']);
  assert.deepEqual(await rail.loadRailLines(fetcher), lines);
  assert.deepEqual(asked, ['rail-lines.geojson', 'ctrain.geojson']);
});

test('no rail lines at all is an error the map can show', async () => {
  const { fetcher } = fakeServer([]);
  await assert.rejects(rail.loadRailLines(fetcher), /unavailable/);
});

test('a region’s lines count as in view only where they run, whatever the server says it covers', () => {
  const line = (number: string, from: number[], to: number[]) => ({
    type: 'Feature' as const, properties: { route_short_name: number },
    geometry: { type: 'MultiLineString' as const, coordinates: [[from, to]] },
  });
  const data = { type: 'FeatureCollection' as const, features: [line('1', [5.3, 60.3], [5.4, 60.4]), line('9', [-60, 10], [-59, 11])] };
  assert.equal(rail.linesInView(data, ['1'], [[5.35, 60.35], [5.5, 60.5]]), true);
  // Another city, though its own line 9 is on screen.
  assert.equal(rail.linesInView(data, ['1'], [[-60.5, 9], [-58, 12]]), false);
  assert.equal(rail.linesInView(data, ['1'], [[130, -35], [131, -34]]), false);
});

test('each line keeps its mapped colour, and a very dark one is lifted on the dark map', () => {
  const draw = (dark: boolean, colour?: string) => {
    const made = createExpression(rail.railLineColor(dark), { type: 'color' } as never);
    assert.equal(made.result, 'success');
    if (made.result !== 'success') return [];
    const out = made.value.evaluate({ zoom: 14 }, { type: 2, properties: colour ? { colour } : {} } as never) as { r: number; g: number; b: number };
    return [out.r, out.g, out.b].map((part) => Math.round(part * 255));
  };
  assert.deepEqual(draw(false, '#0000ff'), [0, 0, 255]);
  assert.deepEqual(draw(true, '#0000ff'), [115, 115, 255]);
  // A plain colour name takes the shade the legend shows, not the browser's full-strength one.
  assert.deepEqual(draw(false, 'blue'), [37, 91, 159]);
  assert.deepEqual(draw(true, 'Red'), [186, 47, 80]);
  assert.deepEqual(draw(false, 'teal'), [0, 128, 128]);
  assert.deepEqual(draw(true, '#ffd100'), [255, 209, 0]);
  assert.deepEqual(draw(false), [120, 76, 120]);
});

test('shared corridors offset different colours side by side while single-line branches stay centred', () => {
  const red = {
    type: 'Feature' as const, properties: { colour: 'red', route_short_name: '201' },
    geometry: { type: 'MultiLineString' as const, coordinates: [[[-114.07, 51.04], [-114.06, 51.04], [-114.06, 51.03]]] },
  };
  const blueForward = {
    type: 'Feature' as const, properties: { colour: 'blue', route_short_name: '202' },
    geometry: { type: 'MultiLineString' as const, coordinates: [[[-114.07, 51.04], [-114.06, 51.04], [-114.05, 51.05]]] },
  };
  const blueReverse = {
    type: 'Feature' as const, properties: { colour: 'blue', route_short_name: '202' },
    geometry: { type: 'MultiLineString' as const, coordinates: [[[-114.05, 51.05], [-114.06, 51.04], [-114.07, 51.04]]] },
  };
  const laid = railLayout.layoutRailLines({ type: 'FeatureCollection', features: [blueForward, red, blueReverse] });
  const shared = laid.features.filter((f) => f.properties?.offset !== 0);
  assert.equal(shared.length, 2);
  assert.deepEqual(shared.map((f) => [f.properties?.colour, f.properties?.offset]).sort(), [['blue', -0.5], ['red', 0.5]]);
  // Both shared lines keep identical canonical direction so opposite offsets move to opposite sides.
  assert.deepEqual(shared[0].geometry.coordinates, shared[1].geometry.coordinates);
  const single = laid.features.filter((f) => f.properties?.offset === 0);
  assert.equal(single.length, 2);
  assert.deepEqual(single.map((f) => f.properties?.colour).sort(), ['blue', 'red']);
});

test('a curved shared corridor chains into one continuous line per colour so offsets stay on one side', () => {
  const coords = [[-114.08, 51.046], [-114.07, 51.046], [-114.07, 51.047], [-114.06, 51.048]];
  const data = {
    type: 'FeatureCollection' as const,
    features: [
      { type: 'Feature' as const, properties: { colour: 'red' }, geometry: { type: 'LineString' as const, coordinates: coords } },
      { type: 'Feature' as const, properties: { colour: 'blue' }, geometry: { type: 'LineString' as const, coordinates: [...coords].reverse() } },
    ],
  };
  const laid = railLayout.layoutRailLines(data);
  assert.equal(laid.features.length, 2);
  assert.equal(laid.features[0].geometry.coordinates.length, 4);
  assert.deepEqual(laid.features[0].geometry.coordinates, laid.features[1].geometry.coordinates);
});

test('railLineCoverage builds separate padded boxes per metro network', () => {
  const data = {
    type: 'FeatureCollection' as const,
    features: [
      { type: 'Feature' as const, properties: { colour: 'blue' }, geometry: { type: 'LineString' as const, coordinates: [[-114.1, 51.0], [-114.0, 51.1]] } },
      { type: 'Feature' as const, properties: { colour: 'red' }, geometry: { type: 'LineString' as const, coordinates: [[-114.08, 51.02], [-114.02, 51.08]] } },
      { type: 'Feature' as const, properties: { colour: '#0060a9' }, geometry: { type: 'LineString' as const, coordinates: [[-123.1, 49.2], [-123.0, 49.3]] } },
    ],
  };
  const coverage = railLayout.railLineCoverage(data);
  assert.equal(coverage?.geometry.type, 'MultiPolygon');
  assert.equal(coverage?.geometry.coordinates.length, 2);
  assert.equal(railLayout.railLineCoverage({ type: 'FeatureCollection', features: [] }), undefined);
});

for (const dark of [false, true]) {
  test(`the ${dark ? 'dark' : 'light'} rail line layer is one MapLibre accepts`, () => {
    const style = {
      version: 8 as const,
      sources: { 'rail-lines': { type: 'geojson' as const, data: { type: 'FeatureCollection' as const, features: [] } } },
      layers: [railLayout.railLineLayer(dark)],
    };
    assert.deepEqual(validateStyleMin(style).map(({ message }) => message), []);
  });
}
