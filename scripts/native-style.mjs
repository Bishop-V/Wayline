// Writes the web map style as JSON for the native apps, so they draw the same map as the browser.
// URLs point at NATIVE_STYLE_BASE; each app swaps in its server's address and map archive at runtime.
// The styles also hold everything the Layers menu can turn on, hidden, and layers.json lists those choices.
// Run `npm run android:style` after changing the map style. `npm test` checks that the copies are current.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

export const NATIVE_STYLE_BASE = 'https://wayline.invalid/';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outputDirectory = join(root, 'android/app/src/main/assets/styles');
export const themes = ['light', 'dark'];

const usesFeatureState = (value) => Array.isArray(value)
  && (value[0] === 'feature-state' || value.some(usesFeatureState));

/** Phones have no hover, so keep the resting value of any paint rule that depends on feature state. */
function withoutFeatureState(value) {
  if (!Array.isArray(value)) return value;
  if (value[0] === 'case' && value.length === 4 && usesFeatureState(value[1])) return withoutFeatureState(value[3]);
  return value.map(withoutFeatureState);
}

/** What the apps offer, in the web menu's order. They have no traffic source, and terrain is a map type of its own. */
const details = ['transit', 'biking', 'streetPhotos', 'wildfires', 'airQuality'];

/**
 * Adds what the Layers menu draws, hidden until someone turns it on. Unlike on the web, where a layer may go over the
 * names, everything but the air quality numbers stays under them: a phone has less room to read around a line.
 */
function withOverlays(style, theme, { overlay }) {
  const hidden = { land: [], ground: [], top: [], numbers: [] };
  const sources = { ...style.sources };
  for (const name of ['satellite', 'terrain', 'airQuality', 'transit', 'biking', 'streetPhotos', 'wildfires']) {
    const drawn = overlay(name, theme);
    if (drawn?.source) sources[drawn.source.id] = drawn.source.spec;
    for (const { place, spec } of drawn?.layers ?? []) {
      hidden[spec.type === 'symbol' ? 'numbers' : place].push({ ...spec, layout: { ...spec.layout, visibility: 'none' } });
    }
  }
  const water = style.layers.findIndex(({ id }) => id.startsWith('water'));
  const names = style.layers.findIndex(({ type }) => type === 'symbol');
  return {
    ...style, sources,
    layers: [
      ...style.layers.slice(0, water), ...hidden.land, ...style.layers.slice(water, names), ...hidden.ground, ...hidden.top,
      ...style.layers.slice(names), ...hidden.numbers,
    ],
  };
}

/** Cells of a quarter degree where the European air quality scale is used, as runs along each row from the west. */
async function europe(scaleAt) {
  const [west, east, south, north, step] = [-32, 180, 34, 82, 0.25];
  const rows = [];
  for (let lat = south; lat < north; lat += step) {
    const row = [];
    let inside = false;
    for (let column = 0; column <= (east - west) / step; column++) {
      const now = west + column * step < east && await scaleAt([west + (column + 0.5) * step, lat + step / 2]) === 'european';
      if (now !== inside) row.push(column);
      inside = now;
    }
    rows.push(row);
  }
  return { west, south, step, rows };
}

/** The apps' layers menu: each choice with its credit and the style layers that it shows. */
async function layerCatalog(style, { overlay, streetPhotoCredit }, menu) {
  const { layerSources: sources, detailChoices, aqiBands, streetPhotoViewer } = menu;
  const choice = (id, label, source) => {
    const drawn = overlay(id, 'light');
    return drawn && {
      id, label, ...(source ? { credit: source.credit, creditUrl: source.creditUrl } : {}), layers: drawn.layers.map(({ spec }) => spec.id),
    };
  };
  const credits = { ...sources, streetPhotos: streetPhotoCredit };
  const base = style.layers.filter(({ type }) => type !== 'background');
  return {
    types: [
      { id: 'default', label: 'Default', layers: [] },
      choice('satellite', 'Satellite', sources.satellite), choice('terrain', 'Terrain', sources.terrain),
    ].filter(Boolean),
    details: details.map((id) => choice(id, detailChoices.find((detail) => detail.id === id).label, credits[id])).filter(Boolean),
    // Satellite pictures replace the basemap's shapes, and its names turn white over them.
    shapes: base.filter(({ type }) => type !== 'symbol').map(({ id }) => id),
    names: base.filter(({ type, layout }) => type === 'symbol' && layout?.['text-field']).map(({ id }) => id),
    streetPhotoViewer,
    airQuality: {
      scales: Object.fromEntries(Object.entries(aqiBands).map(([scale, bands]) => [
        scale, bands.map(({ max, ...band }) => Number.isFinite(max) ? { max, ...band } : band),
      ])),
      europe: await europe(menu.aqiScaleAt),
    },
  };
}

function nativeStyle(style) {
  return {
    ...style,
    layers: style.layers.map((layer) => layer.paint
      ? { ...layer, paint: Object.fromEntries(Object.entries(layer.paint).map(([key, value]) => [key, withoutFeatureState(value)])) }
      : layer),
  };
}

/** The style JSON text for each theme and the layers menu, keyed by file name. */
export async function nativeStyles() {
  const globals = globalThis;
  const previous = globals.document;
  globals.document = { baseURI: NATIVE_STYLE_BASE };
  const server = await createServer({
    root, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true },
  });
  try {
    const { mapStyle } = await server.ssrLoadModule('/src/map-style.ts');
    const overlays = await server.ssrLoadModule('/src/map-overlay-style.ts');
    const menu = await server.ssrLoadModule('/src/map-layers.ts');
    const plain = Object.fromEntries(themes.map((theme) =>
      [theme, nativeStyle(mapStyle(theme, { webPins: false, lazyDetails: false, language: 'en' }))]));
    return {
      ...Object.fromEntries(themes.map((theme) => [theme + '.json', JSON.stringify(withOverlays(plain[theme], theme, overlays), null, 1) + '\n'])),
      'layers.json': JSON.stringify(await layerCatalog(plain.light, overlays, menu)) + '\n',
    };
  } finally {
    await server.close();
    globals.document = previous;
  }
}

export async function staleNativeStyles() {
  const styles = await nativeStyles();
  const stale = [];
  for (const [file, text] of Object.entries(styles)) {
    const current = await readFile(join(outputDirectory, file), 'utf8').catch(() => '');
    if (current !== text) stale.push(file);
  }
  return stale;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const styles = await nativeStyles();
  await mkdir(outputDirectory, { recursive: true });
  for (const [file, text] of Object.entries(styles)) await writeFile(join(outputDirectory, file), text);
  console.log('Wrote', Object.keys(styles).map((file) => join('android/app/src/main/assets/styles', file)).join(', '));
}
