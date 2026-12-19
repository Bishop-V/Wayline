import { expect, test } from '@playwright/test';

const views = [
  { name: 'intercity roads', hash: '#map=5.27/51.18237/-110.53418', theme: 'light' },
  { name: 'city overview light', hash: '#map=12/51.051/-114.074', theme: 'light' },
  { name: 'city overview dark', hash: '#map=12/51.051/-114.074', theme: 'dark' },
  { name: 'street markings', hash: '#map=18/51.045/-114.057', theme: 'light' },
];

for (const view of views) {
  test(`renders ${view.name}`, async ({ page }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.emulateMedia({ colorScheme: view.theme as 'light' | 'dark' });
    await page.goto('./' + view.hash);

    await page.waitForFunction(() =>
      window.__waylineRenderer !== undefined && typeof window.__waylineReady === 'function');
    const renderer = await page.evaluate(() => window.__waylineRenderer);
    expect(renderer).toBe('maplibre');
    await page.evaluate(() => window.__waylineReady?.());
    await expect(page.locator('html')).toHaveAttribute('data-theme', view.theme);
    await testInfo.attach(view.name, {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    });
    expect(pageErrors).toEqual([]);
  });
}
