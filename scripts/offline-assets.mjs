import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { preparePoiAssets } from './prepare-poi-assets.mjs';

const root = 'dist';
// Any online basemap (WAYLINE_BASEMAP=north-america or world) is too large for an offline pack.
// A build for a server that serves its own map data (WAYLINE_DATA=server) has no map files to pack.
const serverData = process.env.WAYLINE_DATA === 'server';
const onlineOnly = serverData || Boolean(process.env.WAYLINE_BASEMAP);
const files = ['index.html', 'offline-worker.js', 'manifest.webmanifest', 'LICENSE.txt', 'THIRD-PARTY-NOTICES.txt'];
const sourcePlaceFiles = new Set(['poi-catalog.json', 'poi-index.json', 'places.json'].map((file) => join(root, 'maps', file)));
const cellDirectories = new Set(['map-details', 'street-markings'].map((name) => join(root, 'maps', name)));
const hash = createHash('sha256');
let size = 0;

async function collect(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    // The grid cells of map details and street markings can cover a continent; offline packs keep the regional files.
    if (item.isDirectory()) { if (!cellDirectories.has(path)) await collect(path); }
    // The zoomed-out main roads stay in: the map draws main roads below zoom 9 only from them.
    else if (item.isFile() && !sourcePlaceFiles.has(path)) {
      files.push(relative(root, path).replaceAll('\\', '/'));
    }
  }
}

try {
  await collect(join(root, 'assets'));
  await collect(join(root, 'icons'));
  if (!serverData) await preparePoiAssets(join(root, 'maps'));
  if (!onlineOnly) {
    await collect(join(root, 'maps'));
    if (!files.some((file) => file.endsWith('.pmtiles'))) throw new Error('Archive not found');
  }
} catch {
  throw new Error('Prepare the regional map with npm run data:prepare before building.');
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
  ['Protomaps Basemaps', 'licenses/protomaps-basemaps.md'],
];
const notices = await Promise.all(licenses.map(async ([name, file]) => name + '\n\n' + (await readFile(file, 'utf8')).trim()));
await writeFile(join(root, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n-----\n\n') + '\n');

if (!onlineOnly) {
  const hashes = {};
  files.sort();
  for (const file of files) {
    const path = join(root, file);
    const fileSize = (await stat(path)).size;
    size += fileSize;
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(path)) digest.update(chunk);
    hashes[file] = digest.digest('hex');
    hash.update(JSON.stringify([file, hashes[file]]));
  }
  const manifest = { version: hash.digest('hex').slice(0, 20), size, files, hashes };
  await writeFile(join(root, 'offline-assets.json'), JSON.stringify(manifest) + '\n');
}
