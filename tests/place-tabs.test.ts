import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

type Place = import('../src/places.ts').Place;
let win: Window;
let server: ViteDevServer;
let placeTabs: typeof import('../src/place-tabs.ts');
before(async () => {
  win = new Window({ url: 'http://localhost/' });
  for (const key of ['window', 'document', 'HTMLElement', 'localStorage']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
  });
  placeTabs = await server.ssrLoadModule('/src/place-tabs.ts') as typeof placeTabs;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

function setup(origin?: Place) {
  const opened: Place[] = [];
  let tops = 0;
  const make = placeTabs.createPlaceTabs({
    open: (place) => { opened.push(place); }, select: () => {}, toTop: () => { tops += 1; }, boardBack: (back) => back,
  });
  const detail = document.createElement('div');
  detail.id = 'place-detail';
  const panels = { overview: document.createElement('div'), reviews: document.createElement('div'), about: document.createElement('div') };
  const board = document.createElement('div');
  const tabs = make(detail, panels, board, origin);
  detail.append(tabs.back, tabs.tabList, ...Object.values(panels), board);
  document.body.replaceChildren(detail);
  return { detail, panels, board, tabs, opened, tops: () => tops, buttons: [...tabs.tabList.querySelectorAll('button')] };
}
const press = (target: HTMLElement, key: string) => target.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true }) as unknown as Event);

test('one tab shows at a time, by click or by arrow key, and the page goes back to its top', () => {
  const { panels, tabs, buttons, tops } = setup();
  assert.deepEqual(Object.values(panels).map(({ hidden }) => hidden), [false, true, true]);
  buttons[2].click();
  assert.deepEqual(Object.values(panels).map(({ hidden }) => hidden), [true, true, false]);
  assert.equal(tops(), 1);
  press(tabs.tabList, 'ArrowRight');
  assert.equal(buttons[0].getAttribute('aria-selected'), 'true');
  assert.equal(document.activeElement, buttons[0]);
  press(tabs.tabList, 'End');
  assert.equal(document.activeElement, buttons[2]);
});

test('the departure board takes the place of the tabs, and Back returns to the button that opened it', () => {
  const { board, tabs, detail } = setup();
  const trigger = document.createElement('button');
  detail.append(trigger);
  assert.equal(board.hidden, true);
  tabs.openBoard(trigger);
  assert.equal(board.hidden, false);
  assert.equal(tabs.tabList.hidden, true);
  assert.equal(document.activeElement, tabs.back);
  tabs.back.click();
  assert.equal(board.hidden, true);
  assert.equal(document.activeElement, trigger);
});

test('Back on a place opened from a city returns to the city', () => {
  const city = { id: 'osm:relation/1', name: 'Harbour City', kind: 'city', point: [0, 0] } as Place;
  const { tabs, opened } = setup(city);
  assert.equal(tabs.back.hidden, false);
  assert.equal(tabs.back.dataset.tooltip, 'Back to Harbour City');
  tabs.back.click();
  assert.deepEqual(opened, [city]);
});
