import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { PinFrame, PoiViewport, Rect } from '../src/pin-placement.ts';

// The map hides its own labels under pin names, so a pin's name may go where a map label was.
let server: ViteDevServer;
let win: Window;
let pinPlacement: typeof import('../src/pin-placement.ts');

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
  pinPlacement = await server.ssrLoadModule('/src/pin-placement.ts') as typeof pinPlacement;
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

async function layout(show: (placement: ReturnType<typeof pinPlacement.poiPlacement>) => void) {
  const viewport = (): PoiViewport => ({
    zoom: 15, moving: false, canReusePanBuffer: true, labelsReady: true,
    bounds: [-114.2, 51.0, -114.0, 51.1], width: 800, height: 600,
    project: () => ({ x: 400, y: 300 }),
    labelCollides: (rect) => overlaps(rect, district),
    areaLabelIds: () => [],
  });
  const frame = await new Promise<PinFrame>((resolve) => show(pinPlacement.poiPlacement(viewport, resolve)));
  assert.equal(frame.pins.length, 1);
  const [{ x, y, label }] = frame.pins;
  assert.ok(label.side && label.bounds, 'the place keeps a name');
  const { left, top, right, bottom } = label.bounds;
  return { side: label.side, bounds: { left: x + left, top: y + top, right: x + right, bottom: y + bottom } };
}

test('a campus name stays centred, and the map hides the district name under it', async () => {
  const { side } = await layout((placement) => placement.setResults([campus]));
  assert.equal(side, 'center');
});

test('zooming out while tiles are still loading immediately re-lays out pins so labels never overlap', async () => {
  const places = [
    { id: 'nodes:10', name: 'North Roasters Coffee', point: [-0.1200, 51.5100] as [number, number], kind: 'cafe' },
    { id: 'nodes:11', name: 'South Bakery & Cafe', point: [-0.1210, 51.5090] as [number, number], kind: 'cafe' },
    { id: 'nodes:12', name: 'Central Bookshop', point: [-0.1190, 51.5110] as [number, number], kind: 'books' },
  ];
  let zoom = 17;
  let moving = false;
  let labelsReady = true;
  const project = ([lon, lat]: [number, number]) => {
    const scale = zoom >= 16 ? 200_000 : 8_000;
    return { x: 400 + (lon + 0.12) * scale, y: 300 - (lat - 51.51) * scale };
  };
  let latest: PinFrame | undefined;
  let resolveFrame: ((frame: PinFrame) => void) | undefined;
  const nextFrame = () => new Promise<PinFrame>((resolve) => { resolveFrame = resolve; });
  const placement = pinPlacement.poiPlacement(() => ({
    zoom, moving, canReusePanBuffer: true, labelsReady,
    bounds: [-0.2, 51.4, -0.05, 51.6], width: 800, height: 600,
    project, labelCollides: () => false, areaLabelIds: () => [],
  }), (frame) => {
    latest = frame;
    resolveFrame?.(frame);
    resolveFrame = undefined;
  });

  const zoomedIn = nextFrame();
  placement.setResults(places);
  const first = await zoomedIn;
  assert.equal(first.pins.filter((pin) => pin.label.side).length, 3, 'all three labels fit at street zoom');

  // Zoom out while still moving and before tiles finish loading: labels must be re-laid out with zero overlap.
  zoom = 13;
  moving = true;
  labelsReady = false;
  const zoomedOut = nextFrame();
  placement.schedulePan();
  const afterZoomOut = await zoomedOut;
  assert.equal(latest, afterZoomOut);
  const boxes = afterZoomOut.pins
    .filter((pin) => pin.label.side && pin.label.bounds)
    .map(({ x, y, label }) => ({
      left: x + label.bounds!.left, top: y + label.bounds!.top,
      right: x + label.bounds!.right, bottom: y + label.bounds!.bottom,
    }));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      assert.ok(!overlaps(boxes[i], boxes[j]), 'no two pin labels may overlap during zoom-out');
    }
  }
});


test('crowded results show as red pins where they fit and small dots elsewhere, and dots become pins on zooming in', async () => {
  // A column of results 40 pixels apart at street zoom: too close for every one to have a pin.
  const results = Array.from({ length: 5 }, (_, index) => ({
    id: `nodes:${20 + index}`, name: `Diner ${index + 1}`, point: [10, 50 - index * 0.0001] as [number, number], kind: 'restaurant',
  }));
  let zoom = 15;
  const project = ([, lat]: [number, number]) => ({ x: 400, y: 100 + (50 - lat) * (zoom >= 17 ? 1_000_000 : 400_000) });
  let resolveFrame: ((frame: PinFrame) => void) | undefined;
  const nextFrame = () => new Promise<PinFrame>((resolve) => { resolveFrame = resolve; });
  const placement = pinPlacement.poiPlacement(() => ({
    zoom, moving: false, canReusePanBuffer: true, labelsReady: true,
    bounds: [9.9, 49.9, 10.1, 50.1], width: 800, height: 600,
    project, labelCollides: () => false, areaLabelIds: () => [],
  }), (frame) => {
    resolveFrame?.(frame);
    resolveFrame = undefined;
  });
  const crowded = nextFrame();
  placement.setResults(results);
  const street = await crowded;
  const keys = results.map(({ id }) => id);
  // The best result always gets a pin, and every result shows as either a pin or a dot.
  assert.ok(!street.dotKeys.has(keys[0]));
  assert.ok(street.dotKeys.size > 0, 'results without room for a pin show as dots');
  assert.deepEqual(new Set(street.pins.map(({ id }) => id)), new Set(keys));
  // A dot carries no name, and sits lower so it lands on the place rather than where a pin's head would be.
  const dot = street.pins.find(({ id }) => street.dotKeys.has(id))!;
  assert.equal(dot.label.side, '');
  assert.ok(dot.y > project(dot.place.point).y);

  zoom = 17;
  const closer = nextFrame();
  placement.scheduleLayout();
  const zoomedIn = await closer;
  assert.equal(zoomedIn.dotKeys.size, 0, 'with room, every result is a pin');
  assert.equal(zoomedIn.pins.length, results.length);
});

test('a single result never becomes a dot', async () => {
  const lone = { id: 'nodes:30', name: 'Lone Diner', point: [10, 50] as [number, number], kind: 'restaurant' };
  const frame = await new Promise<PinFrame>((resolve) => pinPlacement.poiPlacement(() => ({
    zoom: 15, moving: false, canReusePanBuffer: true, labelsReady: true,
    bounds: [9.9, 49.9, 10.1, 50.1], width: 800, height: 600,
    project: () => ({ x: 400, y: 300 }), labelCollides: () => false, areaLabelIds: () => [],
  }), resolve).setResults([lone]));
  assert.equal(frame.dotKeys.size, 0);
  assert.equal(frame.pins.length, 1);
});

test('saved places show from the zoom other place pins show at, unless one is selected', async () => {
  const saved = { id: 'nodes:40', name: 'Saved Golf Club', point: [10, 50] as [number, number], kind: 'golf_course' };
  const mark = { key: 'favourites', glyph: { character: 'S' }, color: '#d93025', list: 'Favourites' };
  let zoom = 8;
  let resolveFrame: ((frame: PinFrame) => void) | undefined;
  const nextFrame = () => new Promise<PinFrame>((resolve) => { resolveFrame = resolve; });
  const placement = pinPlacement.poiPlacement(() => ({
    zoom, moving: false, canReusePanBuffer: true, labelsReady: true,
    bounds: [9.9, 49.9, 10.1, 50.1], width: 800, height: 600,
    project: () => ({ x: 400, y: 300 }), labelCollides: () => false, areaLabelIds: () => [],
  }), (frame) => {
    resolveFrame?.(frame);
    resolveFrame = undefined;
  });
  const far = nextFrame();
  placement.setSaved([{ place: saved, mark }]);
  assert.equal((await far).pins.length, 0, 'zoomed out, a saved place has no pin');

  zoom = 12;
  const near = nextFrame();
  placement.scheduleLayout();
  assert.deepEqual((await near).pins.map(({ id }) => id), [saved.id]);

  zoom = 8;
  const chosen = nextFrame();
  placement.select(saved);
  assert.deepEqual((await chosen).pins.map(({ id }) => id), [saved.id], 'a selected saved place shows at any zoom');
});

test('a still map keeps each name where it is, whatever the map’s own labels do', async () => {
  const places = [
    { id: 'nodes:20', name: 'Harbour Museum', point: [10, 50] as [number, number], kind: 'museum' },
  ];
  let zoom = 15;
  // A map label that always turns up beside the name last drawn, as labels do when they make way for a moved name.
  let beside: Rect | undefined;
  let done: (frame: PinFrame) => void = () => {};
  const placement = pinPlacement.poiPlacement(() => ({
    zoom, moving: false, canReusePanBuffer: true, labelsReady: true,
    bounds: [9.9, 49.9, 10.1, 50.1], width: 800, height: 600,
    project: () => ({ x: 400, y: 300 }),
    labelCollides: (rect) => Boolean(beside && overlaps(rect, beside)),
    areaLabelIds: () => [],
  }), (frame) => done(frame));
  async function drawn(lay: () => void) {
    const frame = await new Promise<PinFrame>((resolve) => { done = resolve; lay(); });
    const [{ x, y, label }] = frame.pins;
    const { left, top, right, bottom } = label.bounds ?? { left: 0, top: 0, right: 0, bottom: 0 };
    beside = { left: x + left, top: y + top, right: x + right, bottom: y + bottom };
    return label.side;
  }

  const first = await drawn(() => placement.setResults(places));
  assert.ok(first, 'the place has a name');
  for (let time = 0; time < 5; time++) assert.equal(await drawn(placement.scheduleLayout), first);
  // Once the view changes, the name makes way for what the map draws there.
  zoom = 16;
  assert.notEqual(await drawn(placement.scheduleLayout), first);
});

test('saved places keep their pins however crowded the district is', async () => {
  // Cafés 60 pixels apart at zoom 15, closer than other pins may stand there.
  const places = Array.from({ length: 64 }, (_, index) => ({
    id: `nodes:${500 + index}`, name: `Neighbourhood Coffee House ${index}`, kind: 'cafe',
    point: [20 + (index % 8) * 0.001, 40 - Math.floor(index / 8) * 0.001] as [number, number],
  }));
  const stop = { id: 'nodes:600', name: 'Market Street', kind: 'bus_stop', point: [20.02, 40] as [number, number] };
  const shown = async (zoom: number) => {
    const scale = 60_000 * 2 ** (zoom - 15);
    const viewport = (): PoiViewport => ({
      zoom, moving: false, canReusePanBuffer: true, labelsReady: true,
      bounds: [19.9, 39.9, 20.1, 40.1], width: 1600, height: 1200,
      project: ([lon, lat]) => ({ x: 100 + (lon - 20) * scale, y: 100 + (40 - lat) * scale }),
      labelCollides: () => false, areaLabelIds: () => [],
    });
    const frame = await new Promise<PinFrame>((resolve) => pinPlacement.poiPlacement(viewport, resolve).setSaved(
      [...places, stop].map((place) => ({ place, mark: { icon: 'star', color: 'yellow' } as never }))));
    return frame.pins;
  };
  assert.equal((await shown(15)).length, 65);
});

test('a station and its bus loop show the shared name once, and another stop keeps its own', async () => {
  const at = (metresEast: number) => [20 + metresEast / (111_320 * Math.cos(40 * Math.PI / 180)), 40] as [number, number];
  const places = [
    { id: 'nodes:700', name: 'Riverside', kind: 'station', point: at(0) },
    { id: 'nodes:701', name: 'Riverside', kind: 'bus_station', point: at(120) },
    { id: 'nodes:702', name: 'Mill Lane', kind: 'bus_station', point: at(-120) },
  ];
  const scale = 512 * 2 ** 17 / 360;
  const viewport = (): PoiViewport => ({
    zoom: 17, moving: false, canReusePanBuffer: true, labelsReady: true,
    bounds: [19.99, 39.99, 20.01, 40.01], width: 1200, height: 800,
    project: ([lon]) => ({ x: 600 + (lon - 20) * scale, y: 400 }),
    labelCollides: () => false, areaLabelIds: () => [],
  });
  const frame = await new Promise<PinFrame>((resolve) => pinPlacement.poiPlacement(viewport, resolve).setSaved(
    places.map((place) => ({ place, mark: { icon: 'star', color: 'yellow' } as never }))));
  assert.equal(frame.pins.length, 3);
  assert.deepEqual(frame.pins.filter(({ label }) => label.side).map(({ place }) => place.name).sort(), ['Mill Lane', 'Riverside']);
});

test('pins stand closer with each zoom in, with no jump round zoom 13', () => {
  for (let zoom = 10.5; zoom < 19; zoom += 0.25) {
    assert.ok(pinPlacement.pinRadius(zoom + 0.25) <= pinPlacement.pinRadius(zoom), `further apart at ${zoom + 0.25}`);
  }
  assert.ok(Math.abs(pinPlacement.pinRadius(12.99) - pinPlacement.pinRadius(13)) < 0.5);
});

test('pins and names keep off the parked car’s pin, apart from the selected place’s', async () => {
  const at = { x: 400, y: 300 };
  const spot: Rect = { left: at.x - 18, top: at.y - 18, right: at.x + 18, bottom: at.y + 18 };
  let selected = false;
  const frames: PinFrame[] = [];
  const next = async (change: () => void) => {
    const before = frames.length;
    change();
    while (frames.length === before) await new Promise((resolve) => setTimeout(resolve, 20));
    return frames.at(-1)!;
  };
  const placement = pinPlacement.poiPlacement(() => ({
    zoom: 15, moving: false, canReusePanBuffer: true, labelsReady: true,
    bounds: [-114.2, 51.0, -114.0, 51.1], width: 800, height: 600,
    // The café stands on the parked car; the other place is just beside it.
    project: ([lon]) => (lon === cafe.point[0] || lon === 0 ? at : { x: 440, y: 300 }),
    labelCollides: () => false, areaLabelIds: () => [],
  }), (frame) => { frames.push(frame); selected = frame.pins.some(({ id }) => id === frame.selectedKey); });
  const beside = { id: 'nodes:3', name: 'A Much Longer Bakery Name', point: [-114.08, 51.05] as [number, number], kind: 'cafe' };
  await next(() => placement.setResults([beside, cafe]));
  const frame = await next(() => placement.setReserved([0, 0]));
  for (const { id, x, y, label } of frame.pins) {
    if (frame.dotKeys.has(id)) continue;
    assert.ok(Math.abs(x - at.x) > 1 || Math.abs(y - at.y) > 1, id + ' is not drawn on the parked car');
    if (!label.bounds) continue;
    const { left, top, right, bottom } = label.bounds;
    assert.ok(!overlaps(spot, { left: x + left, top: y + top, right: x + right, bottom: y + bottom }), id + '’s name keeps off it');
  }
  await next(() => placement.select(cafe));
  assert.ok(selected, 'the selected place still shows');
});

test('basemap label collision checks include traffic lights and restrooms but ignore invisible blockers', async () => {
  const { isBasemapLabelLayer } = await server.ssrLoadModule('/src/map-details.ts') as typeof import('../src/map-details.ts');
  assert.equal(isBasemapLabelLayer({ id: 'traffic_signals', layout: { 'icon-image': 'wayline-traffic-signal' } }), true);
  assert.equal(isBasemapLabelLayer({ id: 'restrooms', layout: { 'icon-image': 'wayline-restroom' } }), true);
  assert.equal(isBasemapLabelLayer({ id: 'roads_labels_major', layout: { 'text-field': ['get', 'name'] } }), true);
  assert.equal(isBasemapLabelLayer({ id: 'arrows_clear_crossings', layout: { 'text-field': 'O' } }), false);
  assert.equal(isBasemapLabelLayer({ id: 'arrows_clear_under', layout: { 'text-field': 'O' } }), false);
  assert.equal(isBasemapLabelLayer({ id: 'names_clear_under', layout: { 'text-field': 'O' } }), false);
  assert.equal(isBasemapLabelLayer({ id: 'roads_oneway', layout: { 'icon-image': 'wayline-oneway-arrow' } }), false);
});
