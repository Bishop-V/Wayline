import { expect, test, type Page } from '@playwright/test';
import { driver, openTown, startDrive } from './town';

// "Where I parked" against the made-up town: what a tap on its pin does, and where its spot comes from.

/** The pin's accent colour in the light theme. */
const pinColour = '#007687';

const park = (page: Page, lat: number, lon: number) => page.addInitScript((point) => {
  if (!sessionStorage.getItem('parked')) localStorage.setItem('wayline:parking', JSON.stringify({ point, at: Date.now() }));
  sessionStorage.setItem('parked', 'yes');
}, [lon, lat]);
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('wayline:parking') ?? 'null')?.point ?? null);

/** How many pixels of one colour a picture has, and where their middle is. */
const pixels = (page: Page, png: string, colour: string) => page.evaluate(async ({ png, colour }) => {
  const image = await createImageBitmap(await (await fetch(png)).blob());
  const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  const wanted = [1, 3, 5].map((start) => parseInt(colour.slice(start, start + 2), 16));
  let count = 0;
  let x = 0;
  let y = 0;
  for (let at = 0; at < data.length; at += 4) {
    if (!wanted.every((value, part) => Math.abs(data[at + part] - value) <= 3)) continue;
    count++;
    x += (at / 4) % image.width;
    y += Math.floor(at / 4 / image.width);
  }
  return { count, x: x / count, y: y / count };
}, { png, colour });

/** What the map canvas alone draws of one colour. */
async function onMap(page: Page, colour: string) {
  const shot = await page.screenshot({
    scale: 'css', style: 'body * { visibility: hidden !important } canvas.maplibregl-canvas { visibility: visible !important }',
  });
  return pixels(page, 'data:image/png;base64,' + shot.toString('base64'), colour);
}

/** Waits for the pin to be drawn and to stop moving, then returns where it is. */
async function pinSpot(page: Page) {
  let last = '';
  let spot = { x: 0, y: 0 };
  await expect.poll(async () => {
    const found = await onMap(page, pinColour);
    const now = found.count > 100 ? Math.round(found.x) + ',' + Math.round(found.y) : '';
    const still = !!now && now === last;
    last = now;
    spot = found;
    return still;
  }, { intervals: [600] }).toBe(true);
  return spot;
}

const tapPin = async (page: Page) => {
  const { x, y } = await pinSpot(page);
  await page.mouse.click(x, y);
};

test('a tap on the pin opens its card, and Walk there keeps the focus on the page', async ({ page }) => {
  await park(page, 0.0006, 0.0016);
  await openTown(page);
  await tapPin(page);
  const card = page.locator('#parking-card');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Walking directions to your parked car' }).click();
  await expect(page.locator('#route-to')).toHaveValue('Parked car');
  await expect(page.locator('#route-from, input[name="mode"][value="WALK"]').and(page.locator(':focus'))).toHaveCount(1);
});

test('while measuring, or picking a stop, a tap on the pin is a point there', async ({ page }) => {
  await park(page, 0.0006, 0.0016);
  await openTown(page);
  await pinSpot(page);
  await page.locator('.maplibregl-canvas').focus();
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Measure distance' }).click();
  await tapPin(page);
  await expect(page.locator('.measure-point')).toHaveCount(2);
  await expect(page.locator('#parking-card')).toBeHidden();
  await page.locator('#measure-close').click();

  await page.goto('./#dir&map=17/0.0006/0.001');
  await page.locator('#route-to').click();
  await tapPin(page);
  await expect(page.locator('#route-to')).not.toHaveValue('');
  await expect(page.locator('#parking-card')).toBeHidden();
});

test('a tap on the pin during guidance leaves the route alone', async ({ page }) => {
  const drive = await driver(page);
  await park(page, 0.02, 0.0222);
  await openTown(page);
  const guidance = await startDrive(page);
  await drive([0.0215, 0.02], 0);
  const route = () => onMap(page, '#3269aa').then(({ count }) => count);
  await expect.poll(route).toBeGreaterThan(200);
  await tapPin(page);
  await page.waitForTimeout(800);
  await expect(page.locator('#parking-card')).toBeHidden();
  await expect(guidance).toBeVisible();
  expect(await route()).toBeGreaterThan(200);
});

test('the end of a drive saves where the car is at the press, not where guidance stopped', async ({ page }) => {
  const drive = await driver(page);
  await openTown(page);
  const guidance = await startDrive(page);
  await drive([0.0215, 0.02], 13);
  await drive([0.037966, 0.01461], 5);
  await expect(guidance.getByRole('button', { name: 'Done' })).toBeVisible();
  // No answer: nothing is saved, and it says so.
  await page.evaluate(() => {
    navigator.geolocation.getCurrentPosition = (_found, failed) => failed!({ code: 3 } as GeolocationPositionError);
  });
  const save = guidance.getByRole('button', { name: 'Save parking spot' });
  await save.click();
  await expect(guidance.getByText('no parking spot was saved')).toBeVisible();
  expect(await stored(page)).toBeNull();
  // Driven on to a lot since.
  await page.evaluate(() => {
    navigator.geolocation.getCurrentPosition = (found) => found({ coords: { longitude: 0.039, latitude: 0.015 } } as GeolocationPosition);
  });
  await save.click();
  await expect(guidance.getByRole('button', { name: 'Parking saved' })).toBeVisible();
  expect(await stored(page)).toEqual([0.039, 0.015]);
  // Cleared in another tab, the button offers to save again.
  const other = await page.context().newPage();
  await other.goto('./');
  await other.evaluate(() => localStorage.removeItem('wayline:parking'));
  await expect(save).toBeVisible();
  // An answer that comes after guidance has closed still saves what was asked for.
  await page.evaluate(() => {
    navigator.geolocation.getCurrentPosition = (found) => {
      setTimeout(() => found({ coords: { longitude: 0.038, latitude: 0.016 } } as GeolocationPosition), 1000);
    };
  });
  await save.click();
  await guidance.getByRole('button', { name: 'Done' }).click();
  await expect.poll(() => stored(page)).toEqual([0.038, 0.016]);
});

test('a shared “Parked car” link still has its trip after a reload', async ({ page }) => {
  const stops = new URLSearchParams([['stop', '0.000400,0.000400||Start'], ['stop', '0.000600,0.001600||Parked car'], ['mode', 'walk']]);
  await openTown(page);
  await page.goto('./#' + stops);
  await page.reload();
  await expect(page.locator('#route-to')).toHaveValue('Parked car');
  await page.waitForTimeout(1500);
  expect(page.url()).toContain('Parked');
  await page.reload();
  await expect(page.locator('#route-to')).toHaveValue('Parked car');
});

test('the pin stays out of a printed map', async ({ page }) => {
  await park(page, 0.0006, 0.0016);
  await openTown(page);
  await pinSpot(page);
  await page.evaluate(() => { window.print = () => {}; });
  await page.locator('.maplibregl-canvas').focus();
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Print' }).click();
  await expect(page.locator('#print-map')).toHaveAttribute('src', /^data:/);
  const printed = await page.locator('#print-map').getAttribute('src');
  expect((await pixels(page, printed!, pinColour)).count).toBe(0);
  // And it is back on the screen.
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await pinSpot(page);
});
