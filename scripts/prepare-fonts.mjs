// Downloads the map's label fonts: every glyph range of every font stack that the map style names.
// MapLibre asks for a range (256 characters) the first time a label needs a character in it, so a
// missing range shows as a 404 and the label draws without those letters. Names in any city can use
// any script, so all 256 ranges are kept, not just the ones the pilot region happens to need.
// Run on its own with `npm run data:fonts`; `npm run data:prepare` runs it too.
import { execFile } from 'node:child_process';
import { mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const fontAssetBase = 'https://protomaps.github.io/basemaps-assets';

/**
 * Every font stack the map style names, in `text-font` or inside formatted labels. The style comes from
 * @protomaps/basemaps with text-font switched to Noto Sans Regular (src/map-style.ts); the basemap still
 * picks the Devanagari font for names in that script. tests/native-style.test.ts fails if the style
 * names a font that isn't listed here.
 */
export const fontStacks = ['Noto Sans Regular', 'Noto Sans Devanagari Regular v1'];

/** All 256 glyph ranges, 0-255 to 65280-65535. */
export const glyphRanges = Array.from({ length: 256 }, (_, index) => `${index * 256}-${index * 256 + 255}`);

const exists = (path) => stat(path).then((file) => file.isFile(), () => false);

/** Downloads url to path. Returns false, writing nothing, when the server has no such file (404). */
function download(url, path) {
  const temp = `${path}.part`;
  return new Promise((done, fail) => {
    execFile('curl', ['--silent', '--show-error', '--location', '--retry', '2', '--output', temp,
      '--write-out', '%{http_code}', url], async (error, stdout, stderr) => {
      const status = Number(stdout);
      if (!error && status === 200) {
        await rename(temp, path).then(() => done(true), fail);
        return;
      }
      await unlink(temp).catch(() => {});
      if (!error && status === 404) done(false);
      else fail(new Error(`Could not download ${url} (${error ? stderr.trim() || error.message : 'HTTP ' + status})`));
    });
  });
}

/**
 * Fills publicDir/fonts/<stack>/<range>.pbf for every stack and range. Upstream leaves out ranges that a
 * font has no characters in; those get an empty file, which MapLibre reads as "no glyphs here" instead of
 * logging a 404 for every label. Existing files are kept unless refresh is set.
 */
export async function prepareFonts(publicDir, { refresh = false, assetBase = fontAssetBase, concurrency = 8 } = {}) {
  const jobs = [];
  for (const stack of fontStacks) {
    const directory = join(publicDir, 'fonts', stack);
    await mkdir(directory, { recursive: true });
    for (const range of glyphRanges) {
      jobs.push({ url: `${assetBase}/fonts/${encodeURIComponent(stack)}/${range}.pbf`, path: join(directory, range + '.pbf') });
    }
  }
  let next = 0;
  let downloaded = 0;
  let empty = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const { url, path } = jobs[next++];
      if (!refresh && await exists(path)) continue;
      if (await download(url, path)) downloaded++;
      else {
        await writeFile(path, new Uint8Array());
        empty++;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (downloaded || empty) console.log(`Fonts: downloaded ${downloaded} glyph ranges, ${empty} empty upstream.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await prepareFonts(resolve('public/maps'), { refresh: process.argv.includes('--refresh') });
}
