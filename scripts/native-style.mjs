// Writes the web map style as JSON for the native apps, so Android draws the same map as the browser.
// URLs point at NATIVE_STYLE_BASE; each app swaps in its server's address and map archive at runtime.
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

function nativeStyle(style) {
  return {
    ...style,
    layers: style.layers.map((layer) => layer.paint
      ? { ...layer, paint: Object.fromEntries(Object.entries(layer.paint).map(([key, value]) => [key, withoutFeatureState(value)])) }
      : layer),
  };
}

/** The style JSON text for each theme, keyed by file name. */
export async function nativeStyles() {
  const globals = globalThis;
  const previous = globals.document;
  globals.document = { baseURI: NATIVE_STYLE_BASE };
  const server = await createServer({
    root, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true },
  });
  try {
    const { mapStyle } = await server.ssrLoadModule('/src/map-style.ts');
    return Object.fromEntries(themes.map((theme) => [theme + '.json', JSON.stringify(nativeStyle(mapStyle(theme, { webPins: false, lazyDetails: false, language: 'en' })), null, 1) + '\n']));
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
