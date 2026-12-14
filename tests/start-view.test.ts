import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// The map should open where the person is, as Google Maps does, not on a whole continent that then rushes in.
let server: ViteDevServer;
let win: Window;
let start: typeof import('../src/start-view.ts');

// Two points inside whatever the configured map covers, so the test holds for any region.
let here: [number, number];
let there: [number, number];

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const target = win as unknown as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage', 'HTMLElement', 'Element', 'Node', 'getComputedStyle']) {
    Object.defineProperty(globalThis, key, { value: target[key], configurable: true, writable: true });
  }
  server = await createServer({ configFile: 'vite.config.mjs', server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  start = await server.ssrLoadModule('/src/start-view.ts') as typeof start;
  const { mapBounds: [west, south, east, north] } = await server.ssrLoadModule('/src/region.ts') as typeof import('../src/region.ts');
  here = [west + (east - west) * 0.25, south + (north - south) * 0.25];
  there = [west + (east - west) * 0.75, south + (north - south) * 0.75];
});

after(async () => {
  await server.close();
  await win.happyDOM.close();
});

beforeEach(() => win.localStorage.clear());

test('with location allowed, the map opens at the last known position, at street zoom', () => {
  start.saveLocation(here);
  start.saveView(there, 9);
  const view = start.startView(true);
  assert.ok(view);
  assert.ok(Math.abs(view.center[0] - here[0]) < 0.001 && Math.abs(view.center[1] - here[1]) < 0.001);
  assert.equal(view.zoom, start.locationZoom);
});

test('without location, the map opens where the person last left it', () => {
  start.saveLocation(here);
  start.saveView(there, 9);
  const view = start.startView(false);
  assert.ok(view && Math.abs(view.center[0] - there[0]) < 0.00001 && Math.abs(view.center[1] - there[1]) < 0.00001);
  assert.equal(view.zoom, 9);
});

test('with nothing remembered, the map keeps its own default view', () => {
  assert.equal(start.startView(true), undefined);
  assert.equal(start.startView(false), undefined);
});

test('turning location off forgets the last position', () => {
  start.saveLocation(here);
  start.saveLocation(undefined);
  assert.equal(start.savedLocation(), undefined);
});

test('the kept position is rounded to about 100 m', () => {
  start.saveLocation([here[0] + 0.000456, here[1] + 0.000123]);
  const kept = start.savedLocation();
  assert.ok(kept);
  for (const part of kept) assert.equal(Math.round(part * 1000) / 1000, part);
});

test('far moves jump instead of rushing across the map; nearby ones still ease', () => {
  // From a whole-continent view down to streets.
  assert.equal(start.tooFarToAnimate(200, 1000, 11), true);
  // Already at street zoom, the place a few screens away.
  assert.equal(start.tooFarToAnimate(4000, 1000, 0), true);
  // Already close: a short smooth move.
  assert.equal(start.tooFarToAnimate(300, 1000, 0), false);
  assert.equal(start.tooFarToAnimate(300, 1000, 2), false);
});
