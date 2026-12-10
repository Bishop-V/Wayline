import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import region from '../config/region.json' with { type: 'json' };
import { NATIVE_STYLE_BASE, staleNativeStyles, themes } from '../scripts/native-style.mjs';

test('the Android app carries the current map style', async () => {
  assert.deepEqual(await staleNativeStyles(), [], 'Run npm run android:style and commit the result.');
});

for (const theme of themes) {
  test(`the Android ${theme} style is valid and points at the server placeholders`, async () => {
    const text = await readFile(new URL(`../android/app/src/main/assets/styles/${theme}.json`, import.meta.url), 'utf8');
    const style = JSON.parse(text);
    assert.deepEqual(validateStyleMin(style).map(({ message }) => message), []);
    assert.equal(style.sources.basemap.url, 'pmtiles://' + NATIVE_STYLE_BASE + 'maps/' + region.archive);
    assert.equal(style.glyphs, NATIVE_STYLE_BASE + 'maps/fonts/{fontstack}/{range}.pbf');
    assert.equal(style.sprite, NATIVE_STYLE_BASE + 'maps/sprites/' + theme);
    assert.ok(!text.includes('feature-state'));
  });
}
