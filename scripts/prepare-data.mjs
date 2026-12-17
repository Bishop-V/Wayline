import { spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, resolve, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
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
import { prepareMapDetails } from './prepare-map-details.mjs';
import { prepareMainRoads } from './prepare-main-roads.mjs';
import { prepareStreetMarkings } from './prepare-street-markings.mjs';
import { prepareFonts } from './prepare-fonts.mjs';

const region = JSON.parse(await readFile(new URL('../config/region.json', import.meta.url)));
// The basemap covers mapBounds. Search, routing and place data cover the union of the coverage areas.
const serviceBounds = region.coverage.map((area) => area.bounds).reduce((all, [west, south, east, north]) => [
  Math.min(all[0], west), Math.min(all[1], south), Math.max(all[2], east), Math.max(all[3], north),
]);
const publicDir = resolve('public/maps');
const assetBase = 'https://protomaps.github.io/basemaps-assets';
const routing = process.argv.includes('--routing');
const metro = process.argv.includes('--metro-routing');
const prepareElevation = process.argv.includes('--elevation');
if (prepareElevation && !routing) throw new Error('Use --elevation together with --routing.');
const preparePois = process.argv.includes('--pois');
const refreshAreas = process.argv.includes('--areas');
const refreshDetails = process.argv.some((arg) => arg === '--details' || arg.startsWith('--details-extract='));
// --main-roads builds the zoomed-out highways alone; --details builds them with the details, from the same extract.
const refreshMainRoads = refreshDetails || process.argv.includes('--main-roads');
const photoOption = process.argv.find((arg) => arg === '--photos' || arg.startsWith('--photos='));
const photoSource = photoOption === '--photos' ? 'local' : photoOption?.slice('--photos='.length);
if (photoSource !== undefined && photoSource !== 'local' && photoSource !== 'wikimedia') {
  throw new Error('Use --photos=local or --photos=wikimedia.');
}
const prepareOverviews = process.argv.includes('--overviews');
const prepareReviews = process.argv.includes('--reviews');
const refresh = process.argv.includes('--refresh');
const refreshRouting = refresh || process.argv.includes('--refresh-routing');
// Every region-specific value comes from config/region.json, so preparing another city means
// editing that file. File names use the region's id (calgary.osm.pbf for the Calgary pilot).
const featured = region.featured ?? [];
const osmExtract = join(dataDir, region.id + '.osm.pbf');
const metroExtract = join(dataDir, region.id + '-metro.osm.pbf');
const gtfsFeed = join(dataDir, region.id + '-gtfs.zip');
const feedName = region.transit?.feed || region.id;

/** Fills config/motis.yml's {region} and {feed} placeholders, and drops the timetable without a GTFS feed. */
function motisConfig(template) {
  const prefix = metro ? '../' : '';
  let config = template
    .replaceAll('{region}.osm.pbf', prefix + basename(metro ? metroExtract : osmExtract))
    .replaceAll('{region}-gtfs.zip', prefix + basename(gtfsFeed))
    .replaceAll('{feed}', feedName);
  if (!region.gtfsSource) config = config.replace(/^timetable:\n(?:[ \t]+.*\n?)*/m, '');
  return config;
}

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
  const spriteDir = join(publicDir, 'sprites');
  await mkdir(spriteDir, { recursive: true });
  await prepareFonts(publicDir, { refresh, assetBase });
  const assets = [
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
  const [west, south, east, north] = region.mapBounds;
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
  console.log(`Indexed ${places.size.toLocaleString()} named places in the ${region.name} map`);
}

async function extractArchive(archive) {
  const sources = process.env.PMTILES_SOURCE ? [process.env.PMTILES_SOURCE] : [region.mapSource, region.fallbackMapSource];
  for (const source of sources) {
    const result = spawnSync(toolPath('pmtiles', process.env.PMTILES_BIN), [
      'extract', source, archive + '.part',
      '--bbox=' + region.mapBounds.join(','), '--maxzoom=' + region.maxZoom,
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
  if (!region.regionalOsmSource) throw new Error('Set regionalOsmSource in config/region.json to use --metro-routing.');
  const input = join(dataDir, basename(new URL(region.regionalOsmSource).pathname).replace(/-latest(?=\.osm\.pbf$)/, ''));
  const output = metroExtract;
  if (!refreshRouting && await exists(output)) return;
  await download(region.regionalOsmSource, input, refreshRouting);
  const [west, south, east, north] = serviceBounds;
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

async function downloadElevation() {
  const directory = join(dataDir, 'elevation');
  await mkdir(directory, { recursive: true });
  const [west, south, east, north] = serviceBounds;
  for (let lat = Math.floor(south); lat < Math.ceil(north); lat++) {
    const latitude = (lat < 0 ? 'S' : 'N') + String(Math.abs(lat)).padStart(2, '0');
    for (let lon = Math.floor(west); lon < Math.ceil(east); lon++) {
      const longitude = (lon < 0 ? 'W' : 'E') + String(Math.abs(lon)).padStart(3, '0');
      const name = latitude + longitude + '.hgt';
      const path = join(directory, name);
      if (!refreshRouting && await exists(path)) continue;
      const compressed = path + '.gz';
      const partial = path + '.part';
      try {
        await download(new URL(latitude + '/' + name + '.gz', region.elevationSource).href, compressed, true);
        await pipeline(createReadStream(compressed), createGunzip(), createWriteStream(partial));
        await rename(partial, path);
      } finally {
        await unlink(compressed).catch(() => {});
        await unlink(partial).catch(() => {});
      }
    }
  }
}

await mkdir(publicDir, { recursive: true });
const archive = join(publicDir, region.archive);
const index = join(publicDir, 'places.json');
const highlights = join(publicDir, 'featured.json');
const regionRevision = join(publicDir, 'region.json');
const provenance = join(publicDir, 'provenance.json');
// Keep the key named bounds so existing builds are not re-extracted.
const mapConfig = JSON.stringify({ bounds: region.mapBounds, maxZoom: region.maxZoom }) + '\n';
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
// The rail line overlay (ctrain.geojson, named after the Calgary pilot) comes from the region's open
// data portal when region.transit.lineShapes names one; otherwise it stays empty.
const railLines = join(publicDir, 'ctrain.geojson');
if (region.transit?.lineShapes) {
  const trainLines = new URL(region.transit.lineShapes);
  trainLines.search = new URLSearchParams({
    '$select': 'route_category,route_short_name,route_long_name,multilinestring',
    '$where': "route_category = 'LRT'",
  }).toString();
  await download(trainLines.href, railLines);
} else if (!await exists(railLines)) {
  await writeFile(railLines, JSON.stringify({ type: 'FeatureCollection', features: [] }) + '\n');
}

if (routing) {
  const workDir = routingDirectory(metro);
  await mkdir(workDir, { recursive: true });
  if (metro) await prepareRegionalGraph();
  else await download(region.osmSource, osmExtract, refreshRouting);
  if (region.gtfsSource) await download(region.gtfsSource, gtfsFeed, refreshRouting);
  const routingConfig = join(workDir, 'config.yml');
  if (!await exists(routingConfig)) {
    await writeFile(routingConfig, motisConfig(await readFile('config/motis.yml', 'utf8')));
  }
  if (prepareElevation) {
    const config = await readFile(routingConfig, 'utf8');
    const defaultStreetRouting = /^street_routing: true[^\S\r\n]*$/m;
    const directory = metro ? '../elevation' : 'elevation';
    const configured = config.match(/^[ \t]+elevation_data_dir:[ \t]*([^#\r\n]+)/m)?.[1].trim();
    if (!configured && !defaultStreetRouting.test(config)) {
      throw new Error('Set street_routing.elevation_data_dir in ' + routingConfig + ' for a custom routing configuration.');
    }
    if (!configured || configured === directory) await downloadElevation();
    if (!configured) {
      const expanded = config.replace(defaultStreetRouting, 'street_routing:\n  elevation_data_dir: ' + directory);
      await writeFile(routingConfig + '.part', expanded);
      await rename(routingConfig + '.part', routingConfig);
    }
  }
  const result = spawnSync(toolPath('motis', process.env.MOTIS_BIN), ['import'], { cwd: workDir, stdio: 'inherit' });
  if (result.status !== 0) throw new Error('MOTIS import failed. Install MOTIS 2.11.4 or set MOTIS_BIN.', { cause: result.error });
}

const catalogPath = join(publicDir, 'poi-catalog.json');
const rebuildCatalog = preparePois || metro || ((photoSource || prepareOverviews) && !await readFile(catalogPath, 'utf8')
  .then((data) => JSON.parse(data).length > 0, () => false));
const detailsPath = join(publicDir, 'map-details.geojson');
const markingsPath = join(publicDir, 'street-markings.geojson');
if (rebuildCatalog || refreshAreas || refreshDetails || refreshMainRoads) {
  await mkdir(dataDir, { recursive: true });
  const regional = metroExtract;
  const extract = await exists(regional) ? regional : osmExtract;
  if (extract !== regional) await download(region.osmSource, extract);
  const options = { osmium: toolPath('osmium', process.env.OSMIUM_BIN), extract, dataDir, baseIndex: index, bounds: serviceBounds };
  if (rebuildCatalog) await preparePlaceCatalog({ ...options, output: catalogPath, indoorOutput: join(publicDir, 'indoor.geojson') });
  if (rebuildCatalog || refreshAreas) await prepareAreas({ ...options, catalogPath, output: join(publicDir, 'areas.geojson') });
  // --details-extract=<file or URL> builds the details and the main roads from a wider extract than the place catalog,
  // such as a province or north-america-latest.osm.pbf, so traffic lights and highways show in every city on the map.
  const wider = process.argv.find((arg) => arg.startsWith('--details-extract='))?.slice('--details-extract='.length);
  let detailsExtract = extract;
  if ((rebuildCatalog || refreshMainRoads) && wider && /^https?:/.test(wider)) {
    detailsExtract = join(dataDir, basename(new URL(wider).pathname));
    await download(wider, detailsExtract, refresh);
  } else if (wider) detailsExtract = resolve(wider);
  if (rebuildCatalog || refreshDetails) {
    await prepareMapDetails({ ...options, extract: detailsExtract, output: detailsPath, cellsDirectory: join(publicDir, 'map-details') });
  }
  // Lane lines, lane arrows and crosswalks come with the details, from the same extract. Not on a catalog refresh
  // alone, like the main roads below.
  if (refreshDetails) {
    await prepareStreetMarkings({ ...options, extract: detailsExtract, output: markingsPath, cellsDirectory: join(publicDir, 'street-markings') });
  }
  // Not on a catalog refresh alone, which uses the regional extract and would shrink a wider archive to the region.
  if (refreshMainRoads) await prepareMainRoads({ ...options, extract: detailsExtract, output: join(publicDir, 'main-roads.pmtiles') });
}
for (const path of [detailsPath, markingsPath]) {
  if (!await exists(path)) await writeFile(path, JSON.stringify({ type: 'FeatureCollection', features: [] }) + '\n');
}
if (!await exists(catalogPath)) {
  await writeFile(catalogPath, '[]\n');
}
await preparePoiAssets(publicDir);
const photosPath = join(publicDir, 'place-photos.json');
if (photoSource) {
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  await preparePlacePhotos(catalog, photosPath, resolve('public/place-photos'), photoSource);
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
    await preparePlaceReviews({ baseIndex: index, catalogPath, bounds: serviceBounds, output: reviewsPath });
  } catch (error) {
    if (prepareReviews) throw error;
    console.warn('Could not refresh Mangrove reviews: ' + error.message);
  }
}
