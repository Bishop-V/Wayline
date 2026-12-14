import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// The map's right-click menu and its "Measure distance" tool, checked with a happy-dom window standing in for a browser.
let server: ViteDevServer;
let win: Window;
let menus: typeof import('../src/map-context-menu.ts');
let measure: typeof import('../src/map-measure.ts');

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'PointerEvent', 'MouseEvent']) {
    Object.defineProperty(globals, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  menus = await server.ssrLoadModule('/src/map-context-menu.ts') as typeof menus;
  measure = await server.ssrLoadModule('/src/map-measure.ts') as typeof measure;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

test('measures a path along the ground', () => {
  // One degree of latitude is about 111.2 km anywhere.
  assert.ok(Math.abs(measure.distanceBetween([-114, 51], [-114, 52]) - 111_195) < 10);
  assert.equal(measure.pathLength([[-114, 51]]), 0);
  const corner = measure.pathLength([[-114, 51], [-114, 51.01], [-113.99, 51.01]]);
  assert.ok(Math.abs(corner - (measure.distanceBetween([-114, 51], [-114, 51.01]) + measure.distanceBetween([-114, 51.01], [-113.99, 51.01]))) < 1e-6);
});

test('shows a measured distance in both units, the chosen one first, as Google does', () => {
  assert.equal(measure.formatMeasuredDistance(253.5, 'kilometers'), '254 m (832 ft)');
  assert.equal(measure.formatMeasuredDistance(1234, 'kilometers'), '1.23 km (0.77 mi)');
  assert.equal(measure.formatMeasuredDistance(1234, 'miles'), '0.77 mi (1.23 km)');
  assert.equal(measure.formatMeasuredDistance(100, 'miles'), '328 ft (100 m)');
  assert.equal(measure.formatMeasuredDistance(0, 'kilometers'), '0 m (0 ft)');
  assert.equal(measure.distanceUnits, 'kilometers');
  assert.equal(measure.formatCoordinates([-114.0880214, 51.0528243]), '51.052824, -114.088021');
});

test('opens the menu at the pointer, moves through it with the keyboard and runs the chosen item', () => {
  const host = win.document.createElement('main');
  win.document.body.append(host);
  let closedWithFocus: boolean | undefined;
  const menu = menus.createContextMenu(host as unknown as HTMLElement, (restore) => { closedWithFocus = restore; });
  const ran: string[] = [];
  const items = ['51.052824, -114.088021', 'Share this location', 'Measure distance']
    .map((label) => ({ label, run: () => ran.push(label) }));
  menu.open(items, { clientX: 40, clientY: 30 });
  assert.ok(menu.isOpen());
  const buttons = [...menu.element.querySelectorAll('[role="menuitem"]')] as unknown as HTMLButtonElement[];
  assert.deepEqual(buttons.map((button) => button.textContent), items.map(({ label }) => label));
  assert.equal(win.document.activeElement, buttons[0] as unknown);
  const key = (name: string) => menu.element.dispatchEvent(new win.KeyboardEvent('keydown', { key: name, bubbles: true }) as unknown as Event);
  key('ArrowUp');
  assert.equal(win.document.activeElement, buttons[2] as unknown);
  key('ArrowDown');
  assert.equal(win.document.activeElement, buttons[0] as unknown);
  buttons[1].click();
  assert.deepEqual(ran, ['Share this location']);
  assert.equal(menu.isOpen(), false);
  assert.equal(menu.element.childElementCount, 0);

  menu.open(items, { clientX: 40, clientY: 30 });
  key('Escape');
  assert.equal(menu.isOpen(), false);
  assert.equal(closedWithFocus, true);
});

test('a press on the map closes the menu without also counting as a click there', () => {
  const host = win.document.createElement('main');
  const map = win.document.createElement('div');
  host.append(map);
  win.document.body.append(host);
  const menu = menus.createContextMenu(host as unknown as HTMLElement);
  menu.open([{ label: 'Print', run: () => {} }], { clientX: 10, clientY: 10 });
  assert.ok(menu.swallowsClick());
  map.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true }));
  assert.equal(menu.isOpen(), false);
  assert.ok(menu.swallowsClick());
});

test('a right-click or the Shift+F10 key asks for the menu, and a pinch does not', async () => {
  const map = win.document.createElement('div');
  win.document.body.append(map);
  const requests: { x: number; y: number; keyboard: boolean }[] = [];
  const stop = menus.watchMapMenuGestures(map as unknown as HTMLElement, (request) => requests.push(request));
  map.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', button: 2 }));
  const right = new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 25, clientY: 35 });
  map.dispatchEvent(right);
  assert.equal(right.defaultPrevented, true);
  assert.deepEqual(requests.at(-1), { x: 25, y: 35, keyboard: false });

  map.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }));
  assert.equal(requests.at(-1)?.keyboard, true);

  const count = requests.length;
  const touch = (type: string, id: number, x = 50) =>
    map.dispatchEvent(new win.PointerEvent(type, { bubbles: true, pointerId: id, pointerType: 'touch', clientX: x, clientY: 50 }));
  touch('pointerdown', 1);
  touch('pointerdown', 2);
  await new Promise((resolve) => setTimeout(resolve, 650));
  assert.equal(requests.length, count, 'two fingers are a pinch');
  touch('pointerup', 1);
  touch('pointerup', 2);
  touch('pointerdown', 3);
  touch('pointermove', 3, 90);
  await new Promise((resolve) => setTimeout(resolve, 650));
  assert.equal(requests.length, count, 'a finger that moves is a pan');
  touch('pointerup', 3);
  stop();
});

test('a long press with one finger asks for the menu where the finger is', async () => {
  const map = win.document.createElement('div');
  win.document.body.append(map);
  const requests: { x: number; y: number; keyboard: boolean }[] = [];
  const stop = menus.watchMapMenuGestures(map as unknown as HTMLElement, (request) => requests.push(request));
  map.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: 60, clientY: 70 }));
  await new Promise((resolve) => setTimeout(resolve, 650));
  assert.deepEqual(requests, [{ x: 60, y: 70, keyboard: false }]);
  // Android then sends its own contextmenu for the same press; it must not open a second menu.
  map.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 70 }));
  assert.equal(requests.length, 1);
  stop();
});

test('a tall context menu opened near mid-screen clamps near the pointer instead of jumping to the top edge', () => {
  const host = win.document.createElement('main');
  win.document.body.append(host);
  host.getBoundingClientRect = () => ({
    left: 0, top: 0, right: 1280, bottom: 712, width: 1280, height: 712, x: 0, y: 0, toJSON: () => ({}),
  });
  const menu = menus.createContextMenu(host as unknown as HTMLElement);
  menu.element.getBoundingClientRect = () => ({
    left: 0, top: 0, right: 220, bottom: 380, width: 220, height: 380, x: 0, y: 0, toJSON: () => ({}),
  });
  const items = [{ label: 'Coordinates', run: () => {} }];
  // Mid-screen: 350 + 380 > 704 and 350 - 380 < 8, so clamp to 712 - 380 - 8 = 324 rather than jumping to 8.
  menu.open(items, { clientX: 700, clientY: 350 });
  assert.equal(menu.element.style.top, '324px');
  assert.equal(menu.element.style.left, '700px');
  // Near bottom: 620 - 380 = 240 >= 8, so flip cleanly above the pointer.
  menu.open(items, { clientX: 1200, clientY: 620 });
  assert.equal(menu.element.style.top, '240px');
  assert.equal(menu.element.style.left, '980px');
  menu.close();
});

