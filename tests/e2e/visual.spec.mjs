import { expect, test } from '@playwright/test';

for (const { name, width, height } of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test(`renders the map interface at ${name} size`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');

    await expect(page).toHaveTitle('Wayline');
    await expect(page.getByRole('searchbox', { name: 'Search places or addresses' })).toBeVisible();
    await expect(page.getByRole('main', { name: 'Map' })).toBeVisible();
    await expect(page.locator('body')).toHaveJSProperty('scrollWidth', width);

    await page.locator('button[aria-label="Open menu"]:visible').click();
    const menu = page.getByRole('dialog');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('heading', { name: 'Wayline' })).toBeVisible();

    await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
  });
}
