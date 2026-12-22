import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// The viewer and its zoom run on the photo viewer's own markup from index.html.
let server: ViteDevServer;
let win: Window;
let zoomModule: typeof import('../src/photo-zoom.ts');
let viewerModule: typeof import('../src/photo-viewer.ts');
const markup = /<dialog id="photo-viewer"[\s\S]*?<\/dialog>/.exec(readFileSync(new URL('../index.html', import.meta.url), 'utf8'))![0];

before(async () => {
  win = new Window({ url: 'http://127.0.0.1:5173/', width: 1200, height: 800 });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'location', 'localStorage', 'HTMLElement', 'HTMLImageElement', 'ResizeObserver', 'KeyboardEvent']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  globals.matchMedia = win.matchMedia.bind(win);
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true } });
  zoomModule = await server.ssrLoadModule('/src/photo-zoom.ts') as typeof zoomModule;
  viewerModule = await server.ssrLoadModule('/src/photo-viewer.ts') as typeof viewerModule;
});
after(async () => {
  await server?.close();
  await win.happyDOM.close();
});
beforeEach(() => { win.document.body.innerHTML = markup + '<button id="trigger">Photos</button>'; });

const byId = <T extends HTMLElement>(id: string) => win.document.getElementById(id) as unknown as T;
/** Gives an element a size, as layout would. */
function sized(element: HTMLElement, width: number, height: number) {
  Object.defineProperty(element, 'clientWidth', { value: width, configurable: true });
  Object.defineProperty(element, 'clientHeight', { value: height, configurable: true });
}
function photoImage(width = 1600, height = 1200) {
  const image = win.document.createElement('img') as unknown as HTMLImageElement;
  Object.defineProperty(image, 'naturalWidth', { value: width });
  Object.defineProperty(image, 'naturalHeight', { value: height });
  return image;
}
const scaleOf = (image: HTMLImageElement) => Number(/scale\(([\d.]+)\)/.exec(image.style.transform)?.[1] ?? 1);

test('zoom goes in up to four times and back out to the whole photo, and a new photo starts whole', () => {
  const stage = byId('photo-viewer-stage');
  sized(stage, 800, 600);
  const zoomIn = byId<HTMLButtonElement>('photo-zoom-in');
  const zoomOut = byId<HTMLButtonElement>('photo-zoom-out');
  const show = zoomModule.createPhotoZoom(stage, byId('photo-viewer-navigator'), zoomIn, zoomOut);
  const image = photoImage();
  show(image);
  assert.equal(zoomOut.disabled, true, 'the whole photo is as far out as it goes');
  assert.equal(zoomIn.disabled, false);
  for (let press = 0; press < 10 && !zoomIn.disabled; press++) zoomIn.click();
  assert.equal(scaleOf(image), 4);
  assert.equal(zoomIn.disabled, true);
  assert.equal(byId('photo-viewer-navigator').hidden, false, 'a zoomed photo shows where you are in it');
  for (let press = 0; press < 10 && !zoomOut.disabled; press++) zoomOut.click();
  assert.equal(scaleOf(image), 1);
  zoomIn.click();
  const next = photoImage();
  show(next);
  assert.equal(scaleOf(next), 1);
  assert.equal(zoomOut.disabled, true);
});

const photo = (name: string) => ({
  url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${name}`, source: `https://commons.wikimedia.org/wiki/File:${name}`,
  author: 'Sam', license: 'CC0',
});

function viewer() {
  const options = { theme: () => 'light' as const, copyLink: () => {}, showMap: () => {}, exit: () => {}, search: () => {} };
  return viewerModule.createPhotoViewer(options as never);
}

test('previous and next go round from the last photo to the first and back', () => {
  const { open, dialog } = viewer();
  const trigger = byId<HTMLButtonElement>('trigger');
  open({ id: 'osm:node/1', name: 'Harbour Café', kind: 'cafe', point: [0, 0] }, [photo('A.jpg'), photo('B.jpg'), photo('C.jpg')], trigger);
  const position = () => byId('photo-position').textContent;
  assert.equal(dialog.open, true);
  assert.equal(position(), '1 of 3');
  byId('photo-previous').click();
  assert.equal(position(), '3 of 3');
  byId('photo-next').click();
  assert.equal(position(), '1 of 3');
  // Arrow keys move too, except while typing a search.
  dialog.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }) as unknown as Event);
  assert.equal(position(), '2 of 3');
  byId('photo-viewer-query').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }) as unknown as Event);
  assert.equal(position(), '2 of 3');
  dialog.close();
});

test('one photo has no previous or next, and the viewer starts where it was asked to', () => {
  const { open, dialog } = viewer();
  const trigger = byId<HTMLButtonElement>('trigger');
  open({ id: 'osm:node/2', name: 'Lookout', kind: 'viewpoint', point: [0, 0] }, [photo('Only.jpg')], trigger);
  assert.equal(byId('photo-viewer-controls').hidden, true);
  dialog.close();
  open({ id: 'osm:node/3', name: 'Bridge', kind: 'bridge', point: [0, 0] }, [photo('A.jpg'), photo('B.jpg')], trigger, 5);
  assert.equal(byId('photo-position').textContent, '2 of 2');
  dialog.close();
});

test('the button that opened the viewer has focus as it opens, so closing returns focus there', () => {
  const { open, dialog } = viewer();
  const trigger = byId<HTMLButtonElement>('trigger');
  // A modal dialog gives focus back to what had it when it opened; the browser does that part.
  let focusedAtOpen: Element | null = null;
  const showModal = dialog.showModal.bind(dialog);
  dialog.showModal = () => {
    focusedAtOpen = win.document.activeElement as unknown as Element;
    showModal();
  };
  open({ id: 'osm:node/4', name: 'Pier', kind: 'pier', point: [0, 0] }, [photo('A.jpg'), photo('B.jpg')], trigger);
  assert.equal(focusedAtOpen, trigger);
  byId('photo-viewer-back').click();
  assert.equal(dialog.open, false);
});
