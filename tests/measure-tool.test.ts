import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

type Point = [number, number];
type Drawn = { points: Point[]; closed?: boolean; label?: string };

let server: ViteDevServer;
let win: Window;
let tool: typeof import('../src/measure-tool.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event']) {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  tool = await server.ssrLoadModule('/src/measure-tool.ts') as typeof tool;
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

beforeEach(() => win.localStorage.clear());

function setup(touch = false) {
  win.document.body.innerHTML = `<section id="measure-panel" hidden>
    <p id="measure-hint"></p><p id="measure-area" hidden></p><p id="measure-total"></p>
    <button id="measure-close" type="button">Stop measuring</button></section>`;
  const panel = win.document.getElementById('measure-panel') as unknown as HTMLElement;
  const drawn: Drawn[] = [];
  let edit: import('../src/map-renderer.ts').MeasureEdit | undefined;
  let starts = 0;
  let focused = 0;
  const map = {
    setMeasure(points: Point[], measureEdit?: typeof edit, options?: { closed?: boolean; label?: string }) {
      drawn.push({ points, ...options });
      if (measureEdit) edit = measureEdit;
    },
  } as unknown as import('../src/map-renderer.ts').MapView;
  const measure = tool.createMeasureTool(panel, {
    map: () => map,
    beforeStart: () => { starts++; },
    focusMap: () => { focused++; },
    touch: () => touch,
  });
  const text = (id: string) => win.document.getElementById(id)!.textContent;
  return { panel, measure, drawn, edit: () => edit!, starts: () => starts, focused: () => focused, text };
}

test('measuring starts at a point, adds a point per click and totals the path', () => {
  const { panel, measure, drawn, starts, text } = setup();
  measure.start([0, 0]);
  assert.equal(measure.active, true);
  assert.equal(panel.hidden, false);
  assert.equal(starts(), 1);
  assert.equal(text('measure-hint'), 'Click on the map to add to your path');
  assert.deepEqual(drawn.at(-1)!.points, [[0, 0]]);
  assert.equal(drawn.at(-1)!.label, undefined);
  measure.extend([0, 0.01]);
  assert.deepEqual(drawn.at(-1)!.points, [[0, 0], [0, 0.01]]);
  assert.ok(drawn.at(-1)!.label);
  assert.match(text('measure-total')!, /^Total distance: /);
});

test('a touch screen is told to tap', () => {
  const { measure, text } = setup(true);
  measure.start();
  assert.equal(text('measure-hint'), 'Tap on the map to add to your path');
});

test('closing a path of three points shows its area, and adding a point opens it again', () => {
  const { measure, drawn, edit } = setup();
  measure.start([0, 0]);
  measure.extend([0, 0.01]);
  edit().close();
  assert.equal(drawn.at(-1)!.closed, false, 'two points are not closed');
  measure.extend([0.01, 0.01]);
  edit().close();
  assert.equal(drawn.at(-1)!.closed, true);
  const area = win.document.getElementById('measure-area')!;
  assert.equal(area.hidden, false);
  assert.match(area.textContent!, /^Total area: /);
  measure.extend([0.01, 0]);
  assert.equal(drawn.at(-1)!.closed, false);
  assert.equal(area.hidden, true);
});

test('points can be dragged and removed, and removing the last one stops measuring', () => {
  const { measure, drawn, edit, focused } = setup();
  measure.start([0, 0]);
  measure.extend([0, 0.01]);
  edit().move(1, [0, 0.02]);
  assert.deepEqual(drawn.at(-1)!.points, [[0, 0], [0, 0.02]]);
  edit().remove(0);
  assert.deepEqual(drawn.at(-1)!.points, [[0, 0.02]]);
  edit().remove(0);
  assert.equal(measure.active, false);
  assert.deepEqual(drawn.at(-1)!.points, []);
  assert.equal(focused(), 1);
});

test('the close button stops measuring and gives the map focus back', () => {
  const { measure, panel, focused } = setup();
  measure.start([0, 0]);
  win.document.getElementById('measure-close')!.dispatchEvent(new win.Event('click'));
  assert.equal(panel.hidden, true);
  assert.equal(focused(), 1);
  measure.stop(true);
  assert.equal(focused(), 1, 'stopping again does nothing');
});
