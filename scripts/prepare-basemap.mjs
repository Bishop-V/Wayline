import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dataDir, toolPath } from './tool-path.mjs';

// Cuts an online basemap from the Protomaps planet build: node scripts/prepare-basemap.mjs [name], where
// name is a file in config/basemaps (north-america by default, or world). A basemap without boundaries
// is the whole planet. Then build with WAYLINE_BASEMAP=<name> npm run build.
const name = process.argv[2] ?? 'north-america';
if (!/^[a-z0-9-]+$/.test(name)) throw new Error('Name a file in config/basemaps, such as north-america or world.');
const basemap = JSON.parse(await readFile(new URL('../config/basemaps/' + name + '.json', import.meta.url), 'utf8'));

const directory = join(dataDir, 'basemaps');
const archive = join(directory, basemap.archive);
const pmtiles = toolPath('pmtiles', process.env.PMTILES_BIN);

function run(...args) {
  const result = spawnSync(pmtiles, args, { stdio: 'inherit' });
  if (result.status !== 0) throw new Error('PMTiles ' + args[0] + ' failed.', { cause: result.error });
}

if (existsSync(archive)) {
  console.log('Using ' + archive);
} else {
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, 'extract-'));
  try {
    const coordinates = (await Promise.all((basemap.boundaries ?? []).map(async (url) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error('Could not download ' + url + ' (' + response.status + ').');
      const geometry = await response.json();
      if (geometry.type !== 'MultiPolygon' || !Array.isArray(geometry.coordinates) || !geometry.coordinates.length) {
        throw new Error('Expected a MultiPolygon at ' + url + '.');
      }
      return geometry.coordinates;
    }))).flat();
    const boundary = join(staging, 'bounds.geojson');
    const output = join(staging, basemap.archive);
    let area = '--bbox=-180,-85.0511,180,85.0511';
    if (coordinates.length) {
      await writeFile(boundary, JSON.stringify({ type: 'MultiPolygon', coordinates }) + '\n');
      area = '--region=' + boundary;
    }
    run('extract', basemap.source, output, area, '--maxzoom=' + basemap.maxZoom);
    run('verify', output);
    await rename(output, archive);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
