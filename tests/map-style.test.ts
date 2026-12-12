import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';

// The app skips MapLibre's own style validation at runtime, so check the generated style here.
let server: ViteDevServer;
let mapStyle: typeof import('../src/map-style.ts').mapStyle;
let mapPalette: typeof import('../src/map-palette.ts').mapPalette;
let poiStyle: typeof import('../src/poi-symbols.ts').poiStyle;

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  ({ mapStyle } = await server.ssrLoadModule('/src/map-style.ts'));
  ({ mapPalette } = await server.ssrLoadModule('/src/map-palette.ts'));
  ({ poiStyle } = await server.ssrLoadModule('/src/poi-symbols.ts'));
});
after(() => server?.close());

for (const theme of ['light', 'dark'] as const) {
  test(`the ${theme} map style is valid`, () => {
    const style = mapStyle(theme);
    assert.deepEqual(validateStyleMin(style).map(({ message }) => message), []);
    // Labels draw above every line and fill, and each layer id appears once.
    const firstSymbol = style.layers.findIndex(({ type }) => type === 'symbol');
    assert.ok(style.layers.slice(firstSymbol).every(({ type }) => type === 'symbol'));
    assert.equal(new Set(style.layers.map(({ id }) => id)).size, style.layers.length);
    // Every map label takes part in collisions, so two names never draw on top of each other.
    for (const layer of style.layers) {
      if (layer.type !== 'symbol') continue;
      for (const key of ['text-allow-overlap', 'text-ignore-placement', 'icon-ignore-placement', 'text-overlap'] as const) {
        assert.ok(!layer.layout?.[key], `${layer.id} sets ${key}`);
      }
    }
  });

  test(`the ${theme} palette separates road classes`, () => {
    const palette = mapPalette(theme);
    assert.equal(new Set([palette.highway, palette.major, palette.minor_b, palette.other]).size, 4);
    // The 2D renderer finds rules by colour, so these must not be shared with other road or land classes.
    const roads = [palette.minor_a, palette.minor_b, palette.minor_service, palette.other, palette.link, palette.highway, palette.railway];
    assert.ok(!roads.includes(palette.major));
    const land = [palette.school, palette.industrial, palette.pedestrian, palette.hospital, palette.earth, palette.park_a, palette.park_b];
    assert.equal(new Set(land).size, land.length);
  });
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test('place icons stay legible in white on every category colour', () => {
  for (const kind of ['restaurant', 'cafe', 'supermarket', 'park', 'hospital', 'pharmacy', 'hotel', 'museum',
    'station', 'school', 'university', 'parking', 'fuel', 'place_of_worship', 'unknown_kind']) {
    const { color } = poiStyle(kind);
    assert.ok((1.05) / (luminance(color) + 0.05) >= 3, `${kind} ${color}`);
  }
});

test('roads meet as one shape, and parking and traffic lights sit at the right depth', () => {
  const style = mapStyle('light');
  const ids = style.layers.map(({ id }) => id);
  const index = (id: string) => {
    assert.ok(ids.includes(id), id);
    return ids.indexOf(id);
  };
  // Ground-level road casings sit under every road fill from street zooms, so crossings have no seam.
  for (const id of ['roads_major_casing_early', 'roads_highway_casing_early']) {
    assert.equal(style.layers[index(id)].maxzoom, 12);
  }
  for (const layer of style.layers) {
    if (layer.type !== 'line' || !layer.id.startsWith('roads_') || layer.paint?.['line-dasharray']) continue;
    assert.equal(layer.layout?.['line-join'], 'round', layer.id);
    if (!/^roads_(?:bridges|tunnels)_/.test(layer.id)) assert.equal(layer.layout?.['line-cap'], 'round', layer.id);
  }
  assert.ok(index('parking') < index('parking_hatch') && index('parking_hatch') < index('buildings'));
  assert.ok(index('parking_aisles') > index('roads_minor_service') && index('parking_aisles') < index('roads_minor'));
  // Traffic lights are placed before every label, so names make room for them.
  const firstSymbol = style.layers.findIndex(({ type }) => type === 'symbol');
  assert.equal(index('traffic_signals'), style.layers.length - 1);
  assert.ok(firstSymbol < index('traffic_signals'));
  assert.equal(style.layers[index('traffic_signals')].minzoom, 16);
});
