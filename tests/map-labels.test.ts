import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { PinFrame, PoiViewport, Rect } from '../src/map-renderer.ts';

// The 2D backup map draws its own labels into tiles, so pin names have to keep clear of them.
// The WebGL map hides its labels under pin names, so there a name may go where a map label was.
let server: ViteDevServer;
let win: Window;
let renderer: typeof import('../src/map-renderer.ts');

before(async () => {
  win = new Window({ url: 'http://localhost/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'getComputedStyle', 'requestAnimationFrame', 'HTMLElement']) {
    Object.defineProperty(globals, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  globals.fetch = async () => new Response('not found', { status: 404 });
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  renderer = await server.ssrLoadModule('/src/map-renderer.ts') as typeof renderer;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

const campus = { id: 'ways:1', name: 'University of Calgary', point: [-114.13, 51.078] as [number, number], kind: 'university' };
const cafe = { id: 'nodes:2', name: 'Corner Café', point: [-114.07, 51.05] as [number, number], kind: 'cafe' };
// A district name drawn by the map across the middle of the view, where the place's name would go.
const district: Rect = { left: 250, top: 285, right: 550, bottom: 315 };
const overlaps = (a: Rect, b: Rect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

async function layout(basemapYields: boolean, show: (placement: ReturnType<typeof renderer.poiPlacement>) => void) {
  const viewport = (): PoiViewport => ({
    zoom: 15, moving: false, canReusePanBuffer: true, labelsReady: true,
    bounds: [-114.2, 51.0, -114.0, 51.1], width: 800, height: 600,
    project: () => ({ x: 400, y: 300 }),
    labelCollides: (rect) => overlaps(rect, district),
    basemapYields,
    areaLabelIds: () => [],
  });
  const frame = await new Promise<PinFrame>((resolve) => show(renderer.poiPlacement(viewport, resolve)));
  assert.equal(frame.pins.length, 1);
  const [{ x, y, label }] = frame.pins;
  assert.ok(label.side && label.bounds, 'the place keeps a name');
  const { left, top, right, bottom } = label.bounds;
  return { side: label.side, bounds: { left: x + left, top: y + top, right: x + right, bottom: y + bottom } };
}

test('in the 2D map a campus name moves off a district name it would cover', async () => {
  const { bounds } = await layout(false, (placement) => placement.setResults([campus]));
  assert.ok(!overlaps(bounds, district));
});

test('in the 2D map the selected place\'s name avoids map labels when it can', async () => {
  const { bounds } = await layout(false, (placement) => placement.select(cafe));
  assert.ok(!overlaps(bounds, district));
});

test('in the WebGL map a campus name stays centred, and the map hides the district name under it', async () => {
  const { side } = await layout(true, (placement) => placement.setResults([campus]));
  assert.equal(side, 'center');
});

test('a selected city or neighbourhood keeps its name in the red selected style', () => {
  assert.equal(renderer.selectedTitleSize({ kind: 'city' }), 18);
  assert.equal(renderer.selectedTitleSize({ kind: 'locality' }), 18);
  assert.equal(renderer.selectedTitleSize({ kind: 'neighbourhood' }), 15);
  assert.equal(renderer.selectedTitleColor.light, '#c5221f');
  assert.equal(renderer.selectedTitleColor.dark, '#f28b82');
});
