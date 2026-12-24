import { expect, test, type Page } from '@playwright/test';
import { mapPalette, type Theme } from '../../src/map-palette';
import { poiSymbol } from '../../src/poi-symbols';

// The daily check of the live site. Beyond loading, each view has to show a map: roads, no blank tiles, and place pins
// where it has them. The map is one WebGL canvas, so these read its pixels, looking for the app's own colours.

const views: { name: string; hash: string; theme: Theme; pins: boolean }[] = [
  { name: 'intercity roads', hash: '#map=5.27/51.18237/-110.53418', theme: 'light', pins: false },
  { name: 'city overview light', hash: '#map=12/51.051/-114.074', theme: 'light', pins: true },
  { name: 'city overview dark', hash: '#map=12/51.051/-114.074', theme: 'dark', pins: true },
  { name: 'street markings', hash: '#map=18/51.045/-114.057', theme: 'light', pins: true },
];

const pinColours = ['restaurant', 'supermarket', 'hotel', 'park', 'station', 'airport', 'hospital', 'pharmacy', 'attraction',
  'museum', 'library', 'school', 'fuel'].map((kind) => poiSymbol(kind).color);
const roadColours = (theme: Theme) => {
  const palette = mapPalette(theme);
  return [palette.highway, palette.link, palette.major, palette.minor_a, palette.minor_b];
};

/**
 * What the map canvas shows, with everything else on the page hidden: the number of road-coloured pixels, the squares
 * that are bare land from edge to edge, and the pins in view whose pin colour is really drawn there.
 */
async function look(page: Page, theme: Theme) {
  const shot = await page.screenshot({
    scale: 'css',
    style: 'body * { visibility: hidden !important } canvas.maplibregl-canvas { visibility: visible !important }',
  });
  return page.evaluate(async ({ png, roads, land, pins }) => {
    const bytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const rgb = (hex: string) => [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
    // `slack` is how far off a channel may be: none for roads, as their white is one step from the white around names.
    const count = (left: number, top: number, width: number, height: number, colours: number[][], slack: number) => {
      const x = Math.max(0, Math.round(left));
      const y = Math.max(0, Math.round(top));
      const w = Math.min(image.width, Math.round(left + width)) - x;
      const h = Math.min(image.height, Math.round(top + height)) - y;
      if (w <= 0 || h <= 0) return 0;
      const { data } = context.getImageData(x, y, w, h);
      let found = 0;
      for (let at = 0; at < data.length; at += 4) {
        if (colours.some((colour) => colour.every((value, part) => Math.abs(data[at + part] - value) <= slack))) found++;
      }
      return found;
    };
    // A vector tile is at least 512 pixels wide on screen, so one that never drew covers a whole 256-pixel square.
    const size = 256;
    const blank: string[] = [];
    for (let y = 0; y + size <= image.height; y += size) {
      for (let x = 0; x + size <= image.width; x += size) {
        if (count(x, y, size, size, [rgb(land)], 0) > size * size * 0.999) blank.push(`${x},${y}`);
      }
    }
    const colours = pins.map(rgb);
    const drawn = [...document.querySelectorAll('.map-pin-key')].filter((key) => {
      const { left, top, width, height } = key.getBoundingClientRect();
      return count(left, top, width, height, colours, 2) >= 20;
    }).length;
    return { roads: count(0, 0, image.width, image.height, roads.map(rgb), 0), blank, pins: drawn };
  }, { png: shot.toString('base64'), roads: roadColours(theme), land: mapPalette(theme).earth, pins: pinColours });
}

for (const view of views) {
  test(`renders ${view.name}`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    // Names, pins and main roads from other files can cover for missing tiles, so no map file may fail either.
    const failedMapFiles: string[] = [];
    page.on('response', (response) => {
      if (response.url().includes('.pmtiles') && response.status() >= 400) failedMapFiles.push(`${response.status()} ${response.url()}`);
    });
    page.on('requestfailed', (request) => {
      const reason = request.failure()?.errorText;
      if (request.url().includes('.pmtiles') && reason !== 'net::ERR_ABORTED') failedMapFiles.push(`${reason} ${request.url()}`);
    });
    await page.emulateMedia({ colorScheme: view.theme });
    await page.goto('./' + view.hash);

    await page.waitForFunction(() =>
      window.__waylineRenderer !== undefined && typeof window.__waylineReady === 'function');
    const renderer = await page.evaluate(() => window.__waylineRenderer);
    expect(renderer, 'the WebGL map, not the 2D one').toBe('maplibre');
    await page.evaluate(() => window.__waylineReady?.());
    await expect(page.locator('html')).toHaveAttribute('data-theme', view.theme);
    // Tiles and places can still be arriving, and the map is never moved, so pins have to appear on their own.
    try {
      await expect(async () => {
        const seen = await look(page, view.theme);
        expect({ roads: seen.roads > 1000, blank: seen.blank, pins: !view.pins || seen.pins >= 3 },
          `${seen.roads} road pixels, ${seen.pins} pins drawn`).toEqual({ roads: true, blank: [], pins: true });
      }).toPass({ timeout: 45_000, intervals: [1000, 2000, 5000] });
    } finally {
      await testInfo.attach(view.name, {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      });
    }
    expect(failedMapFiles).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
}
