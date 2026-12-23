import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let win: Window;
let cover: typeof import('../src/place-cover.ts');

before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'SVGElement', 'Image']) {
    globals[key] = (win as unknown as Record<string, unknown>)[key];
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true },
  });
  cover = await server.ssrLoadModule('/src/place-cover.ts') as typeof cover;
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

type Place = import('../src/places.ts').Place;
const place = (extra: Partial<Place> = {}) => ({ id: 'osm:node:1', name: 'Harbour Light Cafe', kind: 'cafe', point: [-30, 0], ...extra }) as Place;

function page() {
  const detail = win.document.createElement('section');
  const heading = win.document.createElement('h2');
  const preview = win.document.createElement('div');
  const full = win.document.createElement('div');
  full.id = 'full';
  preview.hidden = full.hidden = true;
  detail.append(heading, preview, full);
  win.document.body.replaceChildren(detail);
  return { detail, heading, preview, full } as unknown as Record<'detail' | 'heading' | 'preview' | 'full', HTMLElement>;
}

test('a business with no photo gets a placeholder sign above its name', () => {
  const { renderPlaceCover } = cover.createPlaceCover({ openPhotos: () => {} });
  const { detail, heading } = page();
  renderPlaceCover(heading, place(), []);
  assert.ok(detail.firstElementChild?.classList.contains('detail-cover-placeholder'));
  assert.equal(detail.firstElementChild?.getAttribute('aria-hidden'), 'true');
});

test('a place that is not a business gets no placeholder', () => {
  const { renderPlaceCover } = cover.createPlaceCover({ openPhotos: () => {} });
  const { detail, heading } = page();
  renderPlaceCover(heading, place({ kind: 'bench' }), []);
  assert.equal(detail.firstElementChild, heading);
});

test('a photo becomes a button that opens the photos, once it has loaded', () => {
  const opened: string[] = [];
  const { renderPlaceCover } = cover.createPlaceCover({ openPhotos: (shown) => { opened.push(shown.name); } });
  const { detail, heading } = page();
  renderPlaceCover(heading, place(), [{ url: 'https://upload.wikimedia.org/a.jpg', source: 'Wikimedia Commons', author: 'A', license: 'CC BY 4.0' }]);
  const button = detail.querySelector<HTMLButtonElement>('.detail-photo')!;
  assert.equal(button.getAttribute('aria-label'), 'See photos of Harbour Light Cafe');
  assert.equal(button.disabled, true);
  button.disabled = false;
  button.click();
  assert.deepEqual(opened, ['Harbour Light Cafe']);
});

test('an OpenStreetMap description shows its first sentence and opens in full', () => {
  const { renderPlaceDescription } = cover.createPlaceCover({ openPhotos: () => {} });
  const { preview, full } = page();
  let read = 0;
  renderPlaceDescription(preview, full, place({ description: 'A small café by the harbour. It opened in 1920.' }), undefined, () => { read++; });
  assert.equal(preview.hidden, false);
  assert.equal(preview.querySelector('p')!.textContent, 'A small café by the harbour.');
  assert.equal(full.querySelector('.detail-description-text')!.textContent, 'A small café by the harbour. It opened in 1920.');
  assert.equal(full.querySelector('.detail-description-credit'), null);
  preview.querySelector<HTMLButtonElement>('.detail-read-more')!.click();
  assert.equal(read, 1);
});

test('a Wikipedia excerpt is credited with its licence', () => {
  const { renderPlaceDescription } = cover.createPlaceCover({ openPhotos: () => {} });
  const { preview, full } = page();
  renderPlaceDescription(preview, full, place(), { text: 'A lighthouse cafe.', project: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Harbour_Light' }, () => {});
  assert.match(full.querySelector('.detail-description-credit')!.textContent!, /^Excerpt from Wikipedia · CC BY-SA 4\.0$/);
});

test('a Wikipedia excerpt in another language is shown too', () => {
  const { renderPlaceDescription } = cover.createPlaceCover({ openPhotos: () => {} });
  const { full } = page();
  renderPlaceDescription(win.document.createElement('div') as unknown as HTMLElement, full, place(), { text: 'Un café.', project: 'Wikipedia', url: 'https://fr.wikipedia.org/wiki/Harbour_Light' }, () => {});
  assert.equal(full.querySelector('.detail-description-text')!.textContent, 'Un café.');
});

test('an excerpt from an unexpected address is left out', () => {
  const { renderPlaceDescription } = cover.createPlaceCover({ openPhotos: () => {} });
  const { preview, full } = page();
  for (const url of ['https://example.com/wiki/Harbour', 'https://fr.wikipedia.org.example.com/wiki/Harbour', 'https://evil.wikipedia.org/wiki/Harbour']) {
    renderPlaceDescription(preview, full, place(), { text: 'Spam', project: 'Wikipedia', url }, () => {});
  }
  assert.equal(preview.hidden, true);
  assert.equal(full.childElementCount, 0);
});
