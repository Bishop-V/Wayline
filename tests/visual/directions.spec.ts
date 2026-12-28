// Checks of the directions panel: planning a trip and choosing between the ways to make it.
import { expect, test } from '@playwright/test';
import { openTown } from './town';

test('places along a route are searched from a bar over the map, or under the routes on a phone', async ({ page, isMobile }, testInfo) => {
  await openTown(page);
  const stops = ['0.020000,0.020898||Main Street', '0.014610,0.037966||Harbour Road'];
  await page.goto('./#' + new URLSearchParams([...stops.map((stop) => ['stop', stop]), ['mode', 'car']]).toString());
  const routes = page.getByRole('list', { name: 'Route choices' });
  await expect(routes).toBeVisible();
  const field = page.getByRole('searchbox', { name: 'Search places along route' });
  const panel = (await page.locator('#results-panel').boundingBox())!;
  if (isMobile) await field.scrollIntoViewIfNeeded();
  const box = (await field.boundingBox())!;
  if (isMobile) expect(box.y + box.height).toBeLessThan(panel.y + panel.height);
  else expect(box.x).toBeGreaterThan(panel.x + panel.width);

  await field.fill('nothing like this');
  await field.press('Enter');
  await expect(page.getByText('No matching places found along this route.')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('along-route.png') });
  await expect(routes).toBeVisible({ visible: isMobile });
  await page.getByRole('button', isMobile ? { name: 'Clear search along route' } : { name: 'Back to routes' }).click();
  await expect(routes).toBeVisible();
  await expect(field).toHaveValue('');
});

test('directions open on Best, which lists a trip of each mode', async ({ page }, testInfo) => {
  await openTown(page);
  await page.getByRole('button', { name: 'Directions', exact: true }).first().click();
  await expect(page.getByRole('radio', { name: 'Best' })).toBeChecked();
  await page.locator('#route-from').fill('0.020000, 0.020898');
  await page.locator('#route-to').fill('0.014610, 0.037966');
  await page.locator('#route-to').press('Enter');
  const trips = page.getByRole('list', { name: 'Route choices' });
  await expect(trips.getByRole('button', { name: /^Route \d, Drive/ })).toHaveCount(1);
  await expect(trips.getByRole('button', { name: /^Route \d, Walk/ })).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('best.png') });
});
