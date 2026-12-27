import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

type Place = import('../src/places.ts').Place;
let win: Window;
let server: ViteDevServer;
let placeDetail: typeof import('../src/place-detail.ts');
let placeRows: typeof import('../src/place-rows.ts');
let placeCover: typeof import('../src/place-cover.ts');
let placeTabs: typeof import('../src/place-tabs.ts');

before(async () => {
  win = new Window({ url: 'http://localhost/' });
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'Image', 'localStorage', 'MutationObserver', 'ResizeObserver']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    value: class { observe() {} disconnect() {} },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'fetch', {
    value: async () => new Response(null, { status: 404 }),
    configurable: true,
    writable: true,
  });
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, hmr: false },
  });
  placeDetail = await server.ssrLoadModule('/src/place-detail.ts') as typeof placeDetail;
  placeRows = await server.ssrLoadModule('/src/place-rows.ts') as typeof placeRows;
  placeCover = await server.ssrLoadModule('/src/place-cover.ts') as typeof placeCover;
  placeTabs = await server.ssrLoadModule('/src/place-tabs.ts') as typeof placeTabs;
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

function setup(options: { origin?: Place; nearbyOpen?: boolean } = {}) {
  const calls = {
    closed: 0,
    directions: [] as Place[],
    nearby: [] as Place[],
    shared: [] as Place[],
    reviews: [] as Place[],
    opened: [] as Place[],
  };
  const rows = placeRows.createPlaceRows({
    copy: () => {},
    use24h: () => false,
    suggestHours: () => undefined,
    serverOpenState: async () => undefined,
  });
  const cover = placeCover.createPlaceCover({ openPhotos: () => {} });
  const tabs = placeTabs.createPlaceTabs({
    open: (place) => { calls.opened.push(place); },
    select: () => {},
    toTop: () => {},
    boardBack: (back) => back,
  });
  const render = placeDetail.createPlaceDetail({
    rows,
    cover,
    tabs,
    routeTime: (value) => {
      const el = document.createElement('time');
      el.textContent = value;
      return el;
    },
    timeIn: (value) => value,
    beginLoading: () => () => {},
    openTrip: () => {},
    close: () => { calls.closed += 1; },
    directionsTo: (place) => { calls.directions.push(place); },
    saveButton: () => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Save';
      return button;
    },
    nearbyControlsId: 'nearby-suggestions',
    openNearby: (place) => { calls.nearby.push(place); },
    bindNearbyTrigger: () => Boolean(options.nearbyOpen),
    share: (place) => { calls.shared.push(place); },
    openGallery: () => {},
    selectPlace: (place) => { calls.opened.push(place); },
    searchNearPlace: () => {},
    renderReviews: (_panel, place) => { calls.reviews.push(place); },
    areaOrigin: () => options.origin,
  });
  const detail = document.createElement('section');
  detail.id = 'place-detail';
  document.body.replaceChildren(detail);
  return { detail, render, calls };
}

test('renders place heading, actions, contact and about rows, accessibility badge and OSM links', () => {
  const { detail, render, calls } = setup({ nearbyOpen: true });
  const cafe: Place = {
    id: 'osm:node/42',
    name: 'Harbour Roasters',
    kind: 'cafe',
    point: [-123.12, 49.28],
    address: '100 Wharf St',
    website: 'https://example.org/roasters',
    phone: '+1 604 555 0199',
    aliases: ['The Roastery'],
    operator: 'Harbour Coffee Co.',
    wheelchair: 'yes',
  };

  render(detail, cafe, [], undefined);

  assert.equal(detail.getAttribute('role'), 'region');
  assert.equal(detail.getAttribute('aria-labelledby'), 'place-detail-title');
  assert.equal(detail.querySelector('h2')?.textContent, 'Harbour Roasters');
  assert.equal(detail.hasAttribute('data-locality'), false);
  assert.deepEqual(calls.reviews, [cafe]);

  const overviewPanel = detail.querySelector<HTMLElement>('#place-detail-panel-overview')!;
  const overviewText = overviewPanel.textContent ?? '';
  assert.match(overviewText, /100 Wharf St/);
  assert.match(overviewText, /example\.org/);
  assert.match(overviewText, /\(604\) 555-0199/);
  assert.equal(overviewPanel.querySelector<HTMLAnchorElement>('a[href="https://example.org/roasters"]')?.textContent, 'example.org');

  const aboutPanel = detail.querySelector<HTMLElement>('#place-detail-panel-about')!;
  const aboutText = aboutPanel.textContent ?? '';
  assert.match(aboutText, /Also known as The Roastery/);
  assert.match(aboutText, /Operated by Harbour Coffee Co\./);
  assert.match(aboutText, /Wheelchair accessible/);

  const links = [...aboutPanel.querySelectorAll<HTMLAnchorElement>('.osm-links a')];
  assert.equal(links.length, 2);
  assert.equal(links[0].href, 'https://www.openstreetmap.org/node/42');
  assert.match(links[1].href, /^https:\/\/www\.openstreetmap\.org\/note\/new#map=17\/49\.28\/-123\.12$/);

  const badge = detail.querySelector<HTMLButtonElement>('.detail-accessibility')!;
  assert.ok(badge);
  badge.click();
  assert.equal(detail.dataset.tab, 'about');

  const nearbyButton = [...detail.querySelectorAll<HTMLButtonElement>('.detail-actions button')]
    .find((button) => button.textContent?.includes('Nearby'))!;
  assert.equal(nearbyButton.getAttribute('aria-controls'), 'nearby-suggestions');
  assert.equal(nearbyButton.getAttribute('aria-expanded'), 'true');
  nearbyButton.click();
  assert.deepEqual(calls.nearby, [cafe]);

  detail.querySelector<HTMLButtonElement>('.detail-close')?.click();
  assert.equal(calls.closed, 1);
});

test('shows coordinates in About and coordinate hash in OSM link when place has no address or OSM feature id', () => {
  const { detail, render } = setup();
  const viewpoint: Place = {
    id: 'pin:custom',
    name: 'Lookout Point',
    kind: 'viewpoint',
    point: [11.5761, 48.1372],
  };

  render(detail, viewpoint, [], undefined);

  const aboutPanel = detail.querySelector<HTMLElement>('#place-detail-panel-about')!;
  assert.match(aboutPanel.textContent ?? '', /48\.13720, 11\.57610/);
  const osmLink = aboutPanel.querySelector<HTMLAnchorElement>('.osm-links a')!;
  assert.equal(osmLink.href, 'https://www.openstreetmap.org/#map=17/48.1372/11.5761');
});

test('marks populated localities and wires Back to an area origin', () => {
  const regionOrigin: Place = { id: 'osm:relation/10', name: 'Fjord Region', kind: 'state', point: [5.3, 60.4] };
  const town: Place = { id: 'osm:relation/20', name: 'Portside', kind: 'town', point: [5.32, 60.39], address: 'Ignored on locality' };
  const { detail, render, calls } = setup({ origin: regionOrigin });

  render(detail, town, [], undefined);

  assert.equal(detail.hasAttribute('data-locality'), true);
  assert.equal(detail.hasAttribute('data-area-trail'), true);
  assert.equal(detail.querySelector('.detail-description-preview h3')?.textContent, 'Quick facts');
  assert.doesNotMatch(detail.querySelector('#place-detail-panel-overview')?.textContent ?? '', /Ignored on locality/);

  const back = detail.querySelector<HTMLButtonElement>('.detail-back')!;
  assert.equal(back.hidden, false);
  back.click();
  assert.deepEqual(calls.opened, [regionOrigin]);
});
