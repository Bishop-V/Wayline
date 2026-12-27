import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { PinFrame, PoiViewport } from '../src/pin-placement.ts';

// A site with no place list of its own gets its pins from its server, which lists at most 500 places at once.
let server: ViteDevServer;
let win: Window;
let places: typeof import('../src/places.ts');
let pinPlacement: typeof import('../src/pin-placement.ts');
let symbols: typeof import('../src/poi-symbols.ts');
const realFetch = globalThis.fetch;

type Summary = { id: string; name: string; kind: string; lon: number; lat: number };
let city: Summary[] = [];
let asked: URL[] = [];
let underWay = 0;
let mostUnderWay = 0;
let down = false;

/** Answers as the server does: the places nearest the middle of the box, and whether there were more. */
async function answer(url: URL) {
  asked.push(url);
  mostUnderWay = Math.max(mostUnderWay, ++underWay);
  await new Promise((resolve) => setTimeout(resolve, 2));
  underWay--;
  if (down) return new Response('{}', { status: 503 });
  const [west, south, east, north] = url.searchParams.get('bbox')!.split(',').map(Number);
  const kinds = url.searchParams.get('kind')?.split(',');
  const limit = Number(url.searchParams.get('limit'));
  const far = (place: Summary) => Math.hypot(place.lon - (west + east) / 2, place.lat - (south + north) / 2);
  const inside = city.filter(({ lon, lat, kind }) => lon >= west && lon <= east && lat >= south && lat <= north && (!kinds || kinds.includes(kind)))
    .sort((a, b) => far(a) - far(b));
  return new Response(JSON.stringify({
    source: { id: 'maps.example.org', name: 'Example Maps', url: 'https://maps.example.org/' },
    attribution: [], places: inside.slice(0, limit), more: inside.length > limit,
  }), { headers: { 'Content-Type': 'application/json' } });
}

/** A grid of places round a point, `across` on each side, `step` degrees apart. */
const grid = ([lon, lat]: [number, number], across: number, step: number, kind: string, firstId = 1) =>
  Array.from({ length: across * across }, (_, index): Summary => ({
    id: `osm:node:${firstId + index}`, name: `Place ${firstId + index}`, kind,
    lon: lon + (index % across - across / 2 + 0.5) * step, lat: lat + (Math.floor(index / across) - across / 2 + 0.5) * step,
  }));

async function until(done: () => boolean) {
  for (let tries = 0; tries < 400; tries++) {
    if (done()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('waited too long');
}
const settled = async () => {
  // Quiet for longer than the pause that gathers answers together.
  for (let quiet = 0, seen = -1; quiet < 10;) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    quiet = underWay || asked.length !== seen ? 0 : quiet + 1;
    seen = asked.length;
  }
};

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'localStorage', 'getComputedStyle', 'requestAnimationFrame']) {
    const value = (win as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globals, key, { value: typeof value === 'function' ? value.bind(win) : value, configurable: true, writable: true });
  }
  Object.defineProperty(globals, 'window', { value: win, configurable: true, writable: true });
  globals.fetch = async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://wayline.test/');
    return url.pathname.endsWith('/api/wayline/v1/places') ? answer(url) : new Response('{}', { status: 404 });
  };
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  places = await server.ssrLoadModule('/src/places.ts') as typeof places;
  pinPlacement = await server.ssrLoadModule('/src/pin-placement.ts') as typeof pinPlacement;
  symbols = await server.ssrLoadModule('/src/poi-symbols.ts') as typeof symbols;
});

beforeEach(() => {
  city = [];
  asked = [];
  mostUnderWay = 0;
  down = false;
});

after(async () => {
  globalThis.fetch = realFetch;
  await server.close();
  await win.happyDOM.close();
});

const boundsRound = ([lon, lat]: [number, number], half: number): [[number, number], [number, number]] =>
  [[lon - half, lat - half], [lon + half, lat + half]];
const known = (index: Awaited<ReturnType<typeof places.poiPlaceIndex>>, [[west, south], [east, north]]: [[number, number], [number, number]]) => {
  const ids = new Set<string>();
  for (let x = Math.floor(west * 20); x <= Math.floor(east * 20); x++) {
    for (let y = Math.floor(south * 20); y <= Math.floor(north * 20); y++) {
      for (const { place } of index.cell(`${x}:${y}`)) {
        const [lon, lat] = place.point;
        if (lon >= west && lon <= east && lat >= south && lat <= north) ids.add(place.id.replace('/', ':'));
      }
    }
  }
  return ids;
};

for (const [name, middle] of [['Lisbon', [-9.139, 38.7139]], ['Osaka', [135.502, 34.6937]], ['Sydney', [151.209, -33.8688]]] as const) {
  test(`a crowded ${name} street view gets every place in it, not only those nearest the middle of a square`, async () => {
    const centre: [number, number] = [...middle];
    city = grid(centre, 120, 0.00025, 'cafe');
    const index = await places.poiPlaceIndex();
    const view = boundsRound(centre, 0.004);
    index.want!(view, 17);
    await settled();
    const [[west, south], [east, north]] = view;
    const expected = city.filter(({ lon, lat }) => lon >= west && lon <= east && lat >= south && lat <= north).map(({ id }) => id);
    assert.ok(expected.length > 900, String(expected.length));
    assert.deepEqual([...known(index, view)].sort(), expected.sort());
    assert.ok(asked.length < 60, `${asked.length} requests`);
    assert.ok(mostUnderWay <= 6, `${mostUnderWay} at once`);
    // Looking again, or moving a little, asks for nothing the map already has.
    const before = asked.length;
    index.want!(boundsRound(centre, 0.0038), 17);
    await settled();
    assert.equal(asked.length, before);
  });
}

test('a wide view asks for the kinds it shows, in a few big squares', async () => {
  const centre: [number, number] = [2.35, 48.86];
  city = [...grid(centre, 60, 0.0005, 'cafe'), { id: 'osm:way:99999', name: 'City Hospital', kind: 'hospital', lon: 2.49, lat: 48.9 }];
  const index = await places.poiPlaceIndex();
  const view = boundsRound(centre, 0.3);
  index.want!(view, 11, symbols.earlyKinds);
  await settled();
  assert.deepEqual([...known(index, view)], ['osm:way:99999']);
  assert.ok(asked.length <= 16, `${asked.length} requests`);
  assert.ok(symbols.earlyKinds.length <= 50, 'the server takes at most 50 kinds');
  assert.ok(symbols.earlyKinds.includes('station') && !symbols.earlyKinds.includes('cafe'));
});

test('every kind with a pin on a wide view is one of those it asks for', () => {
  for (const kind of ['hospital', 'cafe', 'park', 'hotel', 'station', 'museum', 'castle', 'casino', 'bank', 'university', 'shop']) {
    const place = { id: 'osm:node/1', name: 'Somewhere', kind, point: [0, 0] as [number, number], wikidata: 'Q1' };
    assert.equal(symbols.poiMinZoom(place) < symbols.earlyKindsZoom, symbols.earlyKinds.includes(kind), kind);
  }
});

test('a server that is down is not asked again and again', async () => {
  down = true;
  city = grid([-9.139, 38.7139], 5, 0.001, 'cafe');
  const index = await places.poiPlaceIndex();
  index.want!(boundsRound([-9.139, 38.7139], 0.004), 17);
  await settled();
  const tries = asked.length;
  assert.ok(tries > 0 && tries <= 4, String(tries));
  index.want!(boundsRound([-9.139, 38.7139], 0.004), 17);
  await settled();
  assert.equal(asked.length, tries);
  assert.equal(index.hasPlaces, false);
});

test('short of street level every pin has a name, and a busy area shows far more of them at street level', async () => {
  const centre: [number, number] = [-73.57, 45.5];
  city = grid(centre, 120, 0.0002, 'cafe');
  const shown = async (zoom: number) => {
    const world = 512 * 2 ** zoom;
    const mercator = ([lon, lat]: [number, number]) => ({
      x: (lon + 180) / 360 * world,
      y: (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * world,
    });
    const origin = mercator(centre);
    const half = 0.008 * 2 ** (15 - zoom);
    const viewport = (): PoiViewport => ({
      zoom, moving: false, canReusePanBuffer: true, labelsReady: true,
      bounds: [centre[0] - half, centre[1] - half, centre[0] + half, centre[1] + half], width: 800, height: 600,
      project: (point) => ({ x: mercator(point).x - origin.x + 400, y: mercator(point).y - origin.y + 300 }),
      labelCollides: () => false, basemapYields: true, areaLabelIds: () => [],
    });
    let frame: PinFrame | undefined;
    pinPlacement.poiPlacement(viewport, (next) => { frame = next; }).scheduleLayout();
    await until(() => !!frame?.pins.length);
    await settled();
    await new Promise((resolve) => setTimeout(resolve, 100));
    return frame!.pins.filter(({ x, y }) => x >= 0 && x <= 800 && y >= 0 && y <= 600);
  };
  const district = await shown(15);
  assert.ok(district.every((pin) => pin.label.side), 'no pin without its name');
  // At most one pin for each 80 pixel square of the view.
  assert.ok(district.length <= 75, String(district.length));
  const street = await shown(17);
  assert.ok(street.length > district.length, `${street.length} against ${district.length}`);
});

test('a bus stop keeps its pin without a name, which other places only do from street level', () => {
  assert.ok(pinPlacement.needsPinName({ kind: 'cafe' }, 16.9));
  assert.ok(!pinPlacement.needsPinName({ kind: 'cafe' }, 17));
  assert.ok(!pinPlacement.needsPinName({ kind: 'bus_stop' }, 14));
  assert.ok(!pinPlacement.needsPinName({ kind: 'bicycle_rental' }, 15));
});

for (const [zoom, kind] of [[14.5, 'cafe'], [17, 'cafe']] as const) {
  test(`pins fill the whole view at zoom ${zoom} once the places arrive, without moving the map`, async () => {
    const centre: [number, number] = [-9.139, 38.7139];
    // About 18 metres apart on each side: thousands of places in the grid cell around the middle.
    city = grid(centre, 240, 0.0002, kind);
    const [width, height] = [1200, 800];
    const world = 512 * 2 ** zoom;
    const mercator = ([lon, lat]: [number, number]) => ({
      x: (lon + 180) / 360 * world,
      y: (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * world,
    });
    const origin = mercator(centre);
    const corner = (x: number, y: number) => [
      (origin.x + x) / world * 360 - 180,
      Math.atan(Math.sinh(Math.PI * (1 - 2 * (origin.y + y) / world))) * 180 / Math.PI,
    ];
    const [west, north] = corner(-width / 2, -height / 2);
    const [east, south] = corner(width / 2, height / 2);
    const viewport = (): PoiViewport => ({
      zoom, moving: false, canReusePanBuffer: true, labelsReady: true, bounds: [west, south, east, north], width, height,
      project: (point) => ({ x: mercator(point).x - origin.x + width / 2, y: mercator(point).y - origin.y + height / 2 }),
      labelCollides: () => false, basemapYields: true, areaLabelIds: () => [],
    });
    let frame: PinFrame | undefined;
    const placement = pinPlacement.poiPlacement(viewport, (next) => { frame = next; });
    // The map draws itself once; nobody touches it after that.
    placement.scheduleLayout();
    await until(() => !!frame?.pins.length);
    await settled();
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Every part of the view has pins, so there is no empty middle and no straight edge where they stop.
    const part = 200;
    for (let left = 0; left < width; left += part) {
      for (let top = 0; top < height; top += part) {
        const pins = frame!.pins.filter(({ x, y }) => x >= left && x < left + part && y >= top && y < top + part);
        assert.ok(pins.length, `no pins from ${left},${top}`);
      }
    }
  });
}
