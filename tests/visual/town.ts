import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';

// Opens the made-up town in fixtures/demo.osm.pbf, for every browser check that needs it.

const photo = readFileSync(join(import.meta.dirname, 'fixtures', 'photo.png'));
// Harbour Light Cafe, in the middle of the made-up town.
export const cafe = { lat: 0.0006, lon: 0.001 };

/** Opens the map over the town, with everything outside this server answered here, so no check needs the internet. */
export async function openTown(page: Page, view = `17/${cafe.lat}/${cafe.lon}`, query = '') {
  // Only Chromium knows these permissions; the other engines refuse the names.
  if (page.context().browser()?.browserType().name() === 'chromium') await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route(/\/api\/wayline\/v1\/places\/[^/]+\/photos(\?|$)/, (route) => route.fulfill({
    json: {
      source: { server: 'demo.wayline.test', name: 'Wayline demo' },
      id: 'osm:node:2',
      photos: [{
        url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a0/Wayline_demo_cafe.jpg/960px-Wayline_demo_cafe.jpg',
        page: 'https://commons.wikimedia.org/wiki/File:Wayline_demo_cafe.jpg',
        author: 'Wayline demo',
        license: 'CC0',
      }],
      attribution: [],
    },
  }));
  await page.route(/^https:\/\/(upload|thumb)\.wikimedia\.org\//, (route) => route.fulfill({ body: photo, contentType: 'image/png' }));
  await page.route((url) => url.hostname !== '127.0.0.1' && !/wikimedia\.org$/.test(url.hostname), (route) => route.abort());
  await page.goto(`./${query}#map=${view}`);
  await page.waitForFunction(() => typeof window.__waylineReady === 'function');
  await page.evaluate(() => window.__waylineReady?.());
}

/** Searches for the café and opens its place page. */
export async function openCafe(page: Page) {
  await page.locator('#search-input').fill('Harbour Light');
  const suggestion = page.locator('#live-search-matches li', { hasText: 'Harbour Light Cafe' }).first();
  page.on('console', (message) => { if (message.text().startsWith('DIAG')) console.log(message.text()); });
  await page.evaluate(() => {
    const say = (text: string) => console.log('DIAG', text, Math.round(performance.now()));
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'focusin', 'input']) {
      document.addEventListener(type, (event) => say(type + ' ' + (event.target as Element).nodeName + '#' + (event.target as Element).id + ' ' + ((event.target as Element).closest('button')?.textContent?.slice(0, 24) ?? '') + ' ' + (event.target as Element).isConnected), true);
    }
    new MutationObserver((records) => say('list ' + records.map((r) => '+' + r.addedNodes.length + '-' + r.removedNodes.length).join(' ')))
      .observe(document.getElementById('live-search-matches')!, { childList: true });
  });
  await suggestion.click();
  await page.waitForTimeout(1500);
  console.log('DIAG after', await page.locator('#place-detail').isVisible(), await page.locator('#live-search-matches').isVisible(), await page.locator('#search-input').inputValue());
  const detail = page.locator('#place-detail');
  await expect(detail.getByRole('heading', { name: 'Harbour Light Cafe' })).toBeVisible();
  return detail;
}

/** Makes a Wayline account on the demo server and signs the page in to it. */
export async function signUp(page: Page) {
  const username = 'checker' + crypto.randomUUID().slice(0, 8);
  const created = await page.request.post('api/account/register', {
    data: { username, password: 'a long enough password' },
  });
  expect(created.ok()).toBe(true);
  await page.reload();
  await page.waitForFunction(() => typeof window.__waylineReady === 'function');
  await page.evaluate(() => window.__waylineReady?.());
  await expect(page.locator('#account-button')).toHaveAccessibleName(`Account: ${username}`);
  return username;
}

/** Opens the town in a browser where the map can't start, so there is no map to wait for. */
export async function openTownWithoutMap(page: Page) {
  // The map replaces this stand-in when it starts, so openTown's wait ends at once only without one.
  await page.addInitScript(() => { window.__waylineReady = async () => {}; });
  await openTown(page);
  await expect(page.locator('#map[data-renderer="none"]')).toBeAttached();
}

/** A location source the test moves by hand, since a browser's own stand-in has no speed. */
export async function driver(page: Page) {
  await page.addInitScript(() => {
    let tell: PositionCallback | undefined;
    Object.defineProperty(navigator, 'geolocation', { value: {
      watchPosition: (callback: PositionCallback) => { tell = callback; return 1; },
      getCurrentPosition: () => undefined,
      clearWatch: () => { tell = undefined; },
    } });
    (window as unknown as { drive: (at: number[], speed: number) => void }).drive = ([longitude, latitude], speed) =>
      tell?.({ coords: { longitude, latitude, speed, accuracy: 5, heading: null }, timestamp: Date.now() } as unknown as GeolocationPosition);
  });
  return (at: number[], speed: number) => page.evaluate(([to, pace]) =>
    (window as unknown as { drive: (at: number[], speed: number) => void }).drive(to as number[], pace as number), [at, speed] as const);
}

/** Plans the drive along Main Street to Harbour Road and starts guidance. */
export async function startDrive(page: Page) {
  const stops = ['0.020000,0.020898||Main Street', '0.014610,0.037966||Harbour Road'];
  await page.goto('./#' + new URLSearchParams([...stops.map((stop) => ['stop', stop]), ['mode', 'car']]).toString());
  await page.getByRole('button', { name: 'Start', exact: true }).first().click();
  return page.getByRole('region', { name: 'Turn-by-turn guidance' });
}

/** Makes the limit on Main Street drop to 30 half way along, at 0.024492 east. */
export async function slowerMainStreet(page: Page) {
  await page.route('**/api/wayline/v1/routes/navigation', async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { routes: { legs: { annotation: { maxspeed: object[] } }[] }[] };
    body.routes[0].legs[0].annotation.maxspeed[1] = { speed: 30, unit: 'km/h' };
    await route.fulfill({ response, json: body });
  });
}
