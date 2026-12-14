import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import region from '../config/region.json' with { type: 'json' };
import { NATIVE_STYLE_BASE, staleNativeStyles, themes } from '../scripts/native-style.mjs';
import { fontStacks, glyphRanges } from '../scripts/prepare-fonts.mjs';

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

/** Font names in a text-font value: a plain list, or the literal lists inside an expression. */
function fontNames(value: unknown, top = true): string[] {
  if (!Array.isArray(value)) return [];
  if (value[0] === 'literal') return value[1] as string[];
  if (top && value.every((part) => typeof part === 'string')) return value as string[];
  return value.flatMap((part) => fontNames(part, false));
}

function stylesFonts(node: unknown, found = new Set<string>()) {
  if (Array.isArray(node)) for (const part of node) stylesFonts(part, found);
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'text-font') for (const name of fontNames(value)) found.add(name);
      stylesFonts(value, found);
    }
  }
  return found;
}

test('npm run data:prepare fetches every font the map style uses, in every glyph range', async () => {
  for (const theme of themes) {
    const style = JSON.parse(await readFile(new URL(`../android/app/src/main/assets/styles/${theme}.json`, import.meta.url), 'utf8'));
    const fonts = stylesFonts(style);
    assert.ok(fonts.has('Noto Sans Regular'));
    for (const font of fonts) assert.ok(fontStacks.includes(font), `Add "${font}" to fontStacks in scripts/prepare-fonts.mjs.`);
  }
  assert.equal(glyphRanges.length, 256);
  assert.equal(glyphRanges[30], '7680-7935');
  assert.equal(glyphRanges.at(-1), '65280-65535');
});
