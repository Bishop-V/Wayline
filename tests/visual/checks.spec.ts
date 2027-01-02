import { expect, test, type Locator, type Page } from '@playwright/test';
import { mapPalette } from '../../src/map-palette';
import { poiSymbol } from '../../src/poi-symbols';
import { encodePolyline } from '../../src/navigation-core';
import { cafe, driver, openCafe, openTown, openTownWithoutMap, signUp, slowerMainStreet, startDrive } from './town';

// Checks of things people have seen break, against the made-up town in fixtures/demo.osm.pbf, at desktop and phone
// size. They check what shows and where it sits, never pixels.

/** Asserts that the whole of the element is on screen. */
async function onScreen(page: Page, locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box, 'the element has a box').not.toBeNull();
  expect(viewport).not.toBeNull();
  if (!box || !viewport) return;
  expect(box.x, 'left edge on screen').toBeGreaterThanOrEqual(-1);
  expect(box.y, 'top edge on screen').toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width, 'right edge on screen').toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height, 'bottom edge on screen').toBeLessThanOrEqual(viewport.height + 1);
}

/**
 * Counts the pixels of one colour that the map canvas draws, with everything else on the page hidden, in the whole
 * window or in one element's box. `slack` is how far off each channel may be.
 */
async function mapPixels(page: Page, colour: string, within?: Locator, slack = 2) {
  const box = await within?.boundingBox();
  if (within && !box) return 0;
  const shot = await page.screenshot({
    scale: 'css', ...(box ? { clip: box } : {}),
    style: 'body * { visibility: hidden !important } canvas.maplibregl-canvas { visibility: visible !important }',
  });
  return page.evaluate(async ({ png, colour, slack }) => {
    const bytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    const wanted = [1, 3, 5].map((start) => parseInt(colour.slice(start, start + 2), 16));
    let found = 0;
    for (let at = 0; at < data.length; at += 4) {
      if (wanted.every((value, part) => Math.abs(data[at + part] - value) <= slack)) found++;
    }
    return found;
  }, { png: shot.toString('base64'), colour, slack });
}

/** The invisible button over one of the map's pins, there for the keyboard. */
const pin = (page: Page, name: string) => page.locator(`.map-pin-key[aria-label="${name}"]`);

/** The scale bar's text and length, which change with the zoom. */
const scale = (page: Page) => page.locator('#map-scale').evaluate((node) =>
  `${node.textContent} ${Math.round(node.firstElementChild!.getBoundingClientRect().width)}`);

test('main roads between towns show on the zoomed-out map', async ({ page }) => {
  page.on('console', (message) => console.log('DIAG console', message.type(), message.text().slice(0, 300)));
  page.on('pageerror', (error) => console.log('DIAG pageerror', String(error).slice(0, 300)));
  page.on('response', (response) => { if (response.url().includes('main-roads')) console.log('DIAG response', response.status(), response.url().split('/').pop(), response.request().headers().range); });
  // The demo basemap is blank, so these can only come from the server's main roads file.
  for (const zoom of [5, 6, 7]) {
    await openTown(page, `${zoom}/0.3/0`);
    await page.waitForTimeout(3000);
    for (const slack of [24, 60, 100]) console.log('DIAG count', zoom, slack, await mapPixels(page, mapPalette('light').highway, undefined, slack));
    const shot = await page.screenshot({ scale: 'css', style: 'body * { visibility: hidden !important } canvas.maplibregl-canvas { visibility: visible !important }' });
    console.log('DIAG png', zoom, shot.toString('base64'));
    console.log('DIAG colour', mapPalette('light').highway, await page.evaluate(() => JSON.stringify([window.devicePixelRatio, document.querySelector('canvas.maplibregl-canvas')?.getBoundingClientRect(), (document.querySelector('canvas.maplibregl-canvas') as HTMLCanvasElement).width])));
    // The line is so thin here that its edges blend into the land, hence the wider match.
    await expect.poll(() => mapPixels(page, mapPalette('light').highway, undefined, 24), { message: `a highway at zoom ${zoom}` })
      .toBeGreaterThan(150);
  }
});

test('streets keep their sidewalks when the server can’t work them out', async ({ page }) => {
  await page.route('**/maps/streets/**', (route) => route.abort());
  // The demo basemap is blank, so the sidewalk comes from the street markings.
  const { lon, lat } = cafe;
  await page.route('**/street-markings/*.json', (route) => route.fulfill({ json: route.request().url().endsWith('cells.json')
    ? { size: 0.05, cells: ['0_0'] }
    : { type: 'FeatureCollection', features: [{
      type: 'Feature', properties: { marking: 'sidewalk', surface: 'brick' },
      geometry: { type: 'LineString', coordinates: [[lon - 0.0008, lat - 0.0003], [lon + 0.0008, lat - 0.0003]] },
    }] } }));
  await openTown(page, `18/${lat}/${lon}`);
  await expect.poll(() => mapPixels(page, mapPalette('light').surfaces.brick[0])).toBeGreaterThan(500);
});

test('place pins show once the page has loaded, without moving the map', async ({ page }) => {
  await openTown(page);
  const cafePin = pin(page, 'Harbour Light Cafe');
  await expect.poll(() => mapPixels(page, poiSymbol('cafe').color, cafePin)).toBeGreaterThan(20);
});

test('pins reach every corner of a crowded district', async ({ page }) => {
  // 2,500 shops share one square of the server's place list, which answers with at most 500 at once.
  await openTown(page, '14.5/0.125/0.125');
  const view = page.viewportSize()!;
  // The corners are the furthest from the middle of the square, so they empty first if only one answer is used.
  await expect.poll(() => page.locator('.map-pin-key').evaluateAll((pins, { width, height }) => {
    const boxes = pins.map((node) => node.getBoundingClientRect());
    return ['top left', 'top right', 'bottom left', 'bottom right'].filter((corner) => !boxes.some((box) =>
      (corner.endsWith('left') ? box.x < 200 : box.right > width - 200) &&
      (corner.startsWith('top') ? box.y < 200 : box.bottom > height - 200)));
  }, view), { message: 'corners of the view with no pin' }).toEqual([]);
  await expect.poll(() => mapPixels(page, poiSymbol('supermarket').color)).toBeGreaterThan(500);
});

test('searching a category puts its places on the map', async ({ page }) => {
  // Too far out for a café to have a pin of its own.
  await openTown(page, `13/${cafe.lat}/${cafe.lon}`);
  const cafePin = pin(page, 'Harbour Light Cafe');
  await expect(cafePin).toHaveCount(0);
  await page.locator('button[data-category="coffee"]').click();
  await expect.poll(() => mapPixels(page, poiSymbol('cafe').color, cafePin), { message: 'the café’s pin' })
    .toBeGreaterThan(20);
});

test('a search from somewhere else does not carry the map to the server’s own region', async ({ page }) => {
  // Far outside the small square the demo server says it covers, around 0°, 0°.
  await openTown(page, '15/10/10');
  // Two branches of one chain, known only in the server's own region, far from what the map shows.
  await page.route(/\/api\/wayline\/v1\/search(\?|\/suggest)/, (route) => route.fulfill({
    json: {
      results: [0, 0.01].map((step, index) => ({ id: `osm:node:${900 + index}`, name: 'Parcel Shop', type: 'place', kind: 'shop', lat: step, lon: 0, areas: [] })),
      attribution: [],
    },
  }));
  const asked = page.waitForResponse(/\/api\/wayline\/v1\/search\?/);
  await page.locator('#search-input').fill('Parcel Shop');
  await page.locator('#search-input').press('Enter');
  await asked;
  await expect(page.locator('#explore-status')).toHaveText('No matches near here. These are farther away.');
  // Give a camera move, if one were coming, time to happen.
  await page.waitForTimeout(1500);
  const [, , at] = /map=([\d.]+)\/(-?[\d.]+)\/(-?[\d.]+)/.exec(page.url())!;
  expect(Number(at)).toBeCloseTo(10, 0);
});

for (const delay of [0, 3000]) test(`a first visit opens on the area the server says it covers, answering after ${delay} ms`, async ({ page }) => {
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
  // A slow answer arrives after the address has started following the map.
  await page.route(/\/api\/wayline\/v1\/meta/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, delay));
    await route.continue();
  });
  await page.goto('./');
  // The address follows the map: from the whole world to the small square the demo server states, around 0°, 0°.
  await expect.poll(() => Number(/map=([\d.]+)\//.exec(page.url())?.[1] ?? 0)).toBeGreaterThan(8);
  const [, , lat, lon] = /map=([\d.]+)\/(-?[\d.]+)\/(-?[\d.]+)/.exec(page.url())!;
  expect(Math.abs(Number(lat))).toBeLessThan(0.05);
  expect(Math.abs(Number(lon))).toBeLessThan(0.05);
});

test('a server’s site credits its own server’s timetables', async ({ page }) => {
  await openTown(page);
  // The server's answer arrives after the page's own wording is in place.
  await expect(page.locator('#transit-provenance')).toContainText('Timetables by Demo Town Transit.');
  await expect(page.locator('#about')).not.toContainText('Calgary');
});

test('a search typed before the map has loaded looks from where the person last was', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('wayline:last-view', JSON.stringify({ center: [20, 10], zoom: 12 })));
  // The map's code never arrives, so the search is made without a map.
  await page.route(/\/map-view[^/]*\.js$/, () => {});
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  const asked = page.waitForRequest(/\/api\/wayline\/v1\/search\/suggest\?/);
  await page.locator('#search-input').fill('Parcel Shop');
  const params = new URL((await asked).url()).searchParams;
  expect([params.get('lat'), params.get('lon')]).toEqual(['10.00', '20.00']);
});

test('choosing a search result opens the place without zooming', async ({ page }) => {
  await openTown(page, `15/${cafe.lat}/${cafe.lon}`);
  const before = await scale(page);
  const detail = await openCafe(page);
  await page.evaluate(() => window.__waylineReady?.());
  await expect(detail).toBeVisible();
  // A zoom is animated, so give one time to show before reading the scale again.
  await page.waitForTimeout(1500);
  expect(await scale(page), 'after a suggestion').toBe(before);
});

test('choosing a place in the list of results opens it without zooming', async ({ page }) => {
  await openTown(page, `15/${cafe.lat}/${cafe.lon}`);
  await page.locator('button[data-category="coffee"]').click();
  const card = page.locator('#results-panel').getByText('Harbour Light Cafe', { exact: true }).filter({ visible: true }).first();
  await expect(card).toBeVisible();
  await page.evaluate(() => window.__waylineReady?.());
  await page.waitForTimeout(1500);
  const listed = await scale(page);
  await card.click();
  await expect(page.locator('#place-detail').getByRole('heading', { name: 'Harbour Light Cafe' })).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await scale(page), 'after a result in the list').toBe(listed);
});

test('“Search this area” comes up only once the map has moved from the results', async ({ page }) => {
  await openTown(page, `15/${cafe.lat}/${cafe.lon}`);
  await page.locator('button[data-category="coffee"]').click();
  await expect(page.locator('#results-panel').getByText('Harbour Light Cafe', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await page.evaluate(() => window.__waylineReady?.());
  await page.waitForTimeout(1500);
  const button = page.getByRole('button', { name: 'Search this area' });
  await expect(button).toBeHidden();
  await page.locator('.maplibregl-canvas').focus();
  await page.keyboard.press('ArrowRight');
  await expect(button).toBeVisible();
  await button.click();
  await expect(button).toBeHidden();
});

test('search suggestions open on screen', async ({ page }) => {
  await openTown(page);
  await page.locator('#search-input').fill('Harb');
  const suggestion = page.locator('#live-search-matches li', { hasText: 'Harbour Light Cafe' }).first();
  await onScreen(page, suggestion);
});

test('a place page shows its photo at the top', async ({ page }) => {
  await openTown(page);
  const detail = await openCafe(page);
  const image = detail.locator('.detail-photo img').first();
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth > 0)).toBe(true);
  const title = await detail.getByRole('heading', { name: 'Harbour Light Cafe' }).elementHandle();
  // Both read at the same moment, as on a phone the sheet may still be sliding up.
  const [photoBottom, titleTop] = await image.evaluate(
    (photo, heading) => [photo.getBoundingClientRect().bottom, heading!.getBoundingClientRect().top], title,
  );
  expect(photoBottom, 'the photo sits above the name').toBeLessThanOrEqual(titleTop + 1);
});

test('Add photo leads to the upload page on Commons when the site has no Wikimedia app', async ({ page }, testInfo) => {
  await openTown(page);
  const detail = await openCafe(page);
  const add = detail.getByRole('button', { name: 'Add photo' });
  await add.scrollIntoViewIfNeeded();
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'Add a photo of Harbour Light Cafe' });
  await expect(dialog).toContainText('uploaded on Wikimedia Commons');
  const link = dialog.getByRole('link', { name: 'Continue to Commons' });
  await expect(link).toHaveAttribute('href', /^https:\/\/commons\.wikimedia\.org\/wiki\/Special:UploadWizard\?caption=Harbour\+Light\+Cafe&/);
  await expect(link).toHaveAttribute('target', '_blank');
  await page.screenshot({ path: testInfo.outputPath('add-photo.png') });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(add).toBeFocused();
});

test('reviews show a picture, stars and the date, with their source behind an info button', async ({ page }, testInfo) => {
  const by = { license: 'CC-BY-4.0', issued: '2026-12-15T12:00:00Z' };
  await page.route(/\/api\/wayline\/v1\/places\/[^/]+\/reviews(\?|$)/, (route) => route.fulfill({
    json: {
      reviews: [
        { ...by, signature: 'one', nickname: 'Ash', rating: 100, opinion: 'Been going here for years, lovely place.' },
        { ...by, signature: 'two', rating: 70, opinion: 'Good coffee, small room.\nCome early at weekends.' },
        { ...by, signature: 'three', nickname: '李小龙', rating: 40 },
        { ...by, signature: 'four', nickname: 'Someone with quite a long name for a narrow panel', opinion: 'No rating from me.', issued: undefined },
      ],
    },
  }));
  await openTown(page);
  const detail = await openCafe(page);
  await detail.getByRole('tab', { name: 'Reviews' }).click();
  const reviews = detail.locator('.detail-review-list > li');
  await expect(reviews).toHaveCount(4);
  const first = reviews.filter({ hasText: 'lovely place' });
  await expect(first.locator('.detail-review-picture')).toHaveText('A');
  await expect(first.getByRole('img', { name: '5 out of 5 stars' })).toBeVisible();
  // Stars once had no icon behind them and drew nothing, so look for the shape itself.
  await expect(detail.locator('.detail-review-summary .detail-review-stars path')).toHaveCount(5);
  const person = reviews.filter({ hasText: 'Good coffee' }).locator('.detail-review-picture .lucide-user');
  await expect(person.locator('path')).toBeVisible();
  await expect(person, 'the person stands out from its circle').toHaveCSS('color', 'rgb(255, 255, 255)');
  const panelElement = await detail.elementHandle();
  for (const review of await reviews.all()) {
    // All read at the same moment, since the panel may still be sliding in.
    const [panel, picture, name, info] = await review.evaluate((node, panelNode) => [
      panelNode!, ...['.detail-review-picture', 'strong', '.credit-button'].map((part) => node.querySelector(part)!),
    ].map((element) => {
      const { x, width, height } = element.getBoundingClientRect();
      return { x, width, height };
    }), panelElement);
    expect(picture.width, 'the picture is a circle').toBeCloseTo(picture.height, 0);
    expect(picture.x + picture.width, 'the name sits beside the picture').toBeLessThan(name.x);
    expect(name.x + name.width, 'the name stays clear of the info button').toBeLessThanOrEqual(info.x + 1);
    expect(info.x + info.width, 'the info button stays in the panel').toBeLessThanOrEqual(panel.x + panel.width + 1);
  }
  const source = first.getByRole('link', { name: 'Original on Mangrove' });
  await expect(source).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath('reviews-light.png') });
  await first.getByRole('button', { name: /^Source and licence/ }).click();
  await expect(source).toBeVisible();
  await expect(first.getByRole('link', { name: 'CC BY 4.0' })).toBeVisible();
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.screenshot({ path: testInfo.outputPath('reviews-dark-source-open.png') });
});

test('a review by a linked key can be edited and deleted by its signed-in owner', async ({ page, browserName }) => {
  const mine = 'linked-key';
  await page.route(/\/api\/wayline\/v1\/places\/[^/]+\/reviews(\?|$)/, (route) => route.fulfill({
    json: { reviews: [{ signature: 'one', license: 'CC-BY-4.0', issued: '2026-12-15T12:00:00Z', kid: mine, rating: 80, opinion: 'Mine.' }] },
  }));
  // Like the server, which names a reviewer as your own only when the request carries your session.
  await page.route('**/api/wayline/v1/reviewers/pictures', async (route) => {
    // WebKit leaves the cookie out of an intercepted request's headers, so there the browser's own jar answers.
    const signedIn = browserName === 'webkit'
      ? (await page.context().cookies()).length > 0
      : !!(await route.request().allHeaders()).cookie;
    await route.fulfill({ json: { pictures: [], own: signedIn ? [mine] : [] } });
  });
  const current = { key: {}, publicKey: 'current-key', addedAt: '2026-12-01T12:00:00Z' };
  await page.route('**/api/account/review-key', (route) => route.fulfill({
    json: { current, old: [] }, headers: { 'X-Wayline-Accounts': '1' },
  }));
  await openTown(page);
  const detail = await openCafe(page);
  await detail.getByRole('tab', { name: 'Reviews' }).click();
  const review = detail.locator('.detail-review-list > li').filter({ hasText: 'Mine.' });
  await expect(review).toBeVisible();
  await expect(review.getByRole('button', { name: 'Edit' })).toBeHidden();

  // Signing in draws the open place's reviews again. The page isn't reloaded, so the place stays open.
  const username = 'checker' + crypto.randomUUID().slice(0, 8);
  const password = 'a long enough password';
  expect((await page.request.post('api/account/register', { data: { username, password } })).ok()).toBe(true);
  await page.context().clearCookies();
  // Opening the dialog asks who is signed in. The answer is held until the form is filled in, as on a slow connection.
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/account/me', async (route) => { await held; await route.continue(); });
  await page.locator('#account-button').click();
  const account = page.locator('#account');
  await account.getByLabel('Username').fill(username);
  await account.getByLabel('Password').fill(password);
  const answered = page.waitForResponse('**/api/account/me');
  answer();
  await (await answered).finished();
  await expect(account.getByLabel('Username')).toHaveValue(username);
  await account.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('#account-button')).toHaveAccessibleName(`Account: ${username}`);
  await page.keyboard.press('Escape');
  await expect(review.getByRole('button', { name: 'Edit' })).toBeVisible();
  await expect(review.getByRole('button', { name: 'Delete' })).toBeVisible();
});

test('weather keeps its source behind an info button, on a town page and in This area', async ({ page }, testInfo) => {
  await page.route(/\/api\/wayline\/v1\/weather(\?|$)/, (route) => route.fulfill({
    json: { temperature_c: -4.6, symbol: 'partlycloudy_day', attribution: [] },
  }));
  await openTown(page);
  await page.locator('#search-input').click();
  const area = page.locator('#area-weather');
  await expect(area).toBeVisible();
  await expect(area.locator('#area-weather-temperature')).toHaveText('-5°C');
  await expect(area.getByRole('link', { name: 'MET Norway' })).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath('this-area.png') });
  await area.getByRole('button', { name: 'Forecast source and licence' }).click();
  await expect(area.getByRole('link', { name: 'MET Norway' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('this-area-source-open.png') });

  await page.route(/\/api\/wayline\/v1\/search\/suggest\?/, (route) => route.fulfill({
    json: {
      results: [{ id: 'osm:node:1', type: 'place', name: 'Fernhollow', kind: 'town', lat: 25.03, lon: 121.56, areas: [], found_in: 'index', score: 1 }],
      attribution: [],
    },
  }));
  await page.locator('#search-input').fill('Fernhollow');
  await page.locator('#live-search-matches li', { hasText: 'Fernhollow' }).first().click();
  const detail = page.locator('#place-detail');
  await expect(detail.getByRole('heading', { name: 'Fernhollow', exact: true })).toBeVisible();
  const weather = detail.locator('.locality-weather');
  await expect(weather).toContainText('-5°C');
  // The town is eight hours from the clock this browser runs on, and shows its own time with no zone named.
  const stamp = weather.locator('time');
  const theirs = await stamp.evaluate((node: HTMLTimeElement) => new Intl.DateTimeFormat('en-CA', {
    hour: 'numeric', minute: '2-digit', hourCycle: 'h12', timeZone: 'Asia/Taipei',
  }).format(Date.parse(node.dateTime)));
  await expect(stamp).toHaveText(theirs);
  await expect(weather.getByRole('link', { name: 'MET Norway' })).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath('town-weather.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('town-weather-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  await weather.getByRole('button', { name: 'Forecast source and licence' }).click();
  await expect(weather.getByRole('link', { name: 'CC BY 4.0' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('town-weather-source-open.png') });
});

test('right-click opens the menu for the spot that was clicked', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Phones open this menu with a long press, which a test browser can’t send.');
  await openTown(page);
  const box = await page.locator('#map canvas').first().boundingBox();
  expect(box).not.toBeNull();
  if (!box) return;
  const read = async (x: number, y: number) => {
    await page.mouse.click(x, y, { button: 'right' });
    const coordinates = page.locator('.map-context-menu .map-context-coordinates');
    await onScreen(page, page.locator('.map-context-menu'));
    const [lat, lon] = (await coordinates.innerText()).split(',').map(Number);
    await page.keyboard.press('Escape');
    await expect(page.locator('.map-context-menu')).toBeHidden();
    return { lat, lon };
  };
  const middle = await read(box.x + box.width / 2, box.y + box.height / 2);
  expect(Math.abs(middle.lat - cafe.lat)).toBeLessThan(0.0002);
  expect(Math.abs(middle.lon - cafe.lon)).toBeLessThan(0.0002);
  // 200 pixels to the right at zoom 17 is about 0.001 degrees east here.
  const right = await read(box.x + box.width / 2 + 200, box.y + box.height / 2);
  expect(right.lon - middle.lon).toBeGreaterThan(0.0007);
  expect(Math.abs(right.lat - middle.lat)).toBeLessThan(0.0002);
});

test('travel time follows a spot clicked on the map, and its box keeps clear of the pin’s card', async ({ page }, testInfo) => {
  const asked: number[][] = [];
  await page.route('**/api/wayline/v1/isochrones', (route) => {
    const { center: [lon, lat] } = route.request().postDataJSON() as { center: [number, number] };
    asked.push([lon, lat]);
    const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([x, y]) => [lon + x * 0.0008, lat + y * 0.0008]);
    return route.fulfill({ json: {
      type: 'FeatureCollection', attribution: [],
      features: [{ type: 'Feature', properties: { contour: 30 }, geometry: { type: 'Polygon', coordinates: [ring] } }],
    } });
  });
  await openTown(page);
  await page.locator('#map-type-toggle').focus();
  await page.locator('#map-layer-quick').getByText('More').dispatchEvent('click');
  await page.locator('#map-details-panel').getByText('Travel time').click();
  const box = page.locator('#travel-time-bar');
  await expect(box).toContainText('Choose a place on the map');
  const map = await page.locator('#map').boundingBox();
  expect(map).not.toBeNull();
  if (!map) return;
  // Up and to the right of the café in the middle, where the town has nothing.
  await page.mouse.click(map.x + map.width * 0.8, map.y + map.height * 0.3);
  const card = page.locator('#dropped-pin');
  await expect(box).toContainText('Showing walking time around the dropped pin');
  expect(asked).toHaveLength(1);
  expect(asked[0][0]).toBeGreaterThan(cafe.lon);
  expect(asked[0][1]).toBeGreaterThan(cafe.lat);
  await onScreen(page, card);
  await onScreen(page, box);
  const [cardBox, barBox] = await Promise.all([card.boundingBox(), box.boundingBox()]);
  expect(cardBox && barBox && cardBox.y + cardBox.height <= barBox.y, 'the card sits above the box').toBe(true);
  await page.screenshot({ path: testInfo.outputPath('travel-time-dropped-pin.png') });
  await page.getByRole('button', { name: 'Close dropped pin' }).click();
  await expect(box).toContainText('Choose a place on the map');
});

test('“Save to a list” fits on screen, and Escape closes only it', async ({ page }) => {
  await openTown(page);
  const detail = await openCafe(page);
  await detail.getByRole('button', { name: /^Save/ }).first().click();
  const picker = page.getByRole('dialog', { name: /^Save Harbour Light Cafe to a list/ });
  await onScreen(page, picker);
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(detail.getByRole('heading', { name: 'Harbour Light Cafe' })).toBeVisible();
});

test('“Save to a list” keeps Done on screen as lists are added, and the lists scroll', async ({ page }, testInfo) => {
  await openTown(page);
  const detail = await openCafe(page);
  await detail.getByRole('button', { name: /^Save/ }).first().click();
  const picker = page.getByRole('dialog', { name: /^Save Harbour Light Cafe to a list/ });
  const name = picker.getByRole('textbox', { name: 'New list name' });
  for (let number = 1; number <= 8; number++) {
    await name.fill(`Weekend ${number}`);
    await name.press('Enter');
    await expect(picker.getByRole('status')).toHaveText(`Saved to Weekend ${number}.`);
  }
  await onScreen(page, picker);
  await onScreen(page, picker.getByRole('button', { name: 'Done' }));
  await onScreen(page, picker.getByRole('checkbox', { name: /Weekend 8/ }));
  const scrolls = await picker.getByRole('list').evaluate((list) => list.scrollHeight > list.clientHeight);
  expect(scrolls, 'the lists scroll').toBe(true);
  await page.screenshot({ path: testInfo.outputPath('save-picker-many-lists.png') });
});

test('the lists in the Saved panel have their icon beside the name, not lower or touching it', async ({ page }, testInfo) => {
  await openTown(page);
  await page.evaluate(() => document.querySelector<HTMLElement>('[data-view-link="saved"]')?.click());
  const rows = page.locator('.saved-list-row');
  await expect(rows.first()).toBeVisible();
  for (const row of await rows.all()) {
    // Both read at the same moment, as on a phone the panel may still be sliding up.
    const [badge, label] = await row.evaluate((node) => ['.saved-list-badge', '.result-label'].map((part) => {
      const { x, y, width, height } = node.querySelector(part)!.getBoundingClientRect();
      return { x, y, width, height };
    }));
    expect(Math.abs(badge.y + badge.height / 2 - (label.y + label.height / 2)), 'centred on the text').toBeLessThan(1.5);
    expect(label.x - (badge.x + badge.width), 'a clear gap before the text').toBeGreaterThanOrEqual(6);
  }
  await page.screenshot({ path: testInfo.outputPath('saved-lists.png') });
});

test('a new search takes the last selected place off the map', async ({ page }) => {
  await openTown(page, `17/${cafe.lat}/${cafe.lon}`);
  await openCafe(page);
  // The red of the pin that the selected place has.
  const selectedPin = () => mapPixels(page, '#ea4335', undefined, 8);
  await expect.poll(selectedPin).toBeGreaterThan(20);
  await page.locator('#search-input').fill('nothing by this name');
  await page.locator('#search-input').press('Enter');
  await expect(page.locator('#explore-status')).toContainText('Can’t find “nothing by this name”.');
  await expect.poll(selectedPin).toBe(0);
});

test('the account menu opens on screen', async ({ page }) => {
  await openTown(page);
  await signUp(page);
  const button = page.locator('#account-button');
  await button.click();
  const menu = page.locator('#account');
  await onScreen(page, menu);
  await expect(menu.getByRole('button', { name: 'Account settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
});

test('closing the sign-in dialog gives keyboard focus back', async ({ page }) => {
  await openTown(page);
  const button = page.locator('#account-button');
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#account')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
});

test('account settings are a page with sections, and Back leaves them one step at a time', async ({ page }, testInfo) => {
  await openTown(page);
  await signUp(page);
  // The address follows the map a moment after it settles.
  let map = '';
  await expect.poll(async () => {
    const before = page.url();
    await page.waitForTimeout(500);
    map = page.url();
    return map === before && map.includes('#map=');
  }).toBe(true);
  const phone = page.viewportSize()!.width <= 600;
  await page.locator('#account-button').click();
  const dialog = page.locator('#account');
  await dialog.getByRole('button', { name: 'Account settings' }).click();
  await expect(page).toHaveURL(/#account$/);
  const sections = dialog.getByRole('navigation', { name: 'Account settings' });
  await expect(sections.getByRole('link')).toHaveText(['Profile', 'Connected accounts', 'Synced lists', 'Sign-in and security']);
  // A phone shows the list first; a wide screen has room for the first section beside it.
  const heading = (name: string) => dialog.getByRole('heading', { name, level: 3 });
  await expect(heading('Profile')).toBeVisible({ visible: !phone });
  await sections.getByRole('link', { name: 'Connected accounts' }).click();
  await expect(page).toHaveURL(/#account=connections$/);
  await expect(heading('Connected accounts')).toBeVisible();
  await expect(sections).toBeVisible({ visible: !phone });
  await dialog.getByRole('button', { name: 'Set up Mangrove' }).click();
  await dialog.getByText('Use a key you already have').click();
  await expect(dialog.getByRole('button', { name: 'Use a Mangrove key file' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('connected-accounts.png') });

  await page.goBack();
  await expect(page).toHaveURL(/#account$/);
  await expect(sections).toBeVisible();
  await page.goBack();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(map);

  // Closed from inside, the settings take their steps out of the history with them.
  await page.goForward();
  await expect(sections).toBeVisible();
  await sections.getByRole('link', { name: 'Sign-in and security' }).click();
  await expect(heading('Sign-in and security')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(map);

  // Each section opens from its address alone, and the page's own Back button leads out of it.
  await page.goto('./#account=security');
  await page.reload();
  await expect(heading('Sign-in and security')).toBeVisible();
  if (phone) {
    await dialog.getByRole('button', { name: 'Back' }).click();
    await expect(sections).toBeVisible();
  }
  await dialog.getByRole('button', { name: 'Back' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).not.toHaveURL(/account/);
});

test('the profile keeps the picture options behind one button, and the settings sit at the start edge', async ({ page }, testInfo) => {
  await openTown(page);
  await signUp(page);
  await page.goto('./#account=profile');
  const dialog = page.locator('#account');
  const change = dialog.getByRole('button', { name: 'Change picture' });
  const upload = dialog.getByRole('button', { name: 'Upload a picture' });
  await expect(change).toHaveAttribute('aria-expanded', 'false');
  await expect(upload).toBeHidden();
  await change.press('Enter');
  await expect(upload).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('picture-options.png') });
  await change.press('Enter');
  await expect(upload).toBeHidden();
  await dialog.locator('.account-picture-opens').click();
  await expect(upload).toBeVisible();

  // The section list, or on a phone the section itself, starts at the window's edge rather than in a centred column.
  const phone = page.viewportSize()!.width <= 600;
  const first = dialog.locator(phone ? '.account-settings-section' : '.account-settings-nav');
  expect((await first.boundingBox())!.x).toBeLessThanOrEqual(32);
});

test('a Mangrove account is linked from the account settings, and unlinked at Mangrove', async ({ page, context }, testInfo) => {
  // Mangrove itself, made up: it takes the claim only once the account page has listed the key.
  const did = 'did:plc:abcdefghijklmnopqrstuvwx';
  const mangrove = { listed: false, linked: false, claims: [] as Record<string, unknown>[] };
  await openTown(page);
  await signUp(page);
  await context.route('https://signer.mangrove.reviews/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Your account</h1>' }));
  await page.route('https://api.mangrove.reviews/issuer/**', (route) => route.fulfill({ json: { count: 0, did: mangrove.linked ? did : null } }));
  await page.route('https://api.mangrove.reviews/submit/**', (route) => {
    const [, payload] = new URL(route.request().url()).pathname.split('/').at(-1)!.split('.');
    mangrove.claims.push(JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, unknown>);
    mangrove.linked = mangrove.listed;
    return mangrove.listed ? route.fulfill({ json: true })
      : route.fulfill({ status: 400, body: `The DID document of ${did} does not list the signing key zDn` });
  });
  await page.goto('./#account=connections');
  const dialog = page.locator('#account');
  await dialog.getByRole('button', { name: 'Set up Mangrove' }).click();
  await page.screenshot({ path: testInfo.outputPath('mangrove-not-linked.png') });
  const [accountPage] = await Promise.all([
    context.waitForEvent('page'),
    dialog.getByRole('button', { name: 'Link your Mangrove account' }).click(),
  ]);
  await accountPage.waitForURL(/^https:\/\/signer\.mangrove\.reviews\/manage#add_key=did%3Akey%3AzDn\w+$/);
  await accountPage.close();

  const identity = dialog.getByLabel('Your Mangrove identity');
  await expect(identity).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('mangrove-linking.png') });
  // A key that's already listed needs nothing added, and the steps say so.
  await expect(dialog.getByText(/is already listed under “Keys of your own”, there’s nothing to add/)).toBeVisible();
  await identity.fill(` ${did} `);
  await dialog.getByRole('button', { name: 'Finish linking' }).click();
  await expect(dialog.getByRole('status')).toContainText(/doesn’t list Wayline’s key \(ending in \w{6}\)/);
  await page.screenshot({ path: testInfo.outputPath('mangrove-key-not-added.png') });

  mangrove.listed = true;
  await dialog.getByRole('button', { name: 'Finish linking' }).click();
  await expect(dialog.getByText('Linked to your Mangrove account')).toBeVisible();
  // It says so where the person pressed, and the keyboard is there too.
  const success = dialog.getByRole('status').filter({ hasText: 'Your Mangrove account is linked.' });
  await expect(success).toBeInViewport();
  await expect(success).toBeFocused();
  await expect(dialog.getByRole('link', { name: 'Your reviews on Mangrove' })).toHaveAttribute('href', `https://mangrove.reviews/list?did=${encodeURIComponent(did)}`);
  await page.screenshot({ path: testInfo.outputPath('mangrove-linked.png') });
  expect(mangrove.claims).toHaveLength(2);
  expect(mangrove.claims[1]).toMatchObject({ sub: did, action: 'identity' });

  // Mangrove is asked each time, so an account unlinked there shows as it is.
  await page.reload();
  await expect(dialog.getByText('Linked to your Mangrove account')).toBeVisible();
  mangrove.linked = false;
  await page.reload();
  await expect(dialog.getByText(/^You review as /)).toBeVisible();

  // Linked since the page asked, such as from another device: pressing the button says so and leaves no tab open.
  mangrove.linked = true;
  await dialog.getByRole('button', { name: 'Manage Mangrove' }).click();
  await dialog.getByRole('button', { name: 'Link your Mangrove account' }).click();
  await expect(dialog.getByRole('status').filter({ hasText: 'Your Mangrove account is linked.' })).toBeVisible();
  await expect.poll(() => context.pages().length).toBe(1);
});

test('the copy message shows in full', async ({ page }) => {
  await openTown(page);
  const detail = await openCafe(page);
  await detail.getByRole('button', { name: /^Share/ }).first().click();
  await page.locator('#share-link-copy').click();
  const toast = page.locator('#clipboard-toast[data-visible]');
  await onScreen(page, toast);
});

test('a link to a stop only the trip planner knows opens the stop', async ({ page }) => {
  await openTown(page);
  await page.goto('./#' + new URLSearchParams({ pin: '0.000600,0.001000', transit: 'demo_quay', name: 'Planner Quay' }).toString());
  await expect(page.locator('#place-detail').getByRole('heading', { name: 'Planner Quay' })).toBeVisible();
  await expect(page.locator('#dropped-pin')).toBeHidden();
});

test('a transit trip to another time zone shows each end on its own clock', async ({ page }, testInfo) => {
  // The last walk goes through a numbered station entrance.
  await page.route('**/api/wayline/v1/trips', async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { trips: { legs: { shape: string }[] }[] };
    for (const trip of body.trips) {
      trip.legs.at(-1)!.shape = encodePolyline([[0.02, 0.02], [0.021, 0.02]]);
    }
    await route.fulfill({ response, json: body });
  });
  await page.route('**/map-details/*.json', (route) => route.fulfill({ json: route.request().url().endsWith('cells.json')
    ? { size: 0.25, cells: ['0_0'] }
    : { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { detail: 'station_exit', ref: 'B4' },
      geometry: { type: 'Point', coordinates: [0.0205, 0.02] } }] } }));
  await openTown(page);
  const stops = ['0.000600,0.001000||Harbour Light Cafe', '0.021000,0.021000||Old Town'];
  await page.goto('./#' + new URLSearchParams([...stops.map((stop) => ['stop', stop]), ['mode', 'transit']]).toString());
  const trip = page.locator('.journey-card').first();
  await onScreen(page, trip.locator('.journey'));
  await expect(trip.locator('.journey-summary time')).toHaveText(/^9:26\sa\.m\.\s(GMT|UTC) – 1:02\sp\.m\.\s(CET|GMT\+1)$/);
  await trip.getByRole('button', { name: 'Details' }).click();
  const legs = page.locator('#route-details .route-legs');
  await expect(legs.getByText('Harbour Quay')).toBeVisible();
  await expect(legs.getByText('Leave the station by exit B4')).toBeVisible();
  await expect(legs.locator('.route-timeline-end time')).toHaveText(/^1:02\sp\.m\.\s(CET|GMT\+1)$/);
  await page.screenshot({ path: testInfo.outputPath('transit-trip.png') });
});

test('driving guidance shows the lanes before a turn, the speed limit and your speed', async ({ page }, testInfo) => {
  const drive = await driver(page);
  // One set of lights where the route turns.
  await page.route('**/map-details/*.json', (route) => route.fulfill({ json: route.request().url().endsWith('cells.json')
    ? { size: 0.25, cells: ['0_0'] }
    : { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { detail: 'traffic_signals' },
      geometry: { type: 'Point', coordinates: [0.028983, 0.02] } }] } }));
  await openTown(page);
  const guidance = await startDrive(page);
  const strip = guidance.locator('.nav-lanes');
  await drive([0.0209, 0.02], 13.5);
  await expect(guidance.getByRole('img', { name: 'Speed limit 50 km/h' })).toBeVisible();
  await expect(strip).toBeHidden();
  await drive([0.0245, 0.02], 13.5);
  await drive([0.027, 0.02], 15.5);
  await onScreen(page, strip);
  await expect(strip).toHaveAccessibleName('Use the right lane');
  await expect(strip.locator('.nav-lane')).toHaveCount(4);
  await expect(strip.locator('.nav-lane.usable')).toHaveCount(1);
  await expect(guidance.locator('.nav-speed-now')).toHaveText('56km/hover the limit');
  await onScreen(page, guidance.locator('.nav-speed'));
  await page.screenshot({ path: testInfo.outputPath('driving-lanes.png') });
  // The lights load on the first fix near the turn, and name it from the next one on.
  const cue = guidance.locator('.nav-landmark');
  await expect.poll(async () => {
    await drive([0.027, 0.02], 15.5);
    return cue.textContent();
  }).toBe('At the lights');
  await onScreen(page, cue);
  await page.screenshot({ path: testInfo.outputPath('driving-landmark.png') });
  await guidance.getByRole('button', { name: 'Sound: All directions' }).click();
  await expect(guidance.getByRole('button', { name: 'Sound: Alerts only' })).toBeVisible();
});

test('a wrong turn is reported from its step, as a note the person reads first', async ({ page }, testInfo) => {
  const notes: string[] = [];
  await openTown(page);
  // Stands in for OpenStreetMap, so no test note can reach the real one.
  await page.route('https://*.openstreetmap.org/**', (route) => {
    if (!route.request().url().endsWith('/api/0.6/notes.json')) return route.abort();
    notes.push(new URLSearchParams(route.request().postData() ?? '').get('text') ?? '');
    return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: { properties: { id: 77 } } });
  });
  const stops = ['0.020000,0.020898||Main Street', '0.014610,0.037966||Harbour Road'];
  await page.goto('./#' + new URLSearchParams([...stops.map((stop) => ['stop', stop]), ['mode', 'car']]).toString());
  await page.getByRole('button', { name: 'Details' }).first().click();
  const flag = page.locator('.step-report').first();
  await flag.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('turn-flags.png') });
  await flag.click();
  const dialog = page.getByRole('dialog', { name: 'Report this turn' });
  await dialog.getByLabel('What’s wrong with it?').fill('No left turn here.');
  const send = dialog.getByRole('button', { name: 'Send note' });
  await onScreen(page, send);
  await page.screenshot({ path: testInfo.outputPath('report-turn.png') });
  const shown = await dialog.locator('.note-preview').textContent();
  expect(notes).toEqual([]);
  await send.click();
  await expect(dialog).toContainText('Thanks.');
  expect(notes).toEqual([shown]);
});

test('driving guidance warns once of a lower speed limit ahead, unless that is switched off', async ({ page }, testInfo) => {
  const drive = await driver(page);
  await slowerMainStreet(page);
  await openTown(page);
  let guidance = await startDrive(page);
  const alert = guidance.locator('.nav-alert');
  const spoken = guidance.locator('[aria-live]');
  await drive([0.0215, 0.02], 13.5);
  await expect(guidance.getByRole('img', { name: 'Speed limit 50 km/h' })).toBeVisible();
  await expect(alert).toBeHidden();
  await drive([0.0236, 0.02], 13.5);
  await onScreen(page, alert);
  await expect(alert).toHaveText('Speed limit 30 ahead100 m');
  await expect(spoken).toHaveText('Speed limit 30 ahead.');
  await page.screenshot({ path: testInfo.outputPath('driving-alert.png') });
  await drive([0.0246, 0.02], 8);
  await expect(alert).toBeHidden();
  await expect(guidance.getByRole('img', { name: 'Speed limit 30 km/h' })).toBeVisible();
  await guidance.getByRole('button', { name: 'Exit' }).click();

  await page.evaluate(() => document.querySelector<HTMLDialogElement>('#settings')?.showModal());
  const choice = page.getByRole('group', { name: 'Alerts while driving' }).getByRole('switch', { name: 'Lower speed limits' });
  await expect(choice).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath('driving-alert-settings.png') });
  await choice.uncheck();
  await page.reload();
  guidance = await startDrive(page);
  await drive([0.0236, 0.02], 13.5);
  await expect(guidance.getByRole('img', { name: 'Speed limit 50 km/h' })).toBeVisible();
  await expect(guidance.locator('.nav-alert')).toBeHidden();
});

test('one tap while driving saves a turn, to report or delete after the trip', async ({ page }, testInfo) => {
  const drive = await driver(page);
  await openTown(page);
  const guidance = await startDrive(page);
  await drive([0.0209, 0.02], 13.5);
  await drive([0.0245, 0.02], 13.5);
  const report = guidance.getByRole('button', { name: 'Report this turn' });
  await onScreen(page, report);
  expect((await report.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  await report.click();
  await expect(guidance.locator('.nav-notice')).toHaveText('Saved to report later: Turn right onto Mill Lane');
  await page.screenshot({ path: testInfo.outputPath('driving-report.png') });
  await guidance.getByRole('button', { name: 'Exit' }).click();
  const saved = page.getByRole('button', { name: '1 saved turn to report' });
  await onScreen(page, saved);
  await page.screenshot({ path: testInfo.outputPath('after-trip.png') });
  await saved.click();
  const dialog = page.getByRole('dialog', { name: 'Saved turns' });
  await expect(dialog.getByRole('listitem')).toContainText('Turn right onto Mill Lane');
  await page.screenshot({ path: testInfo.outputPath('saved-turns.png') });
  await dialog.getByRole('button', { name: 'Delete: Turn right onto Mill Lane' }).click();
  await expect(dialog).toBeHidden();
  await expect(saved).toBeHidden();
});

test('a wrong turn can still be saved once a new route has replaced it', async ({ page }) => {
  const drive = await driver(page);
  await openTown(page);
  let plans = 0;
  await page.route('**/api/wayline/v1/routes/navigation', async (route) => {
    const response = await route.fetch();
    const answer = await response.json();
    // The new route has its own first turn, far from here.
    if (plans++) Object.assign(answer.routes[0].legs[0].steps[1].maneuver, { location: [0.1, 0.1], instruction: 'Turn left onto Far Road.' });
    await route.fulfill({ response, json: answer });
  });
  const guidance = await startDrive(page);
  await drive([0.0209, 0.02], 13.5);
  await drive([0.0285, 0.02], 13.5);
  const planned = plans;
  // Straight on where the route turns.
  for (const lon of [0.0305, 0.0307, 0.0309]) await drive([lon, 0.02], 13.5);
  await expect.poll(() => plans).toBeGreaterThan(planned);
  await expect(guidance.locator('.nav-notice')).toBeHidden();
  await guidance.getByRole('button', { name: 'Report this turn' }).click();
  await expect(guidance.locator('.nav-notice')).toHaveText('Saved to report later: Turn right onto Mill Lane');
});

test('driving guidance warns of a railway crossing on the route, and not of one beside it', async ({ page }, testInfo) => {
  const drive = await driver(page);
  const crossing = (lon: number, lat: number) => ({ type: 'Feature', properties: { alert: 'rail_crossing' }, geometry: { type: 'Point', coordinates: [lon, lat] } });
  await page.route('**/road-alerts/*.json', (route) => route.fulfill({ json: route.request().url().endsWith('cells.json')
    ? { size: 0.25, cells: ['0_0'] }
    : { type: 'FeatureCollection', features: [crossing(0.024492, 0.02), crossing(0.028983, 0.0199)] } }));
  await openTown(page);
  const guidance = await startDrive(page);
  const alert = guidance.locator('.nav-alert');
  await expect.poll(async () => {
    await drive([0.0234, 0.02], 13.5);
    return alert.textContent();
  }).toBe('Railway crossing ahead100 m');
  await expect(guidance.locator('[aria-live]')).toHaveText('Railway crossing ahead.');
  await page.screenshot({ path: testInfo.outputPath('driving-crossing.png') });
  await drive([0.0284, 0.02], 13.5);
  await expect(alert).toBeHidden();
});

test('live vehicles show on the map with their agency credited', async ({ page, isMobile }, testInfo) => {
  await openTown(page);
  // A pointer opens the quick row first; a touch opens the whole panel.
  if (isMobile) await page.locator('#map-type-toggle').click();
  else {
    await page.locator('#map-type-toggle').hover();
    await page.locator('#map-layer-quick [data-layer=more]').click();
  }
  const panel = page.locator('#map-details-panel');
  if (await panel.locator('#map-transit-options').isHidden()) await panel.locator('[data-layer=transit]').click();
  await panel.locator('#toggle-live').click();
  const legend = page.locator('#live-legend');
  await expect(legend).toContainText('1 live vehicle');
  await expect(legend.getByRole('link', { name: 'Demo Rail' })).toHaveAttribute('href', 'https://transit.example.org/data');
  await page.screenshot({ path: testInfo.outputPath('live-vehicles.png') });
});

test('on a phone a place opens as a sheet over the map, and its handle drags it to full height and back', async ({ page, isMobile }, testInfo) => {
  await openTown(page);
  await openCafe(page);
  const handle = page.locator('#place-sheet-handle');
  if (!isMobile) {
    await expect(handle, 'wide screens show the place in a side pane, with no handle').toBeHidden();
    return;
  }
  const viewport = page.viewportSize()!;
  const panel = page.locator('#results-panel');
  const top = async () => (await panel.boundingBox())!.y;
  await expect(page.locator('.map-shell')).toBeVisible();
  await expect(handle).toBeVisible();
  await expect.poll(top, { message: 'the sheet starts half way up' }).toBeGreaterThan(viewport.height * 0.4);
  expect(await top()).toBeLessThan(viewport.height * 0.6);
  await page.screenshot({ path: testInfo.outputPath('place-sheet-half.png') });

  await handle.click();
  await expect(handle).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(top, { message: 'a tap opens it to full height, under the search bar' }).toBeLessThan(viewport.height * 0.2);
  await page.screenshot({ path: testInfo.outputPath('place-sheet-full.png') });

  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + viewport.height * 0.5, { steps: 8 });
  await page.mouse.up();
  await expect(handle).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(top, { message: 'dragging it down settles it at half height' }).toBeGreaterThan(viewport.height * 0.4);
});

test('without WebGL a notice takes the map’s place, and search, places and directions still work', async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, options?: unknown) {
      return /webgl/.test(type) ? null : getContext.call(this, type, options);
    } as typeof getContext;
  });
  await openTownWithoutMap(page);
  const notice = page.getByText('This browser can’t show the map because WebGL is turned off or not supported.');
  await onScreen(page, notice);
  await expect(page.locator('.map-navigation')).toBeHidden();

  const detail = await openCafe(page);

  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude: 0.003, longitude: 0.003 });
  await detail.getByRole('button', { name: 'Directions' }).click();
  await page.locator('#route-from').click();
  await page.locator('#route-location').click();
  await expect(page.locator('#route-results')).toContainText('Via Harbour Road');
});

test('an area downloaded from the menu opens the map without a connection', async ({ page, context }, testInfo) => {
  // Playwright's Firefox fails a reload while offline (NS_ERROR_OFFLINE) before the saved app can answer it.
  test.skip(testInfo.project.name.includes('firefox'), 'Firefox can’t reload offline in Playwright.');
  await openTown(page);
  await page.getByRole('button', { name: 'Open menu' }).first().click();
  await page.getByRole('button', { name: 'Offline maps' }).click();
  const dialog = page.getByRole('dialog', { name: 'Offline maps' });
  // The area around the map comes first.
  await expect(dialog.getByRole('listitem')).toHaveText([/^Harbour/, /^Far Hills/]);
  await dialog.getByRole('button', { name: 'Download Harbour' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Harbour is ready to use offline.');
  await dialog.getByRole('button', { name: 'Download Far Hills' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Far Hills is ready to use offline.');
  await onScreen(page, dialog);
  await page.screenshot({ path: testInfo.outputPath('offline-maps.png') });

  await context.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => typeof window.__waylineReady === 'function');
  await page.evaluate(() => window.__waylineReady?.());
  await expect(page.locator('#map-status')).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath('offline.png') });
  const detail = await openCafe(page);
  await expect(detail).toContainText('Harbour Light Cafe');
  await page.screenshot({ path: testInfo.outputPath('offline-place.png') });
  await page.getByRole('button', { name: 'Open menu' }).first().click();
  await page.getByRole('button', { name: 'Offline maps' }).click();
  await expect(dialog.getByRole('status')).toHaveText('You’re offline. The areas above are on this device.');
  await dialog.getByRole('button', { name: 'Remove Far Hills' }).click();
  await expect(dialog.getByRole('listitem')).toHaveText([/^Harbour/]);
  await context.setOffline(false);
});

test('a search that can’t be reached says so, not that nothing matches', async ({ page }) => {
  await openTown(page);
  await page.route(/\/(search|geocode)\b/, (route) => route.fulfill({ status: 500 }));
  await page.locator('#search-input').fill('Harbour');
  await page.locator('#search-input').press('Enter');
  await expect(page.locator('#explore-status')).toHaveText('Search couldn’t be reached. Check your connection and try again.');
});

test('a category where the server has no places says so, not that nothing matches', async ({ page }) => {
  // Well outside the area the demo server says it covers.
  await openTown(page, '13/10/20');
  await page.locator('button[data-category="coffee"]').click();
  await expect(page.locator('#explore-status')).toHaveText('This server has no places for this area.');
});

test('a category that can’t be loaded says so, not that nothing matches', async ({ page }) => {
  await openTown(page);
  await page.route(/\/api\/wayline\/v1\/places\?/, (route) => route.fulfill({ status: 500 }));
  await page.locator('button[data-category="coffee"]').click();
  await expect(page.locator('#explore-status')).toHaveText('Places couldn’t be loaded. Check your connection and try again.');
});

test('the live map offers no full map editor, and an #edit address just opens the map', async ({ page }) => {
  await openTown(page);
  await expect(page.locator('#edit-map')).toBeHidden();
  await page.goto('./#edit=18/0/0');
  await page.reload();
  await page.waitForFunction(() => typeof window.__waylineReady === 'function');
  await page.evaluate(() => window.__waylineReady?.());
  await expect(page.getByRole('dialog', { name: 'Map editor' })).toHaveCount(0);
});

test('a change in the map editor gets as far as review without sending anything', async ({ page }) => {
  await openTown(page, undefined, '?osm=test');
  const sent: string[] = [];
  await page.route(/openstreetmap\.org/, (route) => {
    const request = route.request();
    if (request.method() !== 'GET') sent.push(request.url());
    if (!request.url().includes('/map.json')) return route.abort();
    // The café alone, at the middle of the view.
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { elements: [{ type: 'node', id: 1, ...cafe, version: 1, changeset: 1, tags: { amenity: 'cafe', name: 'Harbour Light Cafe' } }] },
    });
  });
  await page.locator('#menu-button, #sidebar-menu-button').filter({ visible: true }).first().click();
  const loaded = page.waitForResponse(/map\.json/);
  await page.locator('#edit-map').click();
  await loaded;
  const editor = page.getByRole('dialog', { name: 'Map editor' });
  const map = editor.locator('canvas.maplibregl-canvas');
  const name = editor.getByLabel('Name', { exact: true });
  // Where a panel covers the bottom of the map, as on a phone, the café sits above the middle.
  await expect(async () => {
    const box = (await map.boundingBox())!;
    for (const up of [0, 43]) {
      if (await name.isVisible()) break;
      await map.click({ position: { x: box.width / 2, y: box.height / 2 - up } });
    }
    await expect(name).toHaveValue('Harbour Light Cafe', { timeout: 1000 });
  }).toPass();
  await name.fill('Harbour Light Coffee');
  await name.press('Tab');
  await editor.getByRole('button', { name: 'Save (1)' }).click();
  await expect(editor.getByText('Changed Harbour Light Coffee')).toBeVisible();
  // Nobody is signed in to the test server, so it can't be saved.
  await expect(editor.getByRole('button', { name: 'Save to OpenStreetMap' })).toBeDisabled();
  expect(sent).toEqual([]);
});

test('a live vehicle picked from the list opens its own page, which closes again', async ({ page, isMobile }, testInfo) => {
  await openTown(page);
  if (isMobile) await page.locator('#map-type-toggle').click();
  else {
    await page.locator('#map-type-toggle').hover();
    await page.locator('#map-layer-quick [data-layer=more]').click();
  }
  const panel = page.locator('#map-details-panel');
  if (await panel.locator('#map-transit-options').isHidden()) await panel.locator('[data-layer=transit]').click();
  await panel.locator('#toggle-live').click();
  // On a phone the layers sheet lies over the legend.
  if (isMobile) await page.locator('#map-details-close').click();
  await page.locator('#live-list summary').click();
  await page.locator('#live-list button').first().click();
  const vehicle = page.locator('#view-trip');
  await expect(vehicle).toContainText('trip isn’t known');
  await page.screenshot({ path: testInfo.outputPath('live-vehicle-page.png') });
  await vehicle.getByRole('button', { name: 'Close vehicle' }).click();
  await expect(vehicle).toBeHidden();
});

test('a recent place in the side bar opens with directions up', async ({ page }) => {
  await openTown(page);
  const detail = await openCafe(page);
  await detail.getByRole('button', { name: 'Directions' }).first().click();
  await expect(page.locator('#view-route')).toBeVisible();
  const recent = page.locator('#map-sidebar .sidebar-recent-list button').first();
  // A phone has no side bar.
  test.skip(!await recent.isVisible(), 'no side bar at this size');
  await recent.click();
  await expect(detail.getByRole('heading', { name: 'Harbour Light Cafe' })).toBeVisible();
  await expect(page.locator('#view-route')).toBeHidden();
});

test('a result found by a courier says so, inside a narrow panel', async ({ page }, testInfo) => {
  const shop = { id: 'osm:node:1', type: 'place', name: 'Corner Market and Parcel Counter', kind: 'convenience', lat: 0, lon: 0,
    areas: ['Fernhollow'], found_in: 'index', couriers: [{ name: 'FedEx', drop_off: true, pickup: true }] };
  await page.route(/\/api\/wayline\/v1\/search(\/suggest)?\?/, (route) => route.fulfill({ json: { results: [shop], attribution: [] } }));
  if (!testInfo.project.use.isMobile) await page.setViewportSize({ width: 640, height: 800 });
  else await page.setViewportSize({ width: 320, height: 640 });
  await openTown(page);
  // Not cut off by the line it is on, nor past the edge of its row.
  const fits = (element: Element) => {
    const row = element.closest('li')!.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    return element.scrollWidth <= element.clientWidth && box.width > 0
      && box.left >= row.left && box.right <= row.right + 1 && box.bottom <= row.bottom + 1;
  };
  await page.locator('#search-input').fill('fedex');
  const suggestion = page.locator('#live-search-matches li', { hasText: shop.name }).locator('.result-note');
  await expect(suggestion).toHaveText('FedEx drop-off and pickup');
  // Asked again until it holds: the list is drawn afresh as results arrive, and a row just replaced has no size.
  await expect.poll(() => suggestion.evaluate(fits)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('courier-suggestion.png') });
  await page.locator('#search-input').press('Enter');
  const listed = page.locator('#place-list li', { hasText: shop.name }).getByText('FedEx drop-off and pickup');
  await expect(listed).toBeVisible();
  await expect.poll(() => listed.evaluate(fits)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('courier-results.png') });
});

// OpenStreetMap's `opening_hours=off` means a place is closed for now. The town has no such place, so the café is
// made one in the server's answers.
test('a temporarily closed place says so on its page, in results and on its hover card', async ({ page }, testInfo) => {
  const close = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    Object.values(value).forEach(close);
    const record = value as { name?: unknown; opening_hours?: string; details?: { opening_hours?: string } };
    if (record.name !== 'Harbour Light Cafe') return;
    record.opening_hours = 'off';
    if (record.details) record.details.opening_hours = 'off';
  };
  await page.route(/\/api\/wayline\/v1\/(places|search)\b(?!.*\/photos)/, async (route) => {
    // The page drops requests it no longer needs, whose answers are then gone.
    try {
      const response = await route.fetch();
      const json: unknown = await response.json();
      close(json);
      await route.fulfill({ response, json });
    } catch {
      await route.abort().catch(() => {});
    }
  });
  await openTown(page);

  await page.locator('#search-input').fill('Harbour Light');
  await page.keyboard.press('Enter');
  const result = page.locator('#place-list li', { hasText: 'Harbour Light Cafe' }).first();
  await expect(result.getByText('Temporarily closed')).toBeVisible();

  // A touch screen has no hover.
  if (testInfo.project.name !== 'phone') {
    await result.hover();
    await expect(page.locator('.map-place-preview').getByText('Temporarily closed')).toBeVisible();
  }

  await result.getByRole('button').first().click();
  const detail = page.locator('#place-detail');
  await expect(detail.locator('.detail-closed')).toHaveText('Temporarily closed');
  await expect(detail.locator('.detail-closed-row')).toContainText('Temporarily closed');
});

test('a long row of photos scrolls by arrows, with no scroll bar', async ({ page }, testInfo) => {
  await openTown(page);
  // Added after the town's own route, so this answer is the one given.
  await page.route(/\/api\/wayline\/v1\/places\/[^/]+\/photos(\?|$)/, (route) => route.fulfill({
    json: {
      source: { server: 'demo.wayline.test', name: 'Wayline demo' },
      id: 'osm:node:2',
      photos: Array.from({ length: 8 }, (_, number) => ({
        url: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/a0/Wayline_demo_${number}.jpg/960px-Wayline_demo_${number}.jpg`,
        page: `https://commons.wikimedia.org/wiki/File:Wayline_demo_${number}.jpg`,
        author: 'Wayline demo',
        license: 'CC0',
      })),
      attribution: [],
    },
  }));
  const detail = await openCafe(page);
  const strip = detail.locator('.place-media-strip');
  const next = detail.getByRole('button', { name: 'Next photos' });
  const previous = detail.getByRole('button', { name: 'Previous photos' });
  await next.scrollIntoViewIfNeeded();
  await expect(next).toBeVisible();
  await expect(previous).toBeHidden();
  expect(await strip.evaluate((list: HTMLElement) => list.offsetHeight - list.clientHeight), 'room taken by a scroll bar').toBe(0);
  await page.screenshot({ path: testInfo.outputPath('photo-row.png') });
  await next.click();
  await expect.poll(() => strip.evaluate((list) => list.scrollLeft)).toBeGreaterThan(0);
  await expect(previous).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('photo-row-dark.png') });
});
