import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

type Point = [number, number];

let server: ViteDevServer;
let win: Window;
let pins: typeof import('../src/dropped-pin.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'SVGElement']) {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  pins = await server.ssrLoadModule('/src/dropped-pin.ts') as typeof pins;
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(options: { area?: string; address?: string; addPlace?: boolean } = {}) {
  win.document.body.innerHTML = `<section id="dropped-pin" hidden>
    <h2 id="dropped-pin-title" tabindex="-1"><button id="dropped-pin-area" type="button" disabled>Dropped pin</button></h2>
    <p id="dropped-pin-address" hidden></p><p id="dropped-pin-coordinates"></p>
    <div class="dropped-pin-actions"></div>
    <button id="dropped-pin-close" type="button">Close dropped pin</button></section>`;
  const marks: { point: Point; fly: boolean }[] = [];
  let cleared = 0;
  let focused = 0;
  const calls: string[] = [];
  const map = {
    mark: (point: Point, fly: boolean) => { marks.push({ point, fly }); },
    clearMark: () => { cleared++; },
  } as unknown as import('../src/map-renderer.ts').MapView;
  const pin = pins.createDroppedPin(win.document.getElementById('dropped-pin') as unknown as HTMLElement, {
    map: () => map,
    focusMap: () => { focused++; },
    coordinates: ([lon, lat]) => lat + ', ' + lon,
    area: async () => options.area ? { name: options.area, open: () => { calls.push('area'); } } : undefined,
    address: async () => options.address,
    directions: () => { calls.push('directions'); },
    share: () => { calls.push('share'); },
    changed: () => { calls.push(pin.active ? 'at ' + pin.point!.join(',') : 'closed'); },
    ...(options.addPlace ? { addPlace: (point: Point) => { calls.push('add ' + point.join(',')); } } : {}),
  });
  const byId = (id: string) => win.document.getElementById(id)!;
  const place = { id: 'pin:1', name: 'Dropped pin', kind: '', point: [-114.07, 51.05] as Point };
  return { pin, place, marks, calls, byId, cleared: () => cleared, focused: () => focused };
}

test('a dropped pin shows its coordinates, then its area and nearest address once they are found', async () => {
  const { pin, place, marks, byId } = setup({ area: 'Beltline', address: '123 4 Street SW' });
  pin.show(place, true);
  assert.equal(pin.active, true);
  assert.deepEqual(pin.point, place.point);
  assert.deepEqual(marks, [{ point: place.point, fly: true }]);
  assert.equal(byId('dropped-pin-coordinates').textContent, '51.05, -114.07');
  assert.equal(byId('dropped-pin-area').textContent, 'Dropped pin');
  await settle();
  assert.equal(byId('dropped-pin-area').textContent, 'Beltline');
  assert.equal((byId('dropped-pin-area') as unknown as HTMLButtonElement).disabled, false);
  assert.equal(byId('dropped-pin-address').textContent, 'Near 123 4 Street SW');
  assert.equal(byId('dropped-pin-address').hidden, false);
});

test('the buttons are directions and share, with add a missing place only where the server takes new places', () => {
  const without = setup();
  without.pin.show(without.place, false);
  assert.deepEqual([...without.byId('dropped-pin').querySelectorAll('.dropped-pin-actions button')].map((b) => b.getAttribute('aria-label')),
    ['Directions to dropped pin', 'Share dropped pin']);
  const withAdd = setup({ addPlace: true });
  withAdd.pin.show(withAdd.place, false);
  const buttons = [...withAdd.byId('dropped-pin').querySelectorAll<HTMLButtonElement>('.dropped-pin-actions button')];
  assert.deepEqual(buttons.map((b) => b.getAttribute('aria-label')), ['Directions to dropped pin', 'Add a missing place here', 'Share dropped pin']);
  withAdd.calls.length = 0;
  for (const button of buttons) button.click();
  assert.deepEqual(withAdd.calls, ['directions', 'add -114.07,51.05', 'share']);
});

test('closing the card clears the pin, and an answer that comes late is ignored', async () => {
  const { pin, place, byId, cleared, focused } = setup({ area: 'Beltline', address: '123 4 Street SW' });
  pin.show(place, false);
  byId('dropped-pin-close').dispatchEvent(new win.Event('click'));
  assert.equal(pin.active, false);
  assert.equal(cleared(), 1);
  assert.equal(focused(), 0, 'focus moves back only when it was in the card');
  await settle();
  assert.equal(byId('dropped-pin-area').textContent, 'Dropped pin');
  assert.equal(byId('dropped-pin-address').hidden, true);
  pin.dismiss(true);
  assert.equal(cleared(), 1, 'closing again does nothing');
});

test('opening the card for a spot and closing it are both told, so travel time can follow the pin', () => {
  const { pin, place, calls } = setup();
  pin.show(place, false);
  pin.show({ ...place, point: [2.35, 48.86] }, false);
  pin.dismiss();
  pin.dismiss();
  assert.deepEqual(calls.filter((call) => call !== 'closed'), ['at -114.07,51.05', 'at 2.35,48.86']);
  assert.equal(calls.at(-1), 'closed');
  assert.equal(calls.length, 4);
});
