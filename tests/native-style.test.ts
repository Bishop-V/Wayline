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

test('the apps start with every extra layer hidden, and their menu only names layers the styles have', async () => {
  const read = async (name: string) => JSON.parse(await readFile(new URL(`../android/app/src/main/assets/styles/${name}.json`, import.meta.url), 'utf8'));
  const menu = await read('layers');
  const extra: string[] = [...menu.types, ...menu.details].flatMap(({ layers }: { layers: string[] }) => layers);
  assert.ok(extra.length > 0);
  for (const theme of themes) {
    const layers = new Map<string, any>((await read(theme)).layers.map((layer: any) => [layer.id, layer]));
    for (const id of extra) assert.equal(layers.get(id)?.layout?.visibility, 'none', `${theme}: ${id}`);
    for (const id of [...menu.shapes, ...menu.names]) assert.ok(layers.has(id), `${theme}: ${id}`);
  }
});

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

test('the server map-assets stage provides every font the map style uses in every glyph range', async () => {
  const source = await readFile(new URL('../server/crates/wayline-build/src/stages/map_assets.rs', import.meta.url), 'utf8');
  const definition = source.match(/pub const FONT_STACKS: \[&str; \d+\] = \[(.*?)\];/s);
  assert.ok(definition);
  const fontStacks = [...definition[1].matchAll(/"([^"]+)"/g)].map(([, font]) => font);
  for (const theme of themes) {
    const style = JSON.parse(await readFile(new URL(`../android/app/src/main/assets/styles/${theme}.json`, import.meta.url), 'utf8'));
    const fonts = stylesFonts(style);
    assert.ok(fonts.has('Noto Sans Regular'));
    for (const font of fonts) assert.ok(fontStacks.includes(font), `Add "${font}" to the map-assets stage.`);
  }
  assert.match(source, /for index in 0\.\.256/);
});
