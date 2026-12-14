import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// Outside the prepared region every pin comes from the map tiles and is drawn from this markup as an image.
// An image gets no page styles, so the markup alone has to give each pin its colour and icon.
let server: ViteDevServer;
let win: Window;
let symbols: typeof import('../src/poi-symbols.ts');

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'XMLSerializer', 'Element', 'Node']) {
    Object.defineProperty(globals, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  symbols = await server.ssrLoadModule('/src/poi-symbols.ts') as typeof symbols;
});
after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

test('tile pins carry their own colour and icon, with no hidden selected marker', () => {
  for (const kind of ['post_office', 'marina', 'library', 'stadium', 'cafe', '']) {
    const markup = symbols.tilePoiSvg(kind);
    const svg = new win.DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
    assert.equal(svg.querySelector('.selected-pin-marker'), null, kind);
    const outline = svg.querySelector('.map-pin-outline')!;
    assert.equal(outline.getAttribute('fill'), symbols.poiSymbol(kind).color, kind);
    assert.equal(outline.getAttribute('stroke'), '#fff', kind);
    // Every drawn shape outside the outline and shadow sets its own paint, so nothing falls back to black.
    for (const shape of svg.querySelectorAll('path, circle, rect, line, polyline, polygon, ellipse')) {
      if (shape.parentElement !== svg) continue;
      assert.ok(shape.getAttribute('fill'), `${kind}: ${shape.outerHTML}`);
    }
    // The icon is a nested svg whose strokes are white and whose shapes are not filled.
    const icon = svg.querySelector('svg svg')!;
    assert.equal(icon.getAttribute('stroke'), '#fff', kind);
    assert.equal(icon.getAttribute('fill'), 'none', kind);
  }
});

test('the red result marker carries its own colours, so lists and images draw it the same as the map', () => {
  for (const svg of [symbols.resultDotSvg(), symbols.resultDotSvg(24)]) {
    const circles = [...svg.querySelectorAll('circle')];
    assert.equal(circles.length, 3);
    assert.deepEqual(circles.map((circle) => circle.getAttribute('fill')),
      [symbols.resultDot.fill, symbols.resultDot.ring, symbols.resultDot.dot]);
    assert.equal(circles[0].getAttribute('stroke'), '#ffffff');
  }
  assert.equal(symbols.resultDotSvg().getAttribute('viewBox'), '0 0 30 36');
  assert.equal(symbols.resultDotSvg(24).getAttribute('width'), '24');
});

test('the pin\'s shadow is blurred within the svg, so it is soft on the page and in images alike', () => {
  const svg = new win.DOMParser().parseFromString(symbols.tilePoiSvg('cafe'), 'image/svg+xml').documentElement;
  const shadow = svg.querySelector('.map-pin-shadow')!;
  const id = shadow.getAttribute('filter')!.match(/^url\(#(.+)\)$/)![1];
  assert.ok(Number(svg.querySelector(`[id="${id}"] feGaussianBlur`)!.getAttribute('stdDeviation')) > 0);
});
