import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { preparePoiAssets } from './prepare-poi-assets.mjs';

const root = 'dist';
// A build for a server that serves its own map data (WAYLINE_DATA=server) has no map files.
const serverData = process.env.WAYLINE_DATA === 'server';
// The app itself, which people who keep an area on their device save along with it (src/offline-store.ts). The areas and
// their files come from the server.
const files = ['index.html', 'manifest.webmanifest'];
const hash = createHash('sha256');
let size = 0;

async function collect(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isDirectory()) await collect(path);
    else if (item.isFile()) files.push(relative(root, path).replaceAll('\\', '/'));
  }
}

await collect(join(root, 'assets'));
await collect(join(root, 'icons'));
if (!serverData) {
  await preparePoiAssets(join(root, 'maps')).catch(() => {
    throw new Error('Prepare the regional map with npm run data:prepare before building.');
  });
}

await copyFile('LICENSE', join(root, 'LICENSE.txt'));
const licenses = [
  ['Mapbox Point Geometry', 'node_modules/@mapbox/point-geometry/LICENSE'],
  ['MapLibre GL JS', 'node_modules/maplibre-gl/LICENSE.txt'],
  ['Leaflet', 'node_modules/leaflet/LICENSE'],
  ['Protomaps for Leaflet', 'node_modules/protomaps-leaflet/LICENSE'],
  ['Lucide', 'node_modules/lucide/LICENSE'],
  ['libphonenumber-js', 'node_modules/libphonenumber-js/LICENSE'],
  ['country-coder', 'node_modules/@rapideditor/country-coder/LICENSE.md'],
  ['PMTiles', 'licenses/pmtiles.txt'],
  ['SQLite Wasm', 'node_modules/@sqlite.org/sqlite-wasm/LICENSE.md'],
  ['Protomaps Basemaps', 'licenses/protomaps-basemaps.md'],
];
const notices = await Promise.all(licenses.map(async ([name, file]) => name + '\n\n' + (await readFile(file, 'utf8')).trim()));
await writeFile(join(root, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n-----\n\n') + '\n');

const hashes = {};
files.sort();
for (const file of files) {
  const path = join(root, file);
  size += (await stat(path)).size;
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  hashes[file] = digest.digest('hex');
  hash.update(JSON.stringify([file, hashes[file]]));
}
// The phone apps look here for the name of a regional build's map, and for its fonts and icons. Saving the app in a
// browser leaves these out.
const maps = join(root, 'maps');
const forPhones = serverData || process.env.WAYLINE_BASEMAP ? [] : (await readdir(maps, { recursive: true, withFileTypes: true }))
  .filter((item) => item.isFile()).map((item) => relative(root, join(item.parentPath, item.name)).replaceAll('\\', '/'))
  .filter((file) => /^maps\/(fonts|sprites)\/|^maps\/[^/]+\.[a-f0-9]{64}\.pmtiles$/.test(file)).sort();
await writeFile(join(root, 'offline-assets.json'), JSON.stringify({
  version: hash.digest('hex').slice(0, 20), size, files: [...files, ...forPhones], hashes,
}) + '\n');
