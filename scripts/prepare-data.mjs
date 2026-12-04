import { spawnSync } from 'node:child_process';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { PMTiles } from 'pmtiles';
import { dataDir, routingDirectory, toolPath } from './tool-path.mjs';
import { preparePlaceCatalog } from './prepare-places.mjs';
import { prepareAreas } from './prepare-areas.mjs';
import { preparePoiAssets } from './prepare-poi-assets.mjs';
import { preparePlacePhotos } from './prepare-photos.mjs';
import { preparePlaceOverviews } from './prepare-overviews.mjs';
import { preparePlaceReviews } from './prepare-reviews.mjs';

const region = JSON.parse(await readFile(new URL('../config/region.json', import.meta.url)));
const publicDir = resolve('public/maps');
const assetBase = 'https://protomaps.github.io/basemaps-assets';
const routing = process.argv.includes('--routing');
const metro = process.argv.includes('--metro-routing');
const preparePois = process.argv.includes('--pois');
const refreshAreas = process.argv.includes('--areas');
const preparePhotos = process.argv.includes('--photos');
const prepareOverviews = process.argv.includes('--overviews');
const prepareReviews = process.argv.includes('--reviews');
const refresh = process.argv.includes('--refresh');
const refreshRouting = refresh || process.argv.includes('--refresh-routing');
const featured = ['Calgary Tower', "Prince's Island Park", 'Studio Bell', 'Calgary Zoo', 'Fish Creek Provincial Park'];

async function exists(path) {
  return stat(path).then((file) => file.isFile(), () => false);
}

async function download(url, path, replace = refresh) {
  if (!replace && await exists(path)) return;
  const temp = `${path}.part`;
  const result = spawnSync('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '2', '--output', temp, url], { stdio: 'inherit' });
  if (result.status !== 0) {
    await unlink(temp).catch(() => {});
    throw new Error(`Could not download ${url}`);
  }
  await rename(temp, path);
}

async function prepareAssets() {
  const font = 'Noto Sans Regular';
  const fontDir = join(publicDir, 'fonts', font);
  const spriteDir = join(publicDir, 'sprites');
  await Promise.all([mkdir(fontDir, { recursive: true }), mkdir(spriteDir, { recursive: true })]);
  const ranges = ['0-255', '256-511', '512-767', '768-1023', '1024-1279', '8192-8447', '8448-8703', '8704-8959'];
  const assets = [
    ...ranges.map((range) => ['fonts/' + encodeURIComponent(font) + '/' + range + '.pbf', join(fontDir, range + '.pbf')]),
    ['fonts/OFL.txt', join(publicDir, 'fonts', 'OFL.txt')],
    ...['light', 'dark'].flatMap((style) => ['', '@2x'].flatMap((scale) => ['.json', '.png'].map((extension) => {
      const name = style + scale + extension;
      return ['sprites/v4/' + name, join(spriteDir, name)];
    }))),
  ];
  for (const [url, path] of assets) await download(assetBase + '/' + url, path);
  await download('https://raw.githubusercontent.com/tangrams/icons/master/LICENSE.md', join(spriteDir, 'LICENSE.md'));
}

function tileAt(lon, lat, zoom) {
  const n = 2 ** zoom;
  return [
    Math.floor((lon + 180) / 360 * n),
    Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n),
  ];
}

async function openArchive(path) {
  const file = await open(path, 'r');
  const archive = new PMTiles({
    getKey: () => path,
    async getBytes(offset, length) {
      const buffer = new ArrayBuffer(length);
      const { bytesRead } = await file.read(new Uint8Array(buffer), 0, length, offset);
      return { data: buffer.slice(0, bytesRead) };
    },
  });
  return { archive, file };
}

async function indexPlaces(path, output) {
  const { archive, file } = await openArchive(path);
  const places = new Map();
  const [west, south, east, north] = region.bounds;
  const zoom = region.maxZoom;
  const [left, top] = tileAt(west, north, zoom);
  const [right, bottom] = tileAt(east, south, zoom);
  try {
    for (let x = left; x <= right; x++) {
      for (let y = top; y <= bottom; y++) {
        const tile = await archive.getZxy(zoom, x, y);
        if (!tile) continue;
        const vector = new VectorTile(new Pbf(tile.data));
        for (const layer of [vector.layers.pois, vector.layers.places]) {
          if (!layer) continue;
          for (let index = 0; index < layer.length; index++) {
            const feature = layer.feature(index);
            const { name, 'name:en': englishName, kind } = feature.properties;
            const label = englishName || name;
            if (feature.type !== 1 || typeof label !== 'string' || typeof kind !== 'string') continue;
            const { geometry } = feature.toGeoJSON(x, y, zoom);
            if (geometry.type !== 'Point') continue;
            const [lon, lat] = geometry.coordinates;
            if (lon < west || lon > east || lat < south || lat > north) continue;
            const id = layer.name + ':' + (feature.id ?? [label, lon.toFixed(5), lat.toFixed(5)].join(':'));
            if (places.has(id)) continue;
            places.set(id, [id, label, +lon.toFixed(5), +lat.toFixed(5), kind]);
          }
        }
      }
    }
  } finally {
    await file.close();
  }
  if (!places.size) throw new Error('The basemap yielded no named places');
  await writeFile(output + '.part', JSON.stringify([...places.values()]) + '\n');
  await rename(output + '.part', output);
  console.log(`Indexed ${places.size.toLocaleString()} named Calgary-area places`);
}

async function extractArchive(archive) {
  const sources = process.env.PMTILES_SOURCE ? [process.env.PMTILES_SOURCE] : [region.mapSource, region.fallbackMapSource];
  for (const source of sources) {
    const result = spawnSync(toolPath('pmtiles', process.env.PMTILES_BIN), [
      'extract', source, archive + '.part',
      '--bbox=' + region.bounds.join(','), '--maxzoom=' + region.maxZoom,
    ], { stdio: 'inherit' });
    if (result.status === 0) {
      await rename(archive + '.part', archive);
      return;
    }
    await unlink(archive + '.part').catch(() => {});
    if (result.error?.code === 'ENOENT') throw new Error('Run npm run tools:install or set PMTILES_BIN.', { cause: result.error });
  }
  throw new Error('Could not cut the regional basemap. Set PMTILES_SOURCE to an available Protomaps v4 build.');
}

async function prepareRegionalGraph() {
  const input = join(dataDir, 'alberta.osm.pbf');
  const output = join(dataDir, 'calgary-metro.osm.pbf');
  if (!refreshRouting && await exists(output)) return;
  await download(region.regionalOsmSource, input, refreshRouting);
  const [west, south, east, north] = region.bounds;
  const buffer = 0.08;
  const result = spawnSync(toolPath('osmium', process.env.OSMIUM_BIN), [
    'extract', '--strategy=smart',
    '--bbox=' + [west - buffer, south - buffer, east + buffer, north + buffer].join(','),
    '--overwrite', '--output-format=pbf', '--output', output + '.part', input,
  ], { stdio: 'inherit' });
  if (result.status !== 0) {
    await unlink(output + '.part').catch(() => {});
    throw new Error('The wider routing graph needs Osmium 1.19 or an OSMIUM_BIN override.', { cause: result.error });
  }
  await rename(output + '.part', output);
}

await mkdir(publicDir, { recursive: true });
const archive = join(publicDir, region.archive);
const index = join(publicDir, 'places.json');
const highlights = join(publicDir, 'featured.json');
const regionRevision = join(publicDir, 'region.json');
const provenance = join(publicDir, 'provenance.json');
const mapConfig = JSON.stringify({ bounds: region.bounds, maxZoom: region.maxZoom }) + '\n';
const lastConfig = await readFile(regionRevision, 'utf8').catch(() => '');
const rebuildMap = refresh || lastConfig !== mapConfig || !await exists(archive);
if (rebuildMap) {
  await extractArchive(archive);
  await unlink(index).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  await unlink(highlights).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  await unlink(provenance).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  await writeFile(regionRevision, mapConfig);
}
if (!await exists(index)) await indexPlaces(archive, index);
if (!await exists(highlights)) {
  const entries = JSON.parse(await readFile(index, 'utf8'));
  const selection = featured.map((name) => entries.find(([, label]) => label === name)).filter(Boolean);
  await writeFile(highlights + '.part', JSON.stringify(selection) + '\n');
  await rename(highlights + '.part', highlights);
}
if (!await exists(provenance)) {
  const { archive: metadataArchive, file } = await openArchive(archive);
  try {
    const metadata = await metadataArchive.getMetadata();
    const snapshot = metadata['planetiler:osm:osmosisreplicationtime'];
    await writeFile(provenance, JSON.stringify({ coverage: region.area, snapshot: typeof snapshot === 'string' ? snapshot : null }) + '\n');
  } finally {
    await file.close();
  }
}
await prepareAssets();
const trainLines = new URL('https://data.calgary.ca/resource/hpnd-riq4.geojson');
trainLines.search = new URLSearchParams({
  '$select': 'route_category,route_short_name,route_long_name,multilinestring',
  '$where': "route_category = 'LRT'",
}).toString();
await download(trainLines.href, join(publicDir, 'ctrain.geojson'));

if (routing) {
  const workDir = routingDirectory(metro);
  await mkdir(workDir, { recursive: true });
  if (metro) await prepareRegionalGraph();
  else await download(region.osmSource, join(dataDir, 'calgary.osm.pbf'), refreshRouting);
  await download(region.gtfsSource, join(dataDir, 'calgary-gtfs.zip'), refreshRouting);
  if (!await exists(join(workDir, 'config.yml'))) {
    const settings = await readFile('config/motis.yml', 'utf8');
    const config = metro ? settings.replace('calgary.osm.pbf', '../calgary-metro.osm.pbf').replace('calgary-gtfs.zip', '../calgary-gtfs.zip') : settings;
    await writeFile(join(workDir, 'config.yml'), config);
  }
  const result = spawnSync(toolPath('motis', process.env.MOTIS_BIN), ['import'], { cwd: workDir, stdio: 'inherit' });
  if (result.status !== 0) throw new Error('MOTIS import failed. Install MOTIS 2.11.4 or set MOTIS_BIN.', { cause: result.error });
}

const catalogPath = join(publicDir, 'poi-catalog.json');
const rebuildCatalog = preparePois || metro || ((preparePhotos || prepareOverviews) && !await readFile(catalogPath, 'utf8')
  .then((data) => JSON.parse(data).length > 0, () => false));
if (rebuildCatalog || refreshAreas) {
  await mkdir(dataDir, { recursive: true });
  const regional = join(dataDir, 'calgary-metro.osm.pbf');
  const extract = await exists(regional) ? regional : join(dataDir, 'calgary.osm.pbf');
  if (extract !== regional) await download(region.osmSource, extract);
  const options = { osmium: toolPath('osmium', process.env.OSMIUM_BIN), extract, dataDir, baseIndex: index, bounds: region.bounds };
  if (rebuildCatalog) await preparePlaceCatalog({ ...options, output: catalogPath });
  await prepareAreas({ ...options, catalogPath, output: join(publicDir, 'areas.geojson') });
}
if (!await exists(catalogPath)) {
  await writeFile(catalogPath, '[]\n');
}
await preparePoiAssets(publicDir);
const photosPath = join(publicDir, 'place-photos.json');
if (preparePhotos) {
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  await preparePlacePhotos(catalog, photosPath, resolve('public/place-photos'));
} else if (!await exists(photosPath)) {
  await writeFile(photosPath, '{}\n');
}
if (prepareOverviews) {
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  await preparePlaceOverviews(catalog, join(publicDir, 'place-overviews.json'));
}
const reviewsPath = join(publicDir, 'place-reviews.json');
if (prepareReviews || rebuildMap || preparePois || metro || !await exists(reviewsPath)) {
  try {
    await preparePlaceReviews({ baseIndex: index, catalogPath, bounds: region.bounds, output: reviewsPath });
  } catch (error) {
    if (prepareReviews) throw error;
    console.warn('Could not refresh Mangrove reviews: ' + error.message);
  }
}
