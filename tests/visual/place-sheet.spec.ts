import { expect, test } from '@playwright/test';
import { openTown } from './town';

test('on a phone a place found by its whole name has its pin above the sheet', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'only a phone has the sheet over the map');
  // A slow answer, so the sheet is still sliding up when the map starts to move to the place.
  await page.route(/\/api\/wayline\/v1\/places\/[^/?]+(\?|$)/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.continue();
  });
  await openTown(page, '16/0.004/0.004');
  await page.locator('#search-input').fill('Harbour Light Cafe');
  await page.locator('#search-input').press('Enter');
  await expect(page.locator('#place-detail').getByRole('heading', { name: 'Harbour Light Cafe' })).toBeVisible();
  // The map comes to rest with the place in the middle across.
  const box = async () => (await page.locator('.map-pin-key[aria-label="Harbour Light Cafe"]').boundingBox())!;
  await expect(async () => {
    const { x, width } = await box();
    expect(Math.abs(x + width / 2 - page.viewportSize()!.width / 2)).toBeLessThan(2);
  }).toPass();
  const { y, height } = await box();
  expect(y + height).toBeLessThan((await page.locator('#results-panel').boundingBox())!.y);
});
